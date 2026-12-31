import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { disposableDatabase } from '../local/postgres.ts';
import { createApp } from '../src/app.ts';
import { bootstrap } from '../src/bootstrap.ts';

const db = disposableDatabase();
const http = request(createApp(db.sql, { secret: randomBytes(32).toString('hex'), secureCookies: false }));
const password = randomBytes(24).toString('hex');
const base = '/api/branches/2/returns';
const tokens = new Map<string, string>();
function call(role: string, method: 'get' | 'post' | 'patch', path = '', branch = 2) {
  return http[method](base.replace('/2/', '/' + branch + '/') + path).auth(tokens.get(role)!, { type: 'bearer' });
}
const create = (reference: string, quantity = 1) => ({
  reference, invoiceNo: 'ALP1', warehouseId: 2, lines: [{ saleLineId: 1, quantity }],
});
const inspect = (id: number, received = 1) => call('warehouse', 'patch', '/' + id + '/inspection')
  .send({ lines: [{ saleLineId: 1, received, condition: 'SELLABLE' }] });
const decide = (id: number, decision = 'APPROVED') =>
  call('manager', 'patch', '/' + id + '/review').send({ decision });
const pay = (id: number, paymentRef: string, registerId = 1) =>
  call('accountant', 'post', '/' + id + '/refund').send({ registerId, paymentRef });

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample', 'returns']) db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  for (const name of ['ops', 'manager', 'warehouse', 'sales', 'accountant']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow', '1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('deducts a unique expense, locks only the closed register and preserves its variance', async () => {
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  const sales = base.replace('returns', 'sales');
  const get = (path: string, role = 'manager') => http.get(sales + path).auth(tokens.get(role)!, { type: 'bearer' });
  const post = (path: string, body: object, role = 'accountant', branch = 2) =>
    http.post(sales.replace('/2/', '/' + branch + '/') + path).auth(tokens.get(role)!, { type: 'bearer' }).send(body);
  const expense = { day, registerId: 1, reference: 'EXP-1', amountSyp: '20.25', category: 'TRANSPORT', note: 'Delivery' };
  const count = { day, registerId: 1, expectedSyp: '1479.75', countedSyp: '1479.50' };
  const closing = { ...count, note: 'Missing change' };
  const order = { registerId: 1, warehouseId: 2, invoiceNo: 'SALE-1', lines: [{ productId: 1, quantity: 1 }] };
  const exp = '/cash/expenses', end = '/cash/closings';
  for (const role of ['ops','manager','sales','warehouse']) {
    await post(exp, expense, role).expect(403);
    await post(end, closing, role).expect(403);
  }
  await post(exp, expense, 'accountant', 1).expect(403);
  await post(exp, { ...expense, amountSyp: '0' }).expect(400);
  await post(exp, { ...expense, day: '2000-01-01' }).expect(409, { error: 'DAY_CHANGED' });
  await post(exp, { ...expense, amountSyp: '1000.01' }).expect(409, { error: 'INSUFFICIENT_CASH' });
  await post('', order, 'sales').expect(201);
  await post(exp, expense).expect(201);
  await post(exp, expense).expect(200);
  await post(exp, { ...expense, amountSyp: '21' }).expect(409, { error: 'EXPENSE_CONFLICT' });
  await post(end, { ...closing, expectedSyp: '1500' }).expect(409, { error: 'CASH_CHANGED' });
  await post(end, count).expect(400, { error: 'CASH_NOTE_REQUIRED' });
  const ret = (await call('sales','post').send(create('RET-1')).expect(201)).body;
  await inspect(ret.id).expect(200);
  await decide(ret.id).expect(200);
  await post(end, closing).expect(201);
  await post(end, closing).expect(200);
  await post(exp, expense).expect(200);
  await post('', order, 'sales').expect(200);
  const blocked = { error: 'REGISTER_CLOSED' };
  await post(exp, { ...expense, reference: 'EXP-2' }).expect(409, blocked);
  await post(end, { ...closing, note: 'Changed' }).expect(409, blocked);
  await post('/cash/counts', { registerId: 1, expectedSyp: '1479.75', countedSyp: '1479.75' }).expect(409, blocked);
  await post('', { ...order, invoiceNo: 'SALE-2' }, 'sales').expect(409, blocked);
  await pay(ret.id, 'PAY-1').expect(409, blocked);
  await call('accountant','get','/registers').expect(200, []);
  expect((await get('/checkout', 'sales')).body.registers).toEqual([]);
  expect((await get('/registers')).body[0]).toMatchObject({ closedToday: true, balanceSyp: '1479.75' });
  const path = '/cash?day=' + day;
  const report = (await get(path).expect(200)).body;
  expect(report.totals).toEqual({ cashInSyp: '500.00', cashOutSyp: '0', expenseSyp: '20.25', supplierPaidSyp: '0', netCashSyp: '479.75' });
  expect(report.closings).toEqual([expect.objectContaining({ ...closing, differenceSyp: '-0.25' })]);
  expect((await get(path + '&format=csv&lang=ar')).text).toContain('نقل · Delivery');
  expect(await db.sql`SELECT to_jsonb(action) AS data FROM "AuditEvent" WHERE action IN ('EXPENSE','CLOSE') ORDER BY id`)
    .toEqual(['EXPENSE', 'CLOSE']);
  const log = await http.get('/api/audit?action=EXPENSE&q=EXP-1').auth(tokens.get('manager')!, { type: 'bearer' }).expect(200);
  expect(log.body.entries).toMatchObject([{ facts: { reference: 'EXP-1', amountSyp: '20.25', category: 'TRANSPORT' } }]);
  await post('/registers', { name: 'South', openingSyp: '50' }, 'manager').expect(201);
  await post(exp, { ...expense, reference: 'EXP-2', registerId: 2 }).expect(201);
  expect((await get('/checkout', 'sales')).body.registers).toEqual([{ name: 'South', id: 2 }]);
  db.execute('UPDATE "RegisterClose" SET day=cash_day()-1');
  expect((await get(path)).body.closings).toEqual([]);
  await post('', { ...order, invoiceNo: 'SALE-2' }, 'sales').expect(201);
  await pay(ret.id, 'PAY-1').expect(201);
}, 120_000);
