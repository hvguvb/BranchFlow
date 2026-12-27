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
const warehouses = '/branches/2/warehouses';
let ops: string;
let manager: string;

function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, token = ops) {
  return http[method]('/api' + path).auth(token, { type: 'bearer' });
}

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  db.execute(readFileSync(new URL('../local/sample.sql', import.meta.url), 'utf8'));
  const login = (email: string) => http.post('/api/auth/login').set('X-BranchFlow', '1')
    .send({ email, password }).expect(200);
  ops = (await login('ops@example.com')).body.accessToken;
  manager = (await login('manager@example.com')).body.accessToken;
}, 300_000);
afterAll(() => db.close());

it('limits managers to their own active warehouses, including searches and individual IDs', async () => {
  await http.get('/api/categories').expect(401);
  const list = await call('get', warehouses + '?q=ALEPPO', manager).expect(200);
  expect(list.body).toEqual([{ id: 2, name: 'Aleppo warehouse', branchId: 2, archivedAt: null }]);
  await call('get', warehouses + '/2', manager).expect(200);
  await call('get', warehouses + '/1', manager).expect(404);
  await call('get', warehouses + '?archived=true', manager).expect(403);
  await call('get', '/branches/1/warehouses', manager).expect(403);
  for (const path of ['/categories', '/suppliers']) {
    await call('get', path, manager).expect(403);
    await call('get', path + '/1', manager).expect(403);
  }
  for (const path of [warehouses, '/categories', '/suppliers']) {
    await call('post', path, manager).send({ name: 'Denied' }).expect(403);
    await call('patch', path + '/1', manager).send({ name: 'Denied' }).expect(403);
    await call('delete', path + '/1', manager).expect(403);
  }
  expect(await db.sql`SELECT manage_inventory_record(2,'Warehouse',2,2,'{"name":"Denied"}') AS data`)
    .toEqual([{ error: 'FORBIDDEN' }]);
}, 40000);

it('keeps warehouse names unique per branch, archives only idle warehouses and audits each change', async () => {
  const created = await call('post', warehouses).send({ name: ' Damascus warehouse ' }).expect(201);
  const id = created.body.id;
  const url = warehouses + '/' + id;
  expect(created.body).toMatchObject({ branchId: 2, name: 'Damascus warehouse' });
  await call('post', warehouses).send({ name: 'Damascus warehouse' }).expect(409, { error: 'NAME_EXISTS' });
  await call('patch', url).send({ branchId: 1 }).expect(400);
  await call('patch', '/branches/1/warehouses/' + id).send({ name: 'Wrong' }).expect(404);
  await call('patch', url).send({ name: 'مستودع حلب' }).expect(200);
  const search = await call('get', warehouses + '?q=' + encodeURIComponent('حلب')).expect(200);
  expect(search.body).toEqual([{ id, branchId: 2, name: 'مستودع حلب', archivedAt: null }]);
  await call('delete', warehouses + '/2').expect(409, { error: 'WAREHOUSE_IN_USE' });
  await db.sql`INSERT INTO "Stock" ("warehouseId", "productId", damaged)
    VALUES (${id}, 1, 1) RETURNING to_jsonb(id) AS data`;
  await call('delete', url).expect(409, { error: 'WAREHOUSE_IN_USE' });
  await db.sql`UPDATE "Stock" SET damaged=0 WHERE "warehouseId"=${id} RETURNING to_jsonb(id) AS data`;
  await call('delete', url).expect(204);
  await call('get', url).expect(404);
  expect((await call('get', warehouses + '?archived=true')).body[0].id).toBe(id);
  expect((await call('get', '/branches/2/inventory')).body).toHaveLength(1);
  await call('patch', url).send({ name: 'Not restored' }).expect(409);
  await call('patch', url).send({ archived: false }).expect(200);
  await call('get', url).expect(200);
  expect(await db.sql`SELECT to_jsonb(action) AS data FROM "AuditEvent" WHERE entity='Warehouse'
    AND "branchId"=2 AND "actorId"=1 AND "entityId"=${id} ORDER BY id`)
    .toEqual(['CREATE', 'UPDATE', 'ARCHIVE', 'RESTORE']);
}, 45000);

it('keeps active product links intact and audits shared categories without a branch', async () => {
  await call('delete', '/categories/1').expect(409, { error: 'CATEGORY_IN_USE' });
  await call('post', '/categories').send({ name: 'Accessories' }).expect(409);
  await call('post', '/categories').send({ name: ' ', phone: '123' }).expect(400);
  await call('get', '/categories?archived=maybe').expect(400);
  const created = await call('post', '/categories').send({ name: 'Chargers' }).expect(201);
  const id = created.body.id;
  const url = '/categories/' + id;
  await call('patch', url).send({ name: 'Accessories' }).expect(409);
  await call('patch', url).send({ name: 'Power' }).expect(200);
  expect((await call('get', url).expect(200)).body.name).toBe('Power');
  await call('delete', url).expect(204);
  await call('get', url).expect(404);
  await call('patch', url).send({ archived: false }).expect(200);
  expect(await db.sql`SELECT to_jsonb(action) AS data FROM "AuditEvent" WHERE entity='Category'
    AND "branchId" IS NULL AND "actorId"=1 AND "entityId"=${id} ORDER BY id`)
    .toEqual(['CREATE', 'UPDATE', 'ARCHIVE', 'RESTORE']);
}, 30000);

it('updates supplier contact details without exposing costs or losing product links', async () => {
  await call('delete', '/suppliers/1').expect(409, { error: 'SUPPLIER_IN_USE' });
  await call('post', '/suppliers').send({ name: 'Demo', phone: 'xyz' }).expect(400);
  await call('get', '/suppliers/0').expect(400);
  const created = await call('post', '/suppliers').send({ name: 'Parts', phone: '+963 11 1234567' }).expect(201);
  const id = created.body.id;
  const url = '/suppliers/' + id;
  await call('patch', url).send({}).expect(400);
  await call('patch', url).send({ name: 'Parts 2' }).expect(200);
  expect((await call('get', url)).body).toEqual({ id, name: 'Parts 2', phone: '+963 11 1234567', archivedAt: null });
  expect((await call('patch', url).send({ phone: null }).expect(200)).body.phone).toBeNull();
  await call('delete', url).expect(204);
  expect((await call('get', '/suppliers?q=Parts')).body).toEqual([]);
  await call('patch', url).send({ archived: false }).expect(200);
  expect((await call('get', '/suppliers?q=Parts')).body).toHaveLength(1);
  expect(await db.sql`SELECT to_jsonb(count(*)) AS data FROM "AuditEvent" WHERE entity='Supplier'
    AND "branchId" IS NULL AND "entityId"=${id}`).toEqual([5]);
}, 30000);
