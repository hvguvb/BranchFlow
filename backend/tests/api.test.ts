import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { digest } from '../src/identity.ts';
import { disposableDatabase } from '../local/postgres.ts';

const db = disposableDatabase();
const app = createApp(db.sql, { secret: randomBytes(32).toString('hex'), secureCookies: false });
const password = randomBytes(24).toString('hex');
const admin = { email: 'ops@example.com', name: 'Operations', code: 'DAM', branchName: 'Damascus', password };
const post = (action: string) => request(app).post('/api/auth/' + action).set('X-BranchFlow', '1');
const get = (path: string, token: string) => request(app).get('/api/' + path).auth(token, { type: 'bearer' });
const dates = '?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z';
const login = (email: string) => post('login').send({ email, password }).expect(200);
const cookie = (res: request.Response) => String(res.headers['set-cookie']).split(';')[0]!;

beforeAll(async () => {
  db.migrate();
  expect(await bootstrap(db.sql, admin)).toBe(1);
  db.execute(readFileSync(new URL('../local/sample.sql', import.meta.url), 'utf8'));
}, 300_000);
afterAll(() => db.close());

it('rejects a second bootstrap and keeps the original account', async () => {
  await expect(bootstrap(db.sql, admin)).rejects.toThrow('Already initialized');
  expect(await db.sql`SELECT to_jsonb(count(*)) AS data FROM "Employee"`).toEqual([3]);
}, 15000);

it('identifies the API at the printed demo URL and keeps unknown routes as 404s', async () => {
  const root = await request(app).get('/').expect(200);
  expect(root.body).toMatchObject({ service: 'BranchFlow API', status: 'ok', health: '/health' });
  await request(app).get('/health').expect(200, { status: 'ok' });
  await request(app).get('/unknown').expect(404, { error: 'NOT_FOUND' });
});

it('rejects missing headers, bad input, bad credentials and invalid tokens', async () => {
  await request(app).post('/api/auth/login').send({}).expect(403);
  await post('login').send({ email: admin.email, password, roles: ['OPERATIONS_MANAGER'] }).expect(400);
  await post('login').send({ email: admin.email, password: 'invalid' }).expect(401);
  await post('login').send({ email: 'unknown@example.com', password }).expect(401);
  await request(app).get('/api/auth/me').expect(401);
  await get('auth/me', 'invalid').expect(401);
}, 20000);

it('stores a digest, rotates the cookie once and revokes the session on logout', async () => {
  const first = await login(admin.email);
  expect(String(first.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
  const original = cookie(first);
  const hashes = await db.sql<string>`SELECT to_jsonb("tokenHash") AS data FROM "Session"`;
  expect(hashes).toContain(digest(original.split('=')[1]!));
  expect(first.body.refreshToken).toBeUndefined();
  await request(app).post('/api/auth/refresh').set('Cookie', original).expect(403);
  const rotated = await post('refresh').set('Cookie', original).expect(200);
  expect(cookie(rotated)).not.toEqual(original);
  await post('refresh').set('Cookie', original).expect(401);
  await get('auth/me', rotated.body.accessToken).expect(200);
  await post('logout').set('Cookie', cookie(rotated)).expect(204);
  await post('refresh').set('Cookie', cookie(rotated)).expect(401);
  await get('auth/me', first.body.accessToken).expect(401);
  await get('auth/me', rotated.body.accessToken).expect(401);
}, 20000);

it('restricts branch managers and applies role and account changes immediately', async () => {
  const session = await login('manager@example.com');
  const token = session.body.accessToken;
  const me = await get('auth/me', token).expect(200);
  expect(me.body).toEqual({ id: 2, name: 'Manager', email: 'manager@example.com', branchId: 2, roles: ['BRANCH_MANAGER'] });
  expect((await get('branches', token).expect(200)).body).toEqual([{ id: 2, code: 'ALP', name: 'Aleppo' }]);
  for (const route of ['staff','inventory','sales-summary']) await get('branches/1/' + route, token).expect(403);
  const staff = await get('branches/2/staff', token).expect(200);
  expect(staff.body.map((member: {id: number}) => member.id)).toEqual([2, 3]);
  for (const member of staff.body) expect(member).not.toHaveProperty('passwordHash');
  const stock = await get('branches/2/inventory?financials=true', token).expect(200);
  expect(stock.body).toHaveLength(1);
  expect(stock.body[0].available).toBe(2);
  expect(stock.body[0]).not.toHaveProperty('costSyp');
  await get('branches/2/sales-summary', token).expect(400);
  const report = await get('branches/2/sales-summary' + dates, token).expect(200);
  expect(report.body).toEqual({ netSalesSyp: '1000.00' });
  try {
    db.execute(`UPDATE "EmployeeRole" SET role='ACCOUNTANT' WHERE "employeeId"=2;`);
    await get('branches/2/inventory', token).expect(403);
    db.execute('UPDATE "Employee" SET active=false WHERE id=2;');
    await get('auth/me', token).expect(401);
    await post('refresh').set('Cookie', cookie(session)).expect(401);
  } finally {
    db.execute(`UPDATE "EmployeeRole" SET role='BRANCH_MANAGER' WHERE "employeeId"=2;
      UPDATE "Employee" SET active=true WHERE id=2;`);
  }
}, 30000);

it('allows operations to see other branches, costs and profit until session expiry', async () => {
  const session = await login(admin.email);
  const token = session.body.accessToken;
  expect((await get('branches', token).expect(200)).body).toHaveLength(2);
  await get('branches/99/staff', token).expect(404);
  await get('branches/0/staff', token).expect(400);
  expect((await get('branches/2/inventory', token).expect(200)).body[0].costSyp).toBe('200.00');
  const report = await get('branches/2/sales-summary' + dates, token).expect(200);
  expect(report.body).toEqual({ netSalesSyp: '1000.00', profitSyp: '600.00' });
  db.execute('UPDATE "Session" SET "expiresAt" = now() WHERE "employeeId"=1;');
  await get('auth/me', token).expect(401);
  await post('refresh').set('Cookie', cookie(session)).expect(401);
}, 20000);
