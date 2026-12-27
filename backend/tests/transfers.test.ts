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
const tokens = new Map<string, string>();
const route = { sourceId: 1, toBranchId: 2, destinationId: 2 };
function call(name: string, method: 'get' | 'post' | 'delete', branch: number, path: string) {
  return http[method]('/api/branches/' + branch + path).auth(tokens.get(name)!, { type: 'bearer' });
}
const dispatch = (body: object) => call('damascus','post',1,'/transfers').send(body);
const receive = (id: number, reference: string) =>
  call('warehouse','post',2,'/transfers/' + id + '/receive').send({ reference });
const balances = (product: number) => db.sql`SELECT jsonb_build_array("warehouseId",available,damaged,"lowThreshold") AS data
  FROM "Stock" WHERE "productId"=${product} ORDER BY "warehouseId"`;

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample', 'returns', 'transfers']) {
    db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  }
  db.execute(`
    INSERT INTO "Branch" (code,name) VALUES ('HOM','Homs');
    INSERT INTO "Warehouse" ("branchId",name,"archivedAt") VALUES (2,'Old',now());
    INSERT INTO "Register" ("branchId",name) VALUES (1,'Main');
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp")
      VALUES ('BOX','Box',1,99,20),('LID','Lid',1,60,10),('PAD','Pad',1,5,1),('CAP','Cap',1,7,2);
    INSERT INTO "Stock" ("warehouseId","productId",available,damaged,"lowThreshold")
      VALUES (1,2,6,2,1),(1,3,3,0,0),(2,3,1,2,5),(1,4,5,0,0),(1,5,1,0,0),(2,5,2147483647,0,0);`);
  for (const name of ['ops','manager','warehouse','damascus','sales','accountant']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow','1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('requires a local warehouse manager and two active warehouses in different branches', async () => {
  const order = { ...route, reference: 'DENIED', lines: [{ productId: 1, quantity: 1 }] };
  for (const name of ['manager','ops','sales','accountant']) {
    await call(name,'post',2,'/transfers').send(order).expect(403);
    await call(name,'post',2,'/transfers/1/receive').send({ reference: 'DENIED' }).expect(403);
  }
  await call('warehouse','post',1,'/transfers').send(order).expect(403);
  await call('sales','get',2,'/transfers').expect(403);
  await call('accountant','get',2,'/transfers/in-transit').expect(403);
  await call('manager','get',1,'/transfers').expect(403);
  await call('damascus','get',2,'/transfers/warehouses').expect(403);
  await call('warehouse','get',2,'/transfers/warehouses').expect(200,[{ id: 2, name: 'Aleppo warehouse' }]);
  await dispatch({ ...order, toBranchId: 1 }).expect(400);
  await dispatch({ ...order, sourceId: 2 }).expect(404);
  await dispatch({ ...order, destinationId: 1 }).expect(404);
  await dispatch({ ...order, destinationId: 3 }).expect(404);
  await dispatch({ ...order, toBranchId: 3 }).expect(404);
  await dispatch({ ...order, dispatchedById: 1 }).expect(400);
  for (const lines of [[], order.lines.concat(order.lines), [{productId: 1, quantity: 0}],
    [{productId: 1, quantity: 1.2}], [{productId: 1, quantity: -2}]]) {
    await dispatch({ ...order, lines }).expect(400);
  }
  expect(await db.sql`SELECT to_jsonb(id) AS data FROM "Transfer" WHERE reference='DENIED'`).toEqual([]);
}, 120_000);

it('rejects the entire dispatch when the last line requires damaged stock', async () => {
  const before = await balances(1);
  await dispatch({ ...route, reference: 'SHORT', lines: [
    { productId: 1, quantity: 10 }, { productId: 2, quantity: 7 },
  ] }).expect(409, { error: 'INSUFFICIENT_STOCK' });
  expect(await balances(1)).toEqual(before);
  expect(await db.sql`SELECT to_jsonb(id) AS data FROM "Transfer" WHERE reference='SHORT'`).toEqual([]);
}, 60_000);

it('deducts once, tracks in transit, and credits only the receiving warehouse once', async () => {
  const lines = [{ productId: 3, quantity: 2 }, { productId: 2, quantity: 6 }];
  const order = { ...route, reference: 'dam-alp-01', lines };
  const { body: shipment } = await dispatch(order).expect(201);
  const { id, reference } = shipment;
  expect(shipment).toMatchObject({ ...route, fromBranchId: 1, reference: 'DAM-ALP-01', status: 'IN_TRANSIT', receivedAt: null });
  expect(shipment.lines[0]).toMatchObject({ sku: 'BOX', name: 'Box', quantity: 6 });
  expect(JSON.stringify(shipment)).not.toMatch(/price|cost|margin|profit|password|email/i);
  await dispatch({ ...order, lines: [...lines].reverse() }).expect(200,shipment);
  await dispatch({ ...order, lines: lines.slice(1) }).expect(409, { error: 'TRANSFER_CONFLICT' });
  expect(await balances(2)).toEqual([[1,0,2,1]]);
  expect(await balances(3)).toEqual([[1,1,0,0],[2,1,2,5]]);
  const path = '/transfers/' + id;
  await call('ops','get',1,path).expect(200,shipment);
  await call('manager','get',2,path).expect(200,shipment);
  await call('ops','get',3,path).expect(404);
  await call('ops','get',3,'/transfers').expect(200,[]);
  await call('manager','get',2,'/transfers?direction=INBOUND&status=IN_TRANSIT&reference=dam-alp-01').expect(200,[shipment]);
  await call('manager','get',2,'/transfers?direction=OUTBOUND').expect(200,[]);
  await call('damascus','get',1,'/transfers/in-transit').expect(200,[
    { warehouseId: 1, productId: 2, outgoing: 6, incoming: 0 },
    { warehouseId: 1, productId: 3, outgoing: 2, incoming: 0 },
  ]);
  await call('warehouse','get',2,'/transfers/in-transit').expect(200,[
    { warehouseId: 2, productId: 2, outgoing: 0, incoming: 6 },
    { warehouseId: 2, productId: 3, outgoing: 0, incoming: 2 },
  ]);
  for (const branch of [1,2]) {
    await call('ops','post',branch,'/sales').send({ invoiceNo: 'LIMIT-' + branch, warehouseId: branch,
      registerId: branch === 1 ? 2 : 1, lines: [{ productId: 2, quantity: 1 }] })
      .expect(409, { error: 'INSUFFICIENT_STOCK' });
  }
  await call('damascus','post',1,path + '/receive').send({ reference }).expect(404);
  await call('damascus','post',2,path + '/receive').send({ reference }).expect(403);
  await call('warehouse','post',2,path + '/receive').send({ reference, lines }).expect(400);
  await receive(id,'WRONG').expect(409);
  db.execute(`UPDATE "Product" SET sku='RENAMED',name='New name' WHERE id=2;`);
  const { body: received } = await receive(id,reference).expect(200);
  expect(received).toMatchObject({ status: 'RECEIVED', lines: shipment.lines, receivedAt: expect.any(String) });
  await receive(id,reference).expect(200,received);
  await dispatch(order).expect(200,received);
  expect(await balances(2)).toEqual([[1,0,2,1],[2,6,0,0]]);
  expect(await balances(3)).toEqual([[1,1,0,0],[2,3,2,5]]);
  await call('warehouse','get',2,'/transfers/in-transit').expect(200,[]);
  await call('damascus','get',1,'/transfers?status=IN_TRANSIT').expect(200,[]);
  await call('ops','get',2,'/transfers?status=RECEIVED').expect(200,[received]);
  expect(await db.sql`SELECT jsonb_build_array(m.kind,m."warehouseId",m.delta) AS data
    FROM "StockMovement" m JOIN "TransferLine" l ON l.id=m."transferLineId"
    WHERE l."transferId"=${id} ORDER BY l."productId",m.id`).toEqual([
    ['DISPATCH',1,-6],['RECEIPT',2,6],['DISPATCH',1,-2],['RECEIPT',2,2],
  ]);
  expect(await db.sql`SELECT jsonb_build_array("branchId",action,"actorId",details->'lines') AS data
    FROM "AuditEvent" WHERE entity='Transfer' AND "entityId"=${id} ORDER BY "branchId",id`).toEqual([
    [1,'DISPATCH',6,shipment.lines],[1,'RECEIPT',3,shipment.lines],
    [2,'DISPATCH',6,shipment.lines],[2,'RECEIPT',3,shipment.lines],
  ]);
}, 180_000);

it('rolls back every receipt line on overflow and leaves the transfer available to retry', async () => {
  const order = { ...route, reference: 'LIMIT', lines: [{ productId: 4, quantity: 1 }, { productId: 5, quantity: 1 }] };
  const { body: { id } } = await dispatch(order).expect(201);
  await receive(id,order.reference).expect(409,{ error: 'STOCK_OUT_OF_RANGE' });
  expect(await balances(4)).toEqual([[1,4,0,0]]);
  const { body } = await call('warehouse','get',2,'/transfers/' + id).expect(200);
  expect(body.status).toBe('IN_TRANSIT');
  db.execute(`UPDATE "Stock" SET available=0 WHERE "warehouseId"=2 AND "productId"=5;`);
  await receive(id,order.reference).expect(200);
  expect(await balances(4)).toEqual([[1,4,0,0],[2,1,0,0]]);
}, 90_000);
