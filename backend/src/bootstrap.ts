import { credentials, hashPassword } from './identity.ts';
import { branchCode, displayName, newPassword } from './validation.ts';
import type { Sql } from './repository.ts';

const initialAccount = credentials.extend({
  password: newPassword,
  name: displayName,
  branchName: displayName,
  code: branchCode,
});

// The caller runs this command inside a transaction holding an Employee table lock.
export async function bootstrap(sql: Sql, input: unknown) {
  const account = initialAccount.parse(input);
  const hash = await hashPassword(account.password);
  const [id] = await sql<number>`
    WITH home AS (
      INSERT INTO "Branch" (code, name)
      SELECT ${account.code}, ${account.branchName} WHERE NOT EXISTS (SELECT 1 FROM "Employee")
      RETURNING id
    ), manager AS (
      INSERT INTO "Employee" ("branchId", email, name, "passwordHash")
      SELECT id, ${account.email}, ${account.name}, ${hash} FROM home RETURNING id, "branchId"
    ), assigned AS (
      INSERT INTO "EmployeeRole" ("employeeId", role)
      SELECT id, 'OPERATIONS_MANAGER' FROM manager
    )
    INSERT INTO "AuditEvent" ("branchId", "actorId", action, entity, "entityId", details)
    SELECT "branchId", id, 'BOOTSTRAP', 'Employee', id, jsonb_build_object('role','OPERATIONS_MANAGER')
    FROM manager RETURNING to_jsonb("actorId") AS data`;
  if (!id) throw new Error('Already initialized');
  return id;
}
