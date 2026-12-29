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
const inventory = '/branches/2/inventory';
const products = '/products';
const adjustments = inventory + '/adjustments';
let ops: string, manager: string, warehouse: string;

function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, token = ops) {
  return http[method]('/api' + path).auth(token, { type: 'bearer' });
}

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  db.execute(readFileSync(new URL('../local/sample.sql', import.meta.url), 'utf8'));
  async function login(name: string) {
    const response = await http.post('/api/auth/login').set('X-BranchFlow', '1')
      .send({ email: name + '@example.com', password }).expect(200);
    return response.body.accessToken;
  }
  ops = await login('ops');
  manager = await login('manager');
  warehouse = await login('warehouse');
}, 300_000);
afterAll(() => db.close());

const product = { name: 'Adapter', categoryId: 1, supplierIds: [1], priceSyp: '1200.25', costSyp: 500 };
async function open(sku: string, available: number, lowThreshold = 0) {
  const { body } = await call('post', products).send({ ...product, sku }).expect(201);
  const pair = { warehouseId: 2, productId: body.id };
  await call('post', inventory + '/stock').send({ ...pair, available, lowThreshold }).expect(201);
  return pair;
}

it('keeps SKU, price and supplier edits exact, reversible and private', async () => {
  for (const actor of [warehouse, manager]) {
    await call('get', products, actor).expect(403);
    await call('post', products, actor).send({ ...product, sku: 'Denied' }).expect(403);
  }
  await call('post', products).send({ ...product, sku: 'Test', priceSyp: '1.234' }).expect(400);
  await call('post', products).send({ ...product, sku: 'Test', costSyp: -1 }).expect(400);
  await call('post', products).send({ ...product, sku: 'Test', supplierIds: [1,1] }).expect(400);
  await call('post', products).send({ ...product, sku: 'Test', categoryId: 999 }).expect(409);
  const { body } = await call('post', products).send({ ...product, sku: ' adp-7 ' }).expect(201);
  const path = products + '/' + body.id;
  expect(body).toMatchObject({ sku: 'ADP-7', costSyp: '500.00', priceSyp: '1200.25', supplierIds: [1] });
  await call('post', products).send({ ...product, sku: 'AdP-7' }).expect(409, { error: 'SKU_EXISTS' });
  await call('patch', path).send({ name: 'Rolled back', supplierIds: [999] }).expect(409);
  expect((await call('get', path).expect(200)).body).toEqual(body);
  expect((await call('get', products + '?q=adp&supplierId=1&categoryId=1')).body).toEqual([body]);
  const edited = await call('patch', path).send({ sku: 'test-7', costSyp: '9999999999999999.99', supplierIds: [] }).expect(200);
  expect(edited.body).toMatchObject({ sku: 'TEST-7', supplierIds: [], costSyp: '9999999999999999.99' });
  await call('delete', path).expect(204);
  await call('get', path).expect(404);
  expect((await call('get', path + '?archived=true')).body.active).toBe(false);
  await call('patch', path).send({ active: true }).expect(200);
  await call('delete', '/products/1').expect(409, { error: 'PRODUCT_IN_USE' });
  const history = await db.sql`SELECT details AS data FROM "AuditEvent" WHERE entity='Product' AND "entityId"=${body.id}`;
  expect(history).toHaveLength(4);
  expect(JSON.stringify(history)).not.toContain('costSyp');
}, 40000);

it('separates balances, records one opening, and computes threshold alerts without leaking costs', async () => {
  const pair = await open('ALERT-1', 5, 5);
  const path = inventory + '/stock';
  await call('post', path).send({ ...pair, available: 999 }).expect(409, { error: 'STOCK_EXISTS' });
  await call('post', path).send({ ...pair, warehouseId: 1, available: 2 }).expect(404);
  await call('post', '/branches/1/inventory/stock').send({ ...pair, warehouseId: 1, available: 10 }).expect(201);
  await call('patch', path).send({ ...pair, lowThreshold: 1, available: 500 }).expect(400);
  await call('patch', path, manager).send({ ...pair, lowThreshold: 1 }).expect(403);
  await call('get', '/branches/1/inventory/alerts', warehouse).expect(403);
  await call('get', '/branches/2/staff', warehouse).expect(403);
  const alerts = inventory + '/alerts?q=alert-1';
  for (const token of [manager, warehouse]) {
    const { body } = await call('get', alerts, token).expect(200);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ available: 5, lowStock: true, lowThreshold: 5 });
    expect(body[0]).not.toHaveProperty('costSyp');
  }
  expect((await call('get', alerts)).body[0].costSyp).toBe('500.00');
  await call('patch', path).send({ ...pair, lowThreshold: 4 }).expect(200);
  expect((await call('get', alerts)).body).toEqual([]);
  const movements = await call('get', inventory + '/movements?productId=' + pair.productId).expect(200);
  expect(movements.body).toMatchObject([{ kind: 'OPENING', delta: 5, name: 'Adapter', sku: 'ALERT-1', warehouse: 'Aleppo warehouse' }]);
  expect(movements.body[0]).not.toHaveProperty('costSyp');
}, 40000);

it('posts the warehouse discrepancy once, preserving a sale made before approval', async () => {
  const pair = await open('COUNT-1', 100, 95);
  const count = { ...pair, recorded: 100, counted: 95, reason: 'Shelf recount' };
  await call('post', adjustments, warehouse).send({ ...count, reason: ' ' }).expect(400);
  await call('post', adjustments, warehouse).send({ ...count, recorded: 98 }).expect(409);
  await call('post', adjustments, warehouse).send({ ...count, requestedAs: 'BRANCH_MANAGER' }).expect(403);
  await call('post', adjustments).send(count).expect(403);
  const { body } = await call('post', adjustments, warehouse).send(count).expect(201);
  expect(body).toMatchObject({ decision: 'PENDING', requestedAs: 'WAREHOUSE_MANAGER', recorded: 100 });
  await call('post', adjustments, warehouse).send(count).expect(409, { error: 'COUNT_PENDING' });
  const path = adjustments + '/' + body.id;
  const pending = await call('get', adjustments + '?decision=PENDING', manager).expect(200);
  expect(pending.body[0].canReview).toBe(true);
  const stock = inventory + '?productId=' + pair.productId;
  expect((await call('get', stock)).body[0].available).toBe(100);
  const approve = { decision: 'APPROVED' };
  await call('patch', path).send(approve).expect(403);
  await call('patch', path, warehouse).send(approve).expect(403);
  await call('patch', '/branches/1/inventory/adjustments/' + body.id, manager).send(approve).expect(403);
  // Model a subsequent sale of three units in the test fixture.
  await db.sql`UPDATE "Stock" SET available=available-3 WHERE "warehouseId"=2 AND "productId"=${pair.productId}
    RETURNING to_jsonb(id) AS data`;
  const posted = await call('patch', path, manager).send(approve).expect(200);
  expect(posted.body).toMatchObject({ decision: 'APPROVED', available: 92, reviewedById: 2 });
  await call('patch', path, manager).send(approve).expect(409, { error: 'ALREADY_REVIEWED' });
  expect((await call('get', stock)).body[0]).toMatchObject({ available: 92, lowStock: true });
  const movements = await call('get', inventory + '/movements?productId=' + pair.productId).expect(200);
  expect(movements.body).toMatchObject([{ kind: 'ADJUSTMENT', delta: -5 }, { kind: 'OPENING', delta: 100 }]);
  const history = await db.sql`SELECT details AS data FROM "AuditEvent" WHERE entity='Adjustment'
    AND "entityId"=${body.id} AND "branchId"=2 ORDER BY id`;
  expect(history).toMatchObject([{ decision: 'PENDING' }, {
    recorded: 100, counted: 95, reason: 'Shelf recount', requestedById: 3, reviewedById: 2, before: 97, after: 92,
  }]);
}, 45000);

it('routes manager requests to operations, rejects self-review and leaves rejected counts unchanged', async () => {
  const pair = await open('COUNT-2', 0);
  const count = { ...pair, counted: 4, reason: 'Found unopened box' };
  const first = (await call('post', adjustments, manager).send(count).expect(201)).body;
  const url = adjustments + '/' + first.id;
  await call('patch', url, manager).send({ decision: 'APPROVED' }).expect(403, { error: 'SELF_APPROVAL' });
  expect((await call('get', adjustments + '?productId=' + pair.productId, warehouse)).body).toEqual([]);
  await call('delete', '/products/' + pair.productId).expect(409);
  await call('patch', url).send({ decision: 'REJECTED' }).expect(200);
  await call('patch', url).send({ decision: 'APPROVED' }).expect(409);
  expect((await call('get', inventory + '?productId=' + pair.productId)).body[0].available).toBe(0);
  expect((await call('get', inventory + '/movements?productId=' + pair.productId)).body).toEqual([]);
  const second = (await call('post', adjustments, manager).send(count).expect(201)).body;
  const posted = await call('patch', adjustments + '/' + second.id).send({ decision: 'APPROVED' }).expect(200);
  expect(posted.body).toMatchObject({ available: 4, reviewedById: 1 });
}, 40000);

it('keeps a count pending when applying it would make stock negative', async () => {
  const pair = await open('COUNT-3', 5);
  const request = await call('post', adjustments, warehouse)
    .send({ ...pair, counted: 1, reason: 'Missing units' }).expect(201);
  const path = adjustments + '/' + request.body.id;
  const pending = await call('get', adjustments + '?productId=' + pair.productId, manager).expect(200);
  expect(pending.body).toMatchObject([{ name: 'Adapter', sku: 'COUNT-3', warehouse: 'Aleppo warehouse', canReview: true }]);
  expect(pending.body[0]).not.toHaveProperty('costSyp');
  await db.sql`UPDATE "Stock" SET available=2 WHERE "warehouseId"=2 AND "productId"=${pair.productId}
    RETURNING to_jsonb(id) AS data`;
  await call('patch', path, manager).send({ decision: 'APPROVED' }).expect(409, { error: 'STOCK_OUT_OF_RANGE' });
  expect((await call('get', inventory + '?productId=' + pair.productId)).body[0].available).toBe(2);
  expect((await call('get', adjustments + '?productId=' + pair.productId)).body[0].decision).toBe('PENDING');
  expect(await db.sql`SELECT to_jsonb(count(*)) AS data FROM "StockMovement"
    WHERE "adjustmentId"=${request.body.id}`).toEqual([0]);
  await call('patch', path, manager).send({ decision: 'REJECTED' }).expect(200);
}, 30000);

it('prevents a multi-role manager from approving their own warehouse count', async () => {
  const pair = await open('COUNT-4', 100);
  await db.sql`INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (2,'WAREHOUSE_MANAGER')
    RETURNING to_jsonb(id) AS data`;
  try {
    const { body } = await call('post', adjustments, manager)
      .send({ ...pair, counted: 95, requestedAs: 'WAREHOUSE_MANAGER', reason: 'Count' }).expect(201);
    await call('patch', adjustments + '/' + body.id, manager)
      .send({ decision: 'APPROVED' }).expect(403, { error: 'SELF_APPROVAL' });
    expect((await call('get', inventory + '?productId=' + pair.productId)).body[0].available).toBe(100);
  } finally {
    await db.sql`DELETE FROM "EmployeeRole" WHERE "employeeId"=2 AND role='WAREHOUSE_MANAGER'
      RETURNING to_jsonb(id) AS data`;
  }
}, 30000);
