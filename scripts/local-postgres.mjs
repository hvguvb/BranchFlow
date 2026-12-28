import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const action = process.argv[2];
const data = process.env.BRANCHFLOW_PGDATA;
// A Docker or externally managed database has its own lifecycle.
if (action === 'auto' && !data) process.exit(0);
if (!['auto', 'start', 'stop'].includes(action) || !data || !isAbsolute(data)
    || !existsSync(join(data, 'PG_VERSION'))) {
  console.error('Set BRANCHFLOW_PGDATA to the existing, dedicated local cluster directory.');
  process.exit(1);
}

const ctl = process.env.PG_BIN ? join(process.env.PG_BIN, 'pg_ctl') : 'pg_ctl';
function control(args, quiet = false) {
  const result = spawnSync(ctl, ['-D', data, ...args], {
    windowsHide: true, stdio: quiet ? 'ignore' : 'inherit',
  });
  if (result.error) throw result.error;
  return result.status;
}

const status = control(['status'], true);
if (status !== 0 && status !== 3) {
  console.error('Could not check local PostgreSQL status. Check PG_BIN and BRANCHFLOW_PGDATA.');
  process.exit(1);
}
if (action === 'stop') {
  if (status === 0 && control(['-w', '-m', 'fast', 'stop']) !== 0) process.exit(1);
  console.log('Local PostgreSQL stopped. Data is retained.');
} else if (status === 3) {
  // Detached PostgreSQL must not hold the terminal's output pipes open on Windows.
  // Windows recovery scans the data directory and cannot reopen a log held
  // by pg_ctl. Keep the active log beside the cluster in the private parent.
  const log = join(dirname(resolve(data)), 'branchflow.log');
  if (control(['-w', '-l', log, 'start'], true) !== 0) {
    console.error('Could not start PostgreSQL. Check', log);
    process.exit(1);
  }
  console.log('Local PostgreSQL started.');
}
