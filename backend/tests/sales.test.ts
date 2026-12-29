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
const sales = '/api/branches/2/sales';
const other = '/api/branches/1/sales';
const till = { warehouseId: 2, registerId: 1 };
let ops: string, manager: string, seller: string, warehouse: string;
const get = (path: string, token: string) => http.get(path).auth(token, { type: 'bearer' });
const post = (path: string, token: string, data: object) =>
  http.post(path).auth(token, { type: 'bearer' }).send(data);

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  db.execute(readFileSync(new URL('../local/sample.sql', import.meta.url), 'utf8'));
  db.execute(`
    INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
      SELECT 2,'sales@example.com','Sales',"passwordHash" FROM "Employee" WHERE id=1;
    INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (4,'SALES_STAFF');
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp")
      VALUES ('A','Adapter',1,12.25,2.25), ('B','Battery',1,10.10,4), ('C','Case',1,7,3);
    INSERT INTO "Stock" ("warehouseId","productId",available,damaged)
      VALUES (2,2,5,0),(2,3,1,10),(2,4,3,0);`);
  async function login(name: string) {
    const response = await http.post('/api/auth/login').set('X-BranchFlow', '1')
      .send({ email: name + '@example.com', password }).expect(200);
    return response.body.accessToken;
  }
  ops = await login('ops');
  manager = await login('manager');
  seller = await login('sales');
  warehouse = await login('warehouse');
}, 300_000);
afterAll(() => db.close());

it('limits register management and keeps balances and costs out of checkout', async () => {
  const data = { name: 'South', openingSyp: '120.45' };
  await post(other + '/registers', manager, data).expect(403);
  await post(other + '/registers', ops, data).expect(201);
  await post(sales + '/registers', seller, data).expect(403);
  await post(sales + '/registers', manager, { ...data, openingSyp: -1 }).expect(400);
  const { body } = await post(sales + '/registers', manager, data).expect(201);
  expect(body).toMatchObject({ ...data, branchId: 2, balanceSyp: '120.45' });
  await post(sales + '/registers', manager, data).expect(409);
  await get(sales + '/registers', seller).expect(403);
  await get(sales + '/checkout', warehouse).expect(403);
  await get(other + '/checkout', seller).expect(403);
  const choices = (await get(sales + '/checkout', seller).expect(200)).body;
  expect(choices.registers).toContainEqual({ id: body.id, name: data.name });
  expect(JSON.stringify(choices)).not.toMatch(/balanceSyp|openingSyp|costSyp|available|Damascus/i);
  expect(await db.sql`SELECT details AS data FROM "AuditEvent"
    WHERE entity='Register' AND "actorId"=2 AND "branchId"=2`).toEqual([body]);
}, 120_000);

it('rejects other branches, unauthorized discounts, forged prices and invalid baskets', async () => {
  const item = { productId: 1, quantity: 1 };
  const order = { ...till, invoiceNo: 'DENIED', lines: [item] };
  await post(sales, manager, order).expect(403);
  await post(sales, warehouse, order).expect(403);
  await post(other, seller, order).expect(403);
  await post(sales, seller, { ...order, warehouseId: 1 }).expect(404);
  await post(sales, seller, { ...order, registerId: 999 }).expect(404);
  await post(sales, seller, { ...order, lines: [{ ...item, discountSyp: '0.01' }] }).expect(403);
  await post(sales, ops, { ...order, lines: [{ ...item, discountSyp: 501 }] }).expect(400);
  for (const lines of [[], [item,item], [{ ...item, quantity: 0 }], [{ ...item, unitPriceSyp: 1 }],
    [{ ...item, discountSyp: '0.001' }], [{ ...item, grantedById: 1 }]]) {
    await post(sales, seller, { ...order, lines }).expect(400);
  }
  expect(await db.sql`SELECT to_jsonb(id) AS data FROM "Sale" WHERE "invoiceNo"='DENIED'`).toEqual([]);
}, 120_000);

it('rejects the whole basket if one item only has damaged units to spare', async () => {
  await post(sales, seller, { ...till, invoiceNo: 'SHORT',
    lines: [{ productId: 1, quantity: 1 }, { productId: 3, quantity: 2 }] })
    .expect(409, { error: 'INSUFFICIENT_STOCK' });
  expect(await db.sql`SELECT to_jsonb(available) AS data FROM "Stock"
    WHERE "warehouseId"=2 AND "productId" IN (1,3) ORDER BY "productId"`).toEqual([2,1]);
  expect(await db.sql`SELECT to_jsonb(id) AS data FROM "Sale" WHERE "invoiceNo"='SHORT'`).toEqual([]);
}, 60_000);

it('issues a cashier invoice once and protects other sellers and branches', async () => {
  const order = { ...till, invoiceNo: 'alp-002', lines: [{ productId: 4, quantity: 3 }] };
  const { body } = await post(sales, seller, order).expect(201);
  expect(body).toMatchObject({ soldById: 4, totalSyp: '21.00', invoiceNo: 'ALP-002', currency: 'SYP' });
  expect((await post(sales, seller, order).expect(200)).body).toEqual(body);
  await post(sales, ops, order).expect(409);
  await post(sales, seller, { ...order, lines: [{ productId: 4, quantity: 1 }] }).expect(409);
  await get(sales, seller).expect(403);
  await get(sales + '/1', seller).expect(404);
  await get(other + '/' + body.id, ops).expect(404);
  await get(sales + '/' + body.id, seller).expect(200, body);
  await get(sales + '/invoice/alp-002', seller).expect(200, body);
  await get(sales + '/invoice/ALP1', seller).expect(404);
  await get(other + '/invoice/ALP-002', ops).expect(404);
  const { body: history } = await get(sales + '?invoiceNo=alp-002', manager).expect(200);
  expect(history).toHaveLength(1);
  expect(history[0].totalSyp).toBe('21.00');
  expect(await db.sql`SELECT to_jsonb(delta) AS data FROM "StockMovement"
    WHERE "saleLineId"=${body.lines[0].id}`).toEqual([-3]);
}, 120_000);

it('preserves snapshots, precise discounts, register credit, profit and one audit record', async () => {
  const register = (await post(sales + '/registers', ops, { name: 'Test', openingSyp: '0.30' }).expect(201)).body;
  const lines = [{ productId: 3, quantity: 1, expectedPriceSyp: '10.10' },
    { productId: 2, quantity: 2, discountSyp: '0.15', expectedPriceSyp: '12.25' }];
  const order = { ...till, registerId: register.id, invoiceNo: 'OPS-1', lines };
  await post(sales, ops, { ...order, lines: [lines[0], { ...lines[1], expectedPriceSyp: '12.24' }] })
    .expect(409, { error: 'PRICE_CHANGED' });
  await get(sales + '/invoice/OPS-1', ops).expect(404);
  const { body } = await post(sales, ops, order).expect(201);
  expect(body).toMatchObject({ grossSyp: '34.60', discountSyp: '0.15', totalSyp: '34.45' });
  expect(body.lines[0]).toMatchObject({ sku: 'A', name: 'Adapter', unitPriceSyp: '12.25', totalSyp: '24.35' });
  expect(JSON.stringify(body)).not.toMatch(/cost|profit/i);
  db.execute(`UPDATE "Product" SET name='Changed', sku='NEW', "priceSyp"=800,"costSyp"=700 WHERE id=2;`);
  await post(sales, ops, { ...order, lines: lines.reverse() }).expect(200, body);
  await get(sales + '/' + body.id, manager).expect(200, body);
  const registers = (await get(sales + '/registers', manager)).body;
  expect(registers).toContainEqual({ ...register, balanceSyp: '34.75' });
  expect(await db.sql`SELECT details AS data FROM "AuditEvent"
    WHERE entity='Sale' AND "entityId"=${body.id}`).toEqual([body]);
  expect(await db.sql`SELECT to_jsonb("grantedById") AS data FROM "SaleLine"
    WHERE "saleId"=${body.id} AND "discountSyp">0`).toEqual([1]);
  expect(await db.sql`SELECT to_jsonb(sum("grossSyp"-"discountSyp"-"netCostSyp")::text) AS data
    FROM "ProfitEvent" WHERE "productId" IN (2,3)`).toEqual(['25.95']);
}, 90_000);
