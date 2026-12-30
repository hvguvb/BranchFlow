// Exercise the same migrations and PostgreSQL discovery as the API tests.
// Node 22.19 loads the TypeScript helper without npm packages.
import { readFileSync } from 'node:fs';
import { disposableDatabase } from '../backend/local/postgres.ts';

const db = disposableDatabase();
try {
  db.migrate();
  const output = db.execute(readFileSync(new URL('./constraints.sql', import.meta.url), 'utf8'));
  if (!output.includes('BRANCHFLOW_TESTS_PASSED')) throw new Error(output);
  console.log('Database checks passed.');
} finally {
  db.close();
}
