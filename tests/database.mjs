// Exercise all migrations against a disposable cluster without using DATABASE_URL.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function run(name, args, input) {
  const cmd = process.env.PG_BIN ? join(process.env.PG_BIN, name) : name;
  const result = spawnSync(cmd, args, { input, encoding: 'utf8' });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  if (result.status !== 0 || /\b(ERROR|FATAL|PANIC):/.test(output)) {
    throw new Error(output);
  }
  return output;
}

const dir = mkdtempSync(join(tmpdir(), 'branchflow-test-'));
try {
  run('initdb', ['-D', dir, '--locale=C', '--encoding=UTF8', '--auth=reject', '--no-sync']);
  const sql = (input) => run('postgres', ['--single', '-j', '-D', dir, 'postgres'], input + '\n\n');
  const migrations = readdirSync('prisma/migrations', { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  for (const migration of migrations) {
    sql(readFileSync(join('prisma/migrations', migration, 'migration.sql'), 'utf8'));
    console.log('Applied', migration);
  }
  const output = sql(readFileSync('tests/constraints.sql', 'utf8'));
  if (!output.includes('BRANCHFLOW_TESTS_PASSED')) throw new Error(output);
  console.log('Database checks passed.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
