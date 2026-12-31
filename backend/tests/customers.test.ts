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
const base = '/api/branches/2/sales';
const tokens = new Map<string, string>();
function call(role: string, method: 'get' | 'post' | 'patch', path = '', branch = 2) {
  return http[method](base.replace('/2/', '/' + branch + '/') + path).auth(tokens.get(role)!, { type: 'bearer' });
}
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

const customers = '/customers';
const customer = { name:'Rami', phone:'+963900000101' };
const basket = { invoiceNo:'CR-1', registerId:1, warehouseId:2, lines:[{ productId:1, quantity:2 }] };

async function issueCredit() {
  await call('sales','post',customers).send(customer).expect(403);
  await call('manager','get',customers).expect(403);
  await call('accountant','get',customers,1).expect(403);
  const remote = (await call('ops','post',customers,1).send(customer).expect(201)).body;
  const local = (await call('accountant','post',customers).send(customer).expect(201)).body;
  await call('ops','post',customers).send(customer).expect(409);
  const options = (await call('sales','get','/checkout').expect(200)).body;
  expect(options.customers).toEqual([{ id:local.id, name:'Rami', lastFour:'0101' }]);
  const credit = { customerId:local.id, depositSyp:'100.50' };
  const sell = (body: object) => call('sales','post').send({ ...basket, credit:body });
  await sell({ ...credit, customerId:remote.id }).expect(404);
  await sell({ ...credit, depositSyp:'1000' }).expect(400);
  const invoice = (await sell(credit).expect(201)).body;
  expect(invoice).toMatchObject({ customerName:'Rami', depositSyp:'100.50', totalSyp:'1000.00' });
  await sell({ ...credit, depositSyp:'50' }).expect(409);
  await call('sales','post').send(basket).expect(409);
  await call('ops','patch',customers+'/'+local.id).send({ ...customer, name:'Ali', active:false }).expect(200);
  expect((await sell(credit).expect(200)).body).toEqual(invoice);
  expect((await call('sales','get','/checkout')).body.customers).toEqual([]);
  expect((await call('accountant','get','/registers')).body[0].balanceSyp).toBe('1100.50');
}

it('scopes customers, replays credit sales and collections, then offsets returns before paying cash', async () => {
  await issueCredit();
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  const ledger = async () => (await call('accountant','get',customers).expect(200)).body[0];
  const invoice = (await ledger()).invoices[0];
  expect(invoice.dueSyp).toBe('899.50');
  const post = (amountSyp: string, reference = 'RC-1', role = 'accountant') =>
    call(role,'post',customers+'/collections').send({ day, saleId:invoice.id, reference, registerId:1, amountSyp });
  await post('1','BAD','ops').expect(403);
  await post('900').expect(409);
  await post('199.50').expect(201);
  await post('199.50').expect(200);
  await post('200').expect(409);
  const saleLineId = (await call('sales','get','/invoice/CR-1')).body.lines[0].id;
  const returns = (role:string, method:'get'|'patch'|'post', suffix='') =>
    http[method]('/api/branches/2/returns'+suffix).auth(tokens.get(role)!, { type:'bearer' });
  for (const index of [1,2]) {
    const request = await returns('sales','post').send({ reference:'RT-'+index, invoiceNo:'CR-1',
      warehouseId:2, lines:[{saleLineId,quantity:1}] }).expect(201);
    const path = '/' + request.body.id;
    await returns('warehouse','patch',path+'/inspection').send({ lines:[{saleLineId,received:1,condition:'SELLABLE'}] }).expect(200);
    await returns('manager','patch',path+'/review').send({decision:'APPROVED'}).expect(200);
    const ticket = (await returns('accountant','get','?status=APPROVED')).body[0];
    expect(ticket.cashRefundSyp).toBe(index===1?'0.00':'300.00');
    const settle = (expectedCashSyp?: string) => returns('accountant','post',path+'/refund')
      .send({ paymentRef:'R-'+index, registerId:1, expectedCashSyp });
    await settle().expect(409);
    if (index===2) {
      await post('100','RC-2').expect(201);
      await settle(ticket.cashRefundSyp).expect(409);
    }
    const cash = index===1?'0.00':'400.00';
    expect((await settle(cash).expect(201)).body.cashRefundSyp).toBe(cash);
    await settle(cash).expect(200);
  }
  await post('1','RC-3').expect(409);
  expect((await ledger()).invoices[0]).toMatchObject({ dueSyp:'0.00', collectedSyp:'299.50', offsetSyp:'600.00' });
  const report = (await call('accountant','get','/cash?day='+day).expect(200)).body;
  expect(report.totals).toMatchObject({cashInSyp:'400.00',cashOutSyp:'400.00',netCashSyp:'0.00'});
  expect((await call('accountant','get','/registers')).body[0].balanceSyp).toBe('1000.00');
},120000);

it('keeps zero-deposit invoices out of cash and serializes competing payments before closing', async () => {
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  const client = (await call('accountant','post',customers).send({name:'Maya',phone:'+963900000099'}).expect(201)).body;
  const till = (await call('ops','post','/registers').send({name:'Credit test'}).expect(201)).body;
  const sale = (await call('sales','post').send({...basket, invoiceNo:'CR-2', registerId:till.id,
    credit:{customerId:client.id,depositSyp:'0'}}).expect(201)).body;
  const cash = async () => (await call('accountant','get','/cash?day='+day).expect(200)).body.rows;
  expect(await cash()).not.toContainEqual(expect.objectContaining({reference:'CR-2'}));
  const post = (reference:string, amountSyp='600') => call('accountant','post',customers+'/collections')
    .send({ day, saleId:sale.id, reference, registerId:till.id, amountSyp });
  const payments = await Promise.all([post('COL-A'),post('COL-B')]);
  expect(payments.map(p => p.status).sort()).toEqual([201,409]);
  const ref = payments.find(p => p.status===201)!.body.reference;
  await call('accountant','post','/cash/closings').send({day,registerId:till.id,expectedSyp:'600',countedSyp:'600'}).expect(201);
  await post(ref).expect(200);
  await post('COL-C','1').expect(409,{ error:'REGISTER_CLOSED' });
  expect(await cash()).toContainEqual(expect.objectContaining({reference:ref,cashInSyp:'600.00'}));
},120000);

it('records one opening debt without a sale and credits cash only on collection', async () => {
  const [day] = await db.sql<string>`SELECT to_jsonb(cash_day()) AS data`;
  const info = {name:'Nour',phone:'+963900000011',openingDebtSyp:'150000.25'};
  const ledger = async () => (await call('accountant','get',customers).expect(200)).body
    .find((c:{phone:string}) => c.phone===info.phone);
  const till = (await call('ops','post','/registers').send({name:'Opening cash test'}).expect(201)).body;
  const balance = async () => (await call('accountant','get','/registers')).body
    .find((r:{id:number}) => r.id===till.id).balanceSyp;
  const before = (await call('accountant','get')).body;
  await call('accountant','post',customers).send({...info, openingDebtSyp:'-1'}).expect(400);
  await call('sales','post',customers).send(info).expect(403);
  const {id} = (await call('accountant','post',customers).send(info).expect(201)).body;
  expect(await ledger()).toMatchObject({dueSyp:'150000.25',invoices:[],opening:{collectedSyp:'0.00'}});
  expect(await balance()).toBe('0.00');
  expect((await call('accountant','get')).body).toEqual(before);
  await call('ops','patch',customers+'/'+id).send({...info,active:true,name:'Changed'}).expect(409);
  expect((await ledger()).name).toBe(info.name);
  const post = (amountSyp:string, reference='OPEN-1', openingCustomerId=id) =>
    call('accountant','post',customers+'/collections').send({openingCustomerId,amountSyp,day,registerId:till.id,reference});
  await post('150001').expect(409);
  await post('50000').expect(201);
  await post('50000').expect(200);
  await post('50001').expect(409);
  expect(await balance()).toBe('50000.00');
  expect(await ledger()).toMatchObject({dueSyp:'100000.25',opening:{collectedSyp:'50000.00',collections:[{reference:'OPEN-1'}]}});
  await post('100000.25','OPEN-2').expect(201);
  expect((await ledger()).dueSyp).toBe('0.00');
  await post('1','OPEN-3').expect(409);
  const remote = (await call('ops','post',customers,1).send(info).expect(201)).body;
  await post('1','OPEN-4',remote.id).expect(404);
  const existing = (await call('ops','post',customers).send({name:'Sara',phone:'+963900000010'}).expect(201)).body;
  await call('ops','patch',customers+'/'+existing.id).send({name:'Sara',phone:existing.phone,active:true,openingDebtSyp:'500'}).expect(200);
  await post('500','OPEN-5',existing.id).expect(201);
},120000);
