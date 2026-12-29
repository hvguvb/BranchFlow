import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createApp } from '../src/app.ts';
import { bootstrap } from '../src/bootstrap.ts';
import { disposableDatabase } from './postgres.ts';

const db = disposableDatabase();
process.once('exit', db.close);
const password = randomBytes(18).toString('base64url');
const port = Number(process.env.DEMO_PORT ?? 4001);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid DEMO_PORT');

console.log('Starting a disposable BranchFlow database...');
db.migrate();
await bootstrap(db.sql, {
  email: 'ops@example.com', name: 'Operations', code: 'DAM', branchName: 'Damascus', password,
});
db.execute(readFileSync(new URL('./sample.sql', import.meta.url), 'utf8'));
db.execute(readFileSync(new URL('./returns.sql', import.meta.url), 'utf8'));
db.execute(readFileSync(new URL('./transfers.sql', import.meta.url), 'utf8'));
if (process.env.DEMO_DATA !== 'minimal') {
  db.execute(readFileSync(new URL('./showcase.sql', import.meta.url), 'utf8'));
}

// Only this disposable, loopback-only process offers role selection. Route
// each choice through the normal login checks without bundling a password.
const app = express();
const accounts = ['ops', 'sales', 'warehouse', 'manager', 'accountant', 'damascus'];
app.post('/api/auth/demo', express.json({ limit: '1kb' }), (req, res, next) => {
  if (req.get('X-BranchFlow') !== '1' || !accounts.includes(req.body?.account)) {
    res.sendStatus(403);
    return;
  }
  req.url = '/api/auth/login';
  req.body = { email: req.body.account + '@example.com', password };
  next();
});
app.use(createApp(db.sql, {
  secret: randomBytes(32).toString('hex'), secureCookies: false, cookieName: 'bf_demo_refresh',
}));
const server = app.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Unable to start demo');
  console.log('Local demo at http://127.0.0.1:' + address.port);
  console.log('Operations manager: ops@example.com');
  console.log('Aleppo manager: manager@example.com');
  console.log('Aleppo warehouse manager: warehouse@example.com');
  console.log('Aleppo sales: sales@example.com');
  console.log('Aleppo accountant: accountant@example.com');
  console.log('Damascus warehouse manager: damascus@example.com');
  console.log('Temporary demo password:', password);
  console.log('Stop with Ctrl+C. All demo data will be discarded.');
});

function stop() {
  server.close();
  server.closeIdleConnections();
  process.stdin.pause();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
if (!process.stdin.isTTY) {
  process.stdin.on('data', line => {
    if (String(line).trim() === 'stop') stop();
  });
}
