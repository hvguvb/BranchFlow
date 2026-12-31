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

const ledger = '/payables';
const read = (path = '', role = 'ops', home = 2) => call(role,'get',home,ledger + path);
const issue = (orderId: number, reference: string, amountSyp: string, role = 'ops') =>
  call(role,'post',2,ledger).send({ orderId, reference, amountSyp });
const cancel = (id: number, reference: string, role = 'ops') =>
  call(role,'post',2,ledger + '/' + id + '/cancel').send({ reference });

async function createOrder(reference: string) {
  return (await call('ops','post',2,'/purchases').send({
    reference, warehouseId:2, supplierId:1, lines:[
      { productId:1, quantity:2, unitCostSyp:'100.25' }, { productId:2, quantity:1, unitCostSyp:'10.01' },
    ],
  }).expect(201)).body;
}

it('keeps purchase debts private and authorizes only received, unpaid balances', async () => {
  for (const role of ['manager','warehouse','sales','accountant']) {
    await read('',role).expect(403);
    await issue(1,'X','1',role).expect(403);
  }
  await read('/vouchers','accountant',1).expect(403);
  await read('/vouchers','manager').expect(403);
  const order = await createOrder('PO-T');
  await read().expect(200,[]);
  await issue(order.id,'SP-A','4').expect(404);
  await call('warehouse','post',2,'/purchases/'+order.id+'/receive').send({ reference:'PO-T' }).expect(200);
  expect((await read()).body[0]).toMatchObject({ reference:'PO-T', totalSyp:'210.51', dueSyp:'210.51', paidSyp:'0.00' });
  await issue(order.id,'SP-A','0').expect(400);
  await issue(order.id,'SP-A','210.52').expect(409,{error:'EXCEEDS_DUE'});
  const voucher = (await issue(order.id,'SP-A','125.01').expect(201)).body;
  await issue(order.id,'SP-A','125.01').expect(200,{ ...voucher,replay:true });
  await issue(order.id,'SP-A','125.02').expect(409);
  await issue(order.id,'SP-B','10').expect(409,{error:'VOUCHER_PENDING'});
  const queue = (await read('/vouchers','accountant')).body;
  expect(queue).toMatchObject([{ reference:'SP-A',amountSyp:'125.01',status:'AUTHORIZED' }]);
  expect(JSON.stringify(queue)).not.toMatch(/PO-T|unitCost|totalSyp|dueSyp|quantity|productId|orderId/i);
  await cancel(voucher.id,'SP-A','accountant').expect(403);
  await cancel(voucher.id,'SP-A').expect(200);
  await cancel(voucher.id,'SP-A').expect(200);
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  await call('accountant','post',2,ledger+'/'+voucher.id+'/pay').send({ reference:'SP-A', registerId:1, day }).expect(409);
  expect((await read()).body[0].dueSyp).toBe('210.51');
}, 90000);

it('pays exactly once from an open local register and keeps supplier payments out of expenses', async () => {
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  const order = await createOrder('PO-U');
  await call('warehouse','post',2,'/purchases/'+order.id+'/receive').send({ reference:'PO-U' }).expect(200);
  const current = async () => (await read()).body.find((row: { id: number }) => row.id === order.id);
  const pay = (id: number, reference: string, registerId = 1, role = 'accountant', date = day) =>
    call(role,'post',2,ledger+'/'+id+'/pay').send({ reference, registerId, day:date });
  db.execute(`INSERT INTO "Register" ("branchId",name,"openingSyp") VALUES
    (1,'Other',500),(2,'Empty',0),(2,'Closed',500);
    SELECT record_cash_count(5,2,4,500,500,'',true,cash_day());`);
  const { id } = (await issue(order.id,'SP-B','100.10').expect(201)).body;
  await pay(id,'SP-B',1,'ops').expect(403);
  await pay(id,'SP-B',1,'accountant','2000-01-01').expect(409,{error:'DAY_CHANGED'});
  await pay(id,'SP-B',2).expect(404);
  await pay(id,'SP-B',3).expect(409,{error:'INSUFFICIENT_CASH'});
  await pay(id,'SP-B',4).expect(409,{error:'REGISTER_CLOSED'});
  await pay(id,'WRONG').expect(409);
  db.execute(`UPDATE "Supplier" SET name='New name' WHERE id=1;`);
  expect((await read('/vouchers','accountant')).body[0].supplier).toBe('Demo Cable Supply');
  await call('accountant','post',2,ledger+'/'+id+'/pay').send({reference:'SP-B',registerId:1,day,amountSyp:'1'}).expect(400);
  const paid = (await pay(id,'SP-B').expect(200)).body;
  await pay(id,'SP-B').expect(200,{ ...paid,replay:true });
  await pay(id,'SP-B',3).expect(409);
  await cancel(id,'SP-B').expect(409);
  const balance = async () => (await call('accountant','get',2,'/sales/registers')).body[0].balanceSyp;
  expect(await balance()).toBe('899.90');
  expect(await current()).toMatchObject({ paidSyp:'100.10',dueSyp:'110.41' });
  await issue(order.id,'SP-C','110.42').expect(409);
  const last = (await issue(order.id,'SP-C','110.41').expect(201)).body;
  await pay(last.id,'SP-C').expect(200);
  expect(await current()).toMatchObject({ paidSyp:'210.51',dueSyp:'0.00' });
  expect(await balance()).toBe('789.49');
  await issue(order.id,'SP-D','0.01').expect(409);
  const report = (await call('manager','get',2,'/sales/cash?day='+day)).body;
  expect(report.totals).toMatchObject({ supplierPaidSyp:'210.51',expenseSyp:'0',netCashSyp:'-210.51' });
  expect(report.rows).toHaveLength(2);
  expect(JSON.stringify(report)).not.toMatch(/PO-[TU]|Demo Cable|unitCost/i);
  const audit = (await http.get('/api/audit?entity=SupplierPayment&q=SP-B').auth(tokens.get('manager')!,{type:'bearer'}).expect(200)).body;
  expect(audit.entries).toMatchObject([{action:'PAID'},{action:'AUTHORIZED'}]);
  expect(JSON.stringify(audit)).not.toMatch(/paymentSyp|100.10|PO-T/);
}, 90000);

it('prevents payment by the authorizer even with both roles', async () => {
  const order = await createOrder('PO-DUAL');
  await call('warehouse','post',2,'/purchases/'+order.id+'/receive').send({ reference:'PO-DUAL' }).expect(200);
  db.execute(`INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (5,'OPERATIONS_MANAGER');`);
  const voucher = (await issue(order.id,'SP-DUAL','1','accountant').expect(201)).body;
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  await call('accountant','post',2,ledger+'/'+voucher.id+'/pay')
    .send({ reference:'SP-DUAL',registerId:1,day }).expect(403);
  await cancel(voucher.id,'SP-DUAL').expect(200);
}, 60000);
