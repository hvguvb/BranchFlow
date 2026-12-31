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
type Notice = { kind:string; branchId:number; branch:string; count:number };
const read = (name:string) => http.get('/api/notifications').auth(tokens.get(name)!,{ type:'bearer' });
beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample', 'returns', 'transfers', 'showcase']) db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  for (const name of ['ops', 'manager', 'warehouse', 'sales', 'accountant', 'dam-accountant']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow', '1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('shows only current work for the signed-in role and branch', async () => {
  await http.get('/api/notifications').expect(401);
  await read('manager').query({branchId:1}).expect(400);
  await read('sales').expect(200,[]);
  await read('dam-accountant').expect(200,[]);
  const summary = async (name:string) => {
    const data:Notice[]=(await read(name).expect(200).expect('Cache-Control','no-store')).body;
    for (const row of data) {
      expect(row.branchId).toBe(2);
      expect(row.count).toBeGreaterThan(0);
      expect(Object.keys(row).sort()).toEqual(['branch','branchId','count','kind']);
    }
    return Object.fromEntries(data.map(row => [row.kind,row.count]));
  };
  expect(await summary('warehouse')).toEqual({incoming:1, delivery:1, inspect:1, low:expect.any(Number)});
  expect(await summary('manager')).toEqual({review:2,adjust:1,low:expect.any(Number)});
  expect(await summary('accountant')).toEqual({refund:1,voucher:1,customer:1});
  const ops:Notice[]=(await read('ops').expect(200)).body;
  expect(ops.filter(n => n.kind!=='low').map(n => [n.branchId,n.kind,n.count])).toEqual([
    [2,'adjust',1],[2,'customer',1],[2,'supplier',1],
  ]);
},120000);

it('updates the queues after cancellation without exposing voucher details', async () => {
  const [id]=await db.sql<number>`SELECT to_jsonb(id) AS data FROM "SupplierPayment" WHERE reference='SP-1002'`;
  await http.post('/api/branches/2/payables/'+id+'/cancel').auth(tokens.get('ops')!,{type:'bearer'})
    .send({reference:'SP-1002'}).expect(200);
  expect((await read('accountant')).body.some((n:Notice)=>n.kind==='voucher')).toBe(false);
  expect((await read('ops')).body.find((n:Notice)=>n.kind==='supplier').count).toBe(2);
},120000);
