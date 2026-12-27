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
const login = (email: string, value = password) => http.post('/api/auth/login')
  .set('X-BranchFlow', '1').send({ email, password: value });
let ops: string;
let local: string;

function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, token = ops) {
  return http[method]('/api/branches' + path).auth(token, { type: 'bearer' });
}

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  db.execute(readFileSync(new URL('../local/sample.sql', import.meta.url), 'utf8'));
  ops = (await login('ops@example.com').expect(200)).body.accessToken;
  local = (await login('manager@example.com').expect(200)).body.accessToken;
}, 300_000);
afterAll(() => db.close());

it('keeps staff reads branch-scoped and denies all mutations to branch managers', async () => {
  await http.post('/api/branches').send({}).expect(401);
  await call('get', '/2/staff/2', local).expect(200);
  await call('get', '/2/staff/1', local).expect(404);
  await call('get', '/1/staff/1', local).expect(403);
  await call('get', '?archived=true', local).expect(403);
  await call('post', '', local).send({ code: 'AAA', name: 'Denied' }).expect(403);
  await call('patch', '/2', local).send({ name: 'Denied' }).expect(403);
  await call('delete', '/2', local).expect(403);
  await call('post', '/2/staff', local).send({}).expect(403);
  await call('patch', '/2/staff/2', local).send({ roles: ['OPERATIONS_MANAGER'] }).expect(403);
  await call('delete', '/2/staff/2', local).expect(403);
  expect(await db.sql`SELECT manage_branch(2,2,'{"name":"Denied"}') AS data`).toEqual([{ error: 'FORBIDDEN' }]);
  expect(await db.sql`SELECT manage_employee(2,2,2,'{"active":false}') AS data`).toEqual([{ error: 'FORBIDDEN' }]);
}, 30000);

it('validates branch edits, archives only unused branches and restores without losing history', async () => {
  await call('post', '').send({ code: '!', name: ' ' }).expect(400);
  await call('patch', '/2').send({}).expect(400);
  await call('delete', '/2').expect(409, { error: 'BRANCH_IN_USE' });
  const created = await call('post', '').send({ code: ' hom ', name: 'حمص' }).expect(201);
  const id = created.body.id;
  expect(created.body).toMatchObject({ code: 'HOM', name: 'حمص' });
  await call('post', '').send({ code: 'HOM', name: 'Duplicate' }).expect(409, { error: 'BRANCH_CODE_EXISTS' });
  await call('patch', '/' + id).send({ code: 'DAM' }).expect(409);
  await call('patch', '/' + id).send({ name: 'Homs' }).expect(200);
  expect((await call('get', '/' + id).expect(200)).body.name).toBe('Homs');
  await call('delete', '/' + id).expect(204);
  await call('get', '/' + id).expect(404);
  expect((await call('get', '?archived=true').expect(200)).body).toContainEqual({ id, code: 'HOM', name: 'Homs' });
  await call('patch', '/' + id).send({ archived: false }).expect(200);
  await call('get', '/' + id).expect(200);
  expect(await db.sql`SELECT to_jsonb(action) AS data FROM "AuditEvent"
    WHERE entity='Branch' AND "entityId"=${id} AND "actorId"=1 ORDER BY id`)
    .toEqual(['CREATE','UPDATE','ARCHIVE','RESTORE']);
}, 30000);

it('validates role assignments and blocks self-demotion and deactivation', async () => {
  await call('patch', '/1/staff/1').send({ roles: ['EMPLOYEE'] }).expect(403, { error: 'SELF_ACCESS_CHANGE' });
  await call('delete', '/1/staff/1').expect(403);
  await call('patch', '/1/staff/1').send({ branchId: 2 }).expect(403);
  for (const roles of [[], ['MANAGER'], ['ACCOUNTANT', 'ACCOUNTANT']]) {
    await call('patch', '/2/staff/2').send({ roles }).expect(400);
  }
  await call('patch', '/2/staff/2').send({ passwordHash: 'invalid' }).expect(400);
  await call('patch', '/2/staff/2').send({ password: 'short' }).expect(400);
  await call('patch', '/2/staff/1').send({ name: 'Wrong branch' }).expect(404);
  await call('get', '/1/staff/2147483648').expect(400);
}, 30000);

it('creates, transfers, resets and disables an employee with role and session changes audited', async () => {
  const account = { name: 'Employee', email: 'Staff@example.com', password, roles: ['SALES_STAFF'] };
  const created = await call('post', '/1/staff').send(account).expect(201);
  const id = created.body.id;
  expect(created.body).toEqual({ id, active: true, name: account.name, email: 'staff@example.com', branchId: 1, roles: account.roles });
  await call('post', '/2/staff').send(account).expect(409, { error: 'EMAIL_EXISTS' });
  const source = '/1/staff/' + id;
  const destination = '/2/staff/' + id;
  await call('patch', source).send({ email: 'ops@example.com', name: 'Should roll back' }).expect(409);
  expect((await call('get', source).expect(200)).body.name).toBe(account.name);
  const first = (await login(account.email).expect(200)).body.accessToken;
  await call('get', '/1/staff', first).expect(403);
  const roles = ['BRANCH_MANAGER', 'WAREHOUSE_MANAGER'];
  await call('patch', source).send({ branchId: 99, roles }).expect(404);
  const moved = await call('patch', source).send({ name: 'New manager', branchId: 2, roles }).expect(200);
  expect(moved.body).toMatchObject({ name: 'New manager', branchId: 2, roles });
  await call('get', source).expect(404);
  await call('get', destination, local).expect(200);
  await call('get', '', first).expect(401);
  const second = (await login(account.email).expect(200)).body.accessToken;
  await call('get', '/2/staff', second).expect(200);
  await call('get', '/1/staff', second).expect(403);
  const nextPassword = randomBytes(24).toString('hex');
  await call('patch', destination).send({ password: nextPassword }).expect(200);
  await call('get', '', second).expect(401);
  await login(account.email).expect(401);
  const current = await login(account.email, nextPassword).expect(200);
  await call('delete', destination).expect(204);
  await login(account.email, nextPassword).expect(401);
  await call('patch', destination).send({ active: true }).expect(200);
  await call('get', '', current.body.accessToken).expect(401);
  await http.post('/api/auth/refresh').set('X-BranchFlow','1')
    .set('Cookie', String(current.headers['set-cookie']).split(';')[0]!).expect(401);
  await login(account.email, nextPassword).expect(200);
  const events = await db.sql<{action: string; branchId: number}>`SELECT to_jsonb(a) AS data FROM "AuditEvent" a
    WHERE entity='Employee' AND "entityId"=${id} AND "actorId"=1 ORDER BY id`;
  expect(events.map(e => [e.action,e.branchId])).toEqual([
    ['CREATE',1], ['TRANSFER_IN',2], ['TRANSFER_OUT',1], ['UPDATE',2], ['DEACTIVATE',2], ['REACTIVATE',2],
  ]);
  const audit = JSON.stringify(events);
  expect(audit).not.toMatch(/passwordHash|scrypt-v1|tokenHash/);
  expect(audit).not.toContain(password);
  expect(audit).not.toContain(nextPassword);
}, 60000);
