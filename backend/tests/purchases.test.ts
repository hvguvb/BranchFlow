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
function call(name: string, method: 'get' | 'post' | 'delete', branch: number, path: string) {
  return http[method]('/api/branches/' + branch + path).auth(tokens.get(name)!, { type: 'bearer' });
}
beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample', 'returns', 'transfers']) {
    db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  }
  db.execute(`
    INSERT INTO "Supplier" (name) VALUES ('Other');
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp") VALUES ('BOX','Box',1,99,20);
    INSERT INTO "ProductSupplier" ("productId","supplierId") VALUES (2,1);`);
  for (const name of ['ops','manager','warehouse','damascus','sales','accountant']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow','1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

const base = '/purchases';
const lines = [{ productId: 1, quantity: 3, unitCostSyp: '180.25' }, { productId: 2, quantity: 2, unitCostSyp: '10' }];
const order = { supplierId: 1, warehouseId: 2, reference: 'PO-1', lines };
const post = (body: object, role = 'ops') => call(role,'post',2,base).send(body);
const finish = (id: number, ref: string, role = 'warehouse', action = 'receive', home = 2) =>
  call(role,'post',home,base + '/' + id + '/' + action).send({ reference: ref });
const stock = () => db.sql`SELECT jsonb_build_array("productId",available,damaged,"lowThreshold") AS data
  FROM "Stock" WHERE "warehouseId"=2 ORDER BY "productId"`;

it('limits ordering to Operations and the selected supplier and warehouse', async () => {
  for (const role of ['warehouse','manager','sales','accountant']) {
    await post(order,role).expect(403);
    await call(role,'get',2,base + '/options').expect(403);
    await call(role,'get',1,base).expect(403);
  }
  for (const role of ['sales','accountant']) await call(role,'get',2,base).expect(403);
  const options = (await call('ops','get',2,base + '/options').expect(200)).body;
  expect(options.warehouses).toEqual([{ id: 2, name: 'Aleppo warehouse' }]);
  expect(options.products).toHaveLength(2);
  await post({ ...order, warehouseId: 1 }).expect(404);
  await post({ ...order, supplierId: 2 }).expect(409);
  await post({ ...order, lines: [lines[0],lines[0]] }).expect(400);
  await post({ ...order, lines: [{ ...lines[0], quantity: 0 }] }).expect(400);
  await post({ ...order, lines: [{ ...lines[0], unitCostSyp: '1.001' }] }).expect(400);
}, 60000);

it('receives the original quantities once, protects costs, and records the acting employee', async () => {
  const { body } = await post(order).expect(201);
  expect(body).toMatchObject({ status: 'ORDERED', totalSyp: '560.75' });
  await post({ ...order, lines: [...lines].reverse() }).expect(200,body);
  await post({ ...order, lines: [lines[0]] }).expect(409);
  expect(await stock()).toEqual([[1,2,0,2]]);
  db.execute(`UPDATE "Product" SET name='Changed', "costSyp"=501 WHERE id=1;`);
  for (const role of ['warehouse','manager']) {
    const list = (await call(role,'get',2,base+'?q=po-1&status=ORDERED').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/cost|totalSyp|180.25|Changed|phone/i);
  }
  await finish(body.id,'PO-1','ops').expect(403);
  await finish(body.id,'PO-1','manager').expect(403);
  await finish(body.id,'PO-1','damascus','receive',1).expect(404);
  await finish(body.id,'PO-1','warehouse','cancel').expect(403);
  await finish(body.id,'WRONG').expect(409);
  await call('warehouse','post',2,base+'/'+body.id+'/receive').send({ reference: 'PO-1',lines }).expect(400);
  const receipt = (await finish(body.id,'PO-1').expect(200)).body;
  expect(receipt.status).toBe('RECEIVED');
  expect(JSON.stringify(receipt)).not.toMatch(/cost|totalSyp|180.25/i);
  await finish(body.id,'PO-1').expect(200,receipt);
  await finish(body.id,'PO-1','ops','cancel').expect(409);
  expect((await post(order).expect(200)).body.totalSyp).toBe('560.75');
  expect(await stock()).toEqual([[1,5,0,2],[2,2,0,0]]);
  expect(await db.sql`SELECT jsonb_build_array(delta,"actorId") AS data FROM "StockMovement" WHERE kind='PURCHASE' ORDER BY "productId"`)
    .toEqual([[3,3],[2,3]]);
  const audit = (await http.get('/api/audit?entity=PurchaseOrder&q=PO-1').auth(tokens.get('manager')!,{type:'bearer'}).expect(200)).body;
  expect(audit.entries).toMatchObject([{ action:'RECEIVED',actorId:3 },{ action:'CREATE' }]);
  expect(JSON.stringify(audit)).not.toMatch(/cost|totalSyp|180.25/i);
}, 60000);

it('rolls back overflow, blocks archiving and allows cancellation without crediting stock', async () => {
  const large = { ...order, reference: 'PO-2', lines: [lines[0],{ ...lines[1], quantity: 2147483647 }] };
  const id = (await post(large).expect(201)).body.id;
  const before = await stock();
  await finish(id,'PO-2').expect(409,{error:'STOCK_OUT_OF_RANGE'});
  expect(await stock()).toEqual(before);
  await finish(id,'PO-2','ops','cancel').expect(200);
  await finish(id,'PO-2','ops','cancel').expect(200);
  await finish(id,'PO-2').expect(409);
  expect(await stock()).toEqual(before);
  db.execute(`INSERT INTO "Branch" (name,code) VALUES ('Homs','HMS');
    INSERT INTO "Warehouse" ("branchId",name) VALUES (3,'Homs warehouse');`);
  const pending = (await call('ops','post',3,base).send({ ...order, warehouseId: 3, reference:'PO-3' }).expect(201)).body;
  await call('ops','delete',3,'/warehouses/3').expect(409);
  await call('ops','delete',3,'').expect(409);
  await finish(pending.id,'PO-3','ops','cancel',3).expect(200);
  await call('ops','delete',3,'/warehouses/3').expect(204);
}, 60000);
