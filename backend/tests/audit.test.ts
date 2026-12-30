import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { disposableDatabase } from '../local/postgres.ts';
import { createApp } from '../src/app.ts';
import { bootstrap } from '../src/bootstrap.ts';

const db = disposableDatabase();
const http = request(createApp(db.sql, { secret: randomBytes(32).toString('hex'), secureCookies: false }));
const tokens = new Map<string,string>();
function read(query = '', role = 'ops') {
  return http.get('/api/audit?' + query).auth(tokens.get(role)!, { type: 'bearer' });
}

beforeAll(async () => {
  db.migrate();
  const password = randomBytes(24).toString('hex');
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample','returns','transfers','showcase']) {
    db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  }
  db.execute(`INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details,"occurredAt") VALUES
    (NULL,1,'UPDATE','Product',1,'{"before":{"name":"Old","costSyp":"secret"},"after":{"name":"Updated","profit":"secret"}}','2025-01-31T21:00:00Z'),
    (2,1,'UPDATE','Employee',2,'{"before":{"name":"User"},"after":{"name":"Local user","email":"secret","passwordHash":"secret"},"passwordReset":true}','2025-01-31T20:59:59Z'),
    (2,2,'CREATE','Sale',99,'{"invoiceNo":"SAFE","lines":[{"name":"Cable","quantity":1,"unitCostSyp":"secret","sku":{"secret":true}}]}','2025-01-31T21:00:00Z');
    INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details,"occurredAt")
      SELECT 2,2,'CREATE','Register',i,'{"name":"Same timestamp"}','2025-01-01T10:00:00Z' FROM generate_series(1,27) i;`);
  for (const name of ['ops','manager','sales','warehouse','accountant']) {
    const session = await http.post('/api/auth/login').set('X-BranchFlow','1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name,session.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('enforces branch access, including searches and actors from other branches', async () => {
  await http.get('/api/audit').expect(401);
  for (const role of ['warehouse','sales','accountant']) await read('',role).expect(403);
  for (const query of ['branchId=1','branchId=company']) await read(query,'manager').expect(403);
  const local = (await read('q=move-101','manager').expect(200)).body.entries;
  expect(local).toHaveLength(1);
  expect(local[0]).toMatchObject({ branchId: 2, actor: null, actorId: null, action: 'DISPATCH', facts: { reference: 'MOVE-101' } });
  expect((await read('q=Karim','manager')).body.entries).toEqual([]);
  expect((await read('q=move-101')).body.entries).toHaveLength(2);
  expect((await read('entity=Product','manager')).body.entries).toEqual([]);
  expect((await read('branchId=2&entity=ReturnRequest&action=REFUNDED&q=RET-1005','manager')).body.entries)
    .toMatchObject([{ facts: { invoiceNo: 'DAM-1005' }, actor: 'Maya Saleh' }]);
}, 60000);

it('returns only selected fields and uses inclusive Damascus dates', async () => {
  const product = (await read('branchId=company&from=2025-02-01&to=2025-02-01')).body.entries;
  expect(product).toHaveLength(1);
  expect(product[0]).toMatchObject({ before: { name: 'Old' }, after: { name: 'Updated' } });
  const employee = (await read('to=2025-01-31&entity=Employee','manager')).body.entries;
  expect(employee).toHaveLength(1);
  expect(employee[0].after).toEqual({ name: 'Local user' });
  const sale = (await read('q=SAFE','manager')).body.entries;
  expect(sale[0].lines).toEqual([{ name: 'Cable', quantity: 1 }]);
  expect(JSON.stringify({ product, employee, sale })).not.toMatch(/secret|password|profit|costSyp|email|accessReset/i);
  expect((await read('q=secret')).body.entries).toEqual([]);
}, 60000);

it('pages tied events once and rejects bad ranges or cursors', async () => {
  const first = (await read('q=timestamp','manager').expect(200)).body;
  expect(first.entries).toHaveLength(25);
  expect(first.hasMore).toBe(true);
  const last = first.entries.at(-1);
  const next = new URLSearchParams({ q: 'timestamp', beforeId: String(last.id), beforeTime: last.occurredAt });
  const second = (await read(String(next),'manager').expect(200)).body;
  expect(second.entries).toHaveLength(2);
  expect(second.hasMore).toBe(false);
  expect(new Set([...first.entries,...second.entries].map(row => row.id)).size).toBe(27);
  for (const query of ['from=2026-02-29','from=2026-03-01&to=2026-01-01','entity=Session','beforeId=1','branchId=0']) {
    await read(query).expect(400);
  }
}, 60000);
