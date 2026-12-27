// No network listener or development credentials. Each command uses the same
// disposable PostgreSQL cluster. The single-user backend serializes commands.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from '../src/repository.ts';

function postgresBin() {
  if (process.env.PG_BIN || process.platform !== 'win32') return process.env.PG_BIN;
  const root = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL');
  if (!existsSync(root)) return;
  const versions = readdirSync(root).filter(v => /^\d+$/.test(v)).sort((a,b) => Number(b) - Number(a));
  const version = versions.find(v => existsSync(join(root, v, 'bin', 'initdb.exe')));
  return version && join(root, version, 'bin');
}

export function disposableDatabase() {
  const bin = postgresBin();
  const dir = mkdtempSync(join(tmpdir(), 'bf-api-'));
  const migrations = fileURLToPath(new URL('../../prisma/migrations/', import.meta.url));

  function run(name: string, args: string[], input?: string) {
    const command = bin ? join(bin, name) : name;
    const result = spawnSync(command, args, { input, encoding: 'utf8', timeout: 240_000 });
    if (result.error) throw result.error;
    if (result.status !== 0 || /\b(ERROR|FATAL|PANIC):/.test(result.stderr)) {
      throw new Error(result.stderr || result.stdout);
    }
    return result.stdout;
  }

  function execute(statement: string) {
    return run('postgres', ['--single', '-j', '-D', dir, 'postgres'], statement + '\n\n');
  }

  const sql: Sql = async (parts, ...values) => {
    const query = parts.reduce((text, part, i) => text + '$' + i + part);
    // Encode every string byte in a PostgreSQL escape literal. This also keeps
    // newlines in values from being interpreted as single-user command boundaries.
    const params = values.map(v => {
      if (typeof v === 'number') {
        if (!Number.isSafeInteger(v)) throw new Error('Expected an integer');
        return String(v);
      }
      const bytes = Buffer.from(v).toString('hex').replace(/../g, '\\x$&');
      return "E'" + bytes + "'";
    });
    const output = execute(values.length
      ? 'PREPARE test_query AS ' + query + ';\n\nEXECUTE test_query(' + params.join(', ') + ');'
      : query + ';');
    return Array.from(output.matchAll(/\bdata = "(.*)"\s+\(typeid/g), m => JSON.parse(m[1]!));
  };

  function migrate() {
    run('initdb', ['-D', dir, '--locale=C', '--encoding=UTF8', '--auth=reject', '--no-sync']);
    const dirs = readdirSync(migrations, { withFileTypes: true }).filter(e => e.isDirectory());
    for (const entry of dirs.sort((a,b) => a.name.localeCompare(b.name))) {
      execute(readFileSync(join(migrations, entry.name, 'migration.sql'), 'utf8'));
    }
  }
  return { migrate, sql, execute, close: () => rmSync(dir, { recursive: true, force: true }) };
}
