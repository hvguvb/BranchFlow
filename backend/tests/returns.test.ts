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
  db.execute(`
    INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
      SELECT 1,'south@example.com','Damascus sales',"passwordHash" FROM "Employee" WHERE id=1;
    INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (6,'SALES_STAFF');
    INSERT INTO "Register" ("branchId",name) VALUES (1,'Main');
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp")
      VALUES ('NEW','New item',1,10,4),('GLASS','Glass',1,7.33,3);
    INSERT INTO "Stock" ("warehouseId","productId",available) VALUES (1,2,3),(1,3,1);
    SELECT checkout_sale(1,1,1,2,'DAM-1','[{"productId":2,"quantity":3,"discountSyp":"0.01"},
      {"productId":3,"quantity":1,"discountSyp":"0"}]');
    UPDATE "Product" SET "priceSyp"=99,"costSyp"=88,name='Renamed' WHERE id=2;`);
  for (const name of ['ops', 'manager', 'warehouse', 'sales', 'accountant', 'south']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow', '1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('limits lookup to an exact receipt and each local role to its own work', async () => {
  const lookup = '/lookup?invoiceNo=dam-1';
  for (const actor of ['manager', 'accountant', 'warehouse', 'ops']) {
    await call(actor, 'get', lookup).expect(403);
    await call(actor, 'post').send(create('PRIVATE')).expect(403);
  }
  await call('sales', 'get', lookup, 1).expect(403);
  await call('sales', 'get', '/lookup').expect(400);
  await call('sales', 'get', '/lookup?invoiceNo=DAM').expect(404);
  await call('sales', 'get', '/warehouses').expect(200, [{ id: 2, name: 'Aleppo warehouse' }]);
  await call('accountant', 'get', '/registers').expect(200, [{ id: 1, name: 'North' }]);
  await call('sales', 'get', '/registers').expect(403);
  await call('warehouse', 'get', '?status=APPROVED').expect(403);
  await call('sales', 'get', lookup).expect(200, {
    invoiceNo: 'DAM-1', lines: [
      { saleLineId: 2, sku: 'NEW', name: 'New item', remaining: 3, refundableSyp: '29.99' },
      { saleLineId: 3, sku: 'GLASS', name: 'Glass', remaining: 1, refundableSyp: '7.33' },
    ],
  });
  const order = create('INVALID');
  await call('sales', 'post').send({ ...order, warehouseId: 1 }).expect(404);
  await call('sales', 'post').send({ ...order, invoiceNo: 'DAM-1' }).expect(404);
  await call('sales', 'post').send({ ...order, lines: order.lines.concat(order.lines) }).expect(400);
  await call('sales', 'post').send({ ...order, refundSyp: '999' }).expect(400);
}, 120_000);

it('reserves across branches and releases on rejection without payment or stock changes', async () => {
  const order = create('HOLD', 2);
  const { body: { id } } = await call('sales', 'post').send(order).expect(201);
  await call('sales', 'post').send(order).expect(200);
  await call('sales', 'post').send(create('HOLD')).expect(409);
  const competing = { ...create('OTHER'), warehouseId: 1 };
  await call('south', 'post', '', 1).send(competing).expect(409, { error: 'RETURN_QUANTITY_EXCEEDED' });
  await call('sales', 'patch', '/' + id + '/inspection').send({}).expect(403);
  await call('warehouse', 'patch', '/' + id + '/review').send({ decision: 'APPROVED' }).expect(403);
  await call('manager', 'post', '/' + id + '/refund').send({ registerId: 1, paymentRef: 'X' }).expect(403);
  await decide(id).expect(409);
  await inspect(id, 3).expect(400);
  await inspect(id, 2).expect(200);
  await pay(id, 'EARLY').expect(409);
  await decide(id, 'REJECTED').expect(200);
  await decide(id).expect(409);
  await pay(id, 'REJECTED').expect(409);
  expect(await db.sql`SELECT to_jsonb(remaining) AS data FROM "ReturnCapacity" WHERE id=1`).toEqual([2]);
  expect(await db.sql`SELECT to_jsonb(available) AS data FROM "Stock" WHERE "warehouseId"=2 AND "productId"=1`).toEqual([2]);
}, 120_000);

it('requires rejection if nothing arrived', async () => {
  const { body: { id } } = await call('sales', 'post').send(create('EMPTY')).expect(201);
  await inspect(id, 0).expect(200);
  await decide(id).expect(409, { error: 'NOTHING_RECEIVED' });
  await decide(id, 'REJECTED').expect(200);
}, 60_000);

it('posts one cross-branch payment, credits stock by condition and reverses only seller profit', async () => {
  const order = { reference: 'PART', invoiceNo: 'DAM-1', warehouseId: 2,
    lines: [{ saleLineId: 2, quantity: 2 }, { saleLineId: 3, quantity: 1 }] };
  const { body: { id } } = await call('sales', 'post').send(order).expect(201);
  const queued = (await call('warehouse', 'get', '?status=REQUESTED').expect(200)).body;
  expect(queued[0].id).toBe(id);
  expect(JSON.stringify(queued)).not.toMatch(/Syp|cost|profit|soldBy|branchId/i);
  const lines = [{ saleLineId: 2, received: 1, condition: 'SELLABLE' },
    { saleLineId: 3, received: 1, condition: 'DAMAGED' }];
  const check = (items: unknown[]) => call('warehouse', 'patch', '/' + id + '/inspection').send({ lines: items });
  await check(lines.slice(1)).expect(400);
  await check(lines).expect(200);
  await check(lines).expect(200);
  await check([{ ...lines[0], received: 2 }, lines[1]]).expect(409);
  const review = (await call('manager', 'get', '?status=INSPECTED').expect(200)).body;
  expect(review[0]).toMatchObject({ id, refundSyp: '17.33' });
  await decide(id).expect(200);
  await decide(id).expect(200);
  const due = (await call('accountant', 'get', '?status=APPROVED').expect(200)).body;
  expect(due[0]).toMatchObject({ id, refundSyp: '17.33' });
  const stock = () => db.sql`SELECT jsonb_build_array("warehouseId","productId",available,damaged) AS data
    FROM "Stock" WHERE "productId" IN (2,3) ORDER BY "warehouseId","productId"`;
  const cash = () => db.sql`SELECT to_jsonb("balanceSyp"::text) AS data FROM "RegisterBalance" ORDER BY id`;
  expect(await stock()).toEqual([[1,2,0,0],[1,3,0,0]]);
  expect(await cash()).toEqual(['1000.00','37.32']);
  await pay(id,'PAY-1',2).expect(404);
  const paid = (await pay(id,'PAY-1').expect(201)).body;
  expect(paid).toMatchObject({ status: 'REFUNDED', refundSyp: '17.33', replay: false });
  await pay(id,'PAY-1').expect(200, { ...paid, replay: true });
  await pay(id,'NEW-REF').expect(409);
  expect(await cash()).toEqual(['982.67','37.32']);
  expect(await stock()).toEqual([[1,2,0,0],[1,3,0,0],[2,2,1,0],[2,3,0,1]]);
  const [day] = await db.sql<string>`SELECT to_jsonb(("paidAt" AT TIME ZONE 'Asia/Damascus')::date) AS data
    FROM "Refund" WHERE "paymentRef"='PAY-1'`;
  const statement = await http.get('/api/branches/2/sales/cash?day=' + day)
    .auth(tokens.get('accountant')!, { type: 'bearer' }).expect(200);
  expect(statement.body.rows).toContainEqual(expect.objectContaining({
    register: 'North', reference: 'PAY-1', cashOutSyp: '17.33', netCashSyp: '-17.33',
  }));
  expect(statement.body.totals.cashOutSyp).toBe('17.33');
  expect(JSON.stringify(statement.body)).not.toMatch(/DAM-1|cost|profit/i);
  expect(await db.sql`SELECT to_jsonb(count(*)) AS data FROM "StockMovement" WHERE kind='RETURN'`).toEqual([2]);
  expect(await db.sql`SELECT jsonb_build_array("branchId",count(*)) AS data FROM "AuditEvent"
    WHERE entity='ReturnRequest' AND "entityId"=${id} GROUP BY "branchId" ORDER BY "branchId"`).toEqual([[1,4],[2,4]]);
  expect(await db.sql`SELECT jsonb_build_array("branchId",sum("grossSyp"-"discountSyp"-"refundSyp")::text,
    sum("grossSyp"-"discountSyp"-"refundSyp"-"netCostSyp")::text) AS data
    FROM "ProfitEvent" GROUP BY "branchId" ORDER BY "branchId"`).toEqual([[1,'19.99','11.99'],[2,'1000.00','600.00']]);
  const remaining = { ...order, reference: 'FINAL', lines: order.lines.slice(0,1) };
  const final = (await call('sales','post').send(remaining).expect(201)).body.id;
  await call('warehouse','patch','/' + final + '/inspection')
    .send({ lines: [{ saleLineId: 2, received: 2, condition: 'SELLABLE' }] }).expect(200);
  await decide(final).expect(200);
  await pay(final,'PAY-1').expect(409);
  expect(await cash()).toEqual(['982.67','37.32']);
  expect((await pay(final,'PAY-2').expect(201)).body.refundSyp).toBe('19.99');
  expect(await cash()).toEqual(['962.68','37.32']);
  await call('sales','post').send({ ...remaining, reference: 'EXCESS' }).expect(409);
}, 180_000);
