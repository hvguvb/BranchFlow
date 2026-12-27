import type { Employee } from './permissions.ts';

// Keep parameters separate. Production binds this tag to Prisma's $queryRaw.
export type Sql = <T>(strings: TemplateStringsArray, ...values: (number | string)[]) => Promise<T[]>;

type Login = { id: number; passwordHash: string };
export type Session = { id: number; employeeId: number; expiresAt: string };
type Branch = { id: number; code: string; name: string };

export function repository(sql: Sql) {
  return {
    async loginRecord(email: string) {
      const [row] = await sql<Login>`
        SELECT jsonb_build_object('id', id, 'passwordHash', "passwordHash") AS data
        FROM "Employee" WHERE active AND email = ${email}`;
      return row;
    },

    async startSession(user: Login, tokenHash: string) {
      // Serialize login with account changes so a reset cannot miss a new session.
      const [row] = await sql<Session>`
        INSERT INTO "Session" ("employeeId", "tokenHash", "expiresAt")
        SELECT id, ${tokenHash}, now() + interval '7 days' FROM "Employee"
        WHERE active AND id = ${user.id} AND "passwordHash" = ${user.passwordHash} FOR SHARE
        RETURNING jsonb_build_object('id', id, 'employeeId', "employeeId", 'expiresAt', "expiresAt") AS data`;
      return row;
    },

    async rotate(oldHash: string, nextHash: string) {
      // A concurrent retry no longer matches after the first update commits.
      const [row] = await sql<Session>`
        UPDATE "Session" s SET "tokenHash" = ${nextHash}
        FROM "Employee" e WHERE s."employeeId" = e.id AND e.active
          AND s."tokenHash" = ${oldHash} AND s."revokedAt" IS NULL AND s."expiresAt" > now()
        RETURNING jsonb_build_object('id', s.id, 'employeeId', e.id, 'expiresAt', s."expiresAt") AS data`;
      return row;
    },

    async logout(hash: string) {
      await sql`UPDATE "Session" SET "revokedAt" = now()
        WHERE "tokenHash" = ${hash} AND "revokedAt" IS NULL RETURNING to_jsonb(id) AS data`;
    },

    async employee(id: number, sessionId: number) {
      const [row] = await sql<Employee>`
        SELECT jsonb_build_object('id', e.id, 'name', e.name, 'email', e.email,
          'branchId', e."branchId", 'roles', ARRAY(
            SELECT role FROM "EmployeeRole" WHERE "employeeId" = e.id ORDER BY role
          )) AS data
        FROM "Employee" e JOIN "Session" s ON s."employeeId" = e.id
        WHERE e.id = ${id} AND e.active AND s.id = ${sessionId}
          AND s."revokedAt" IS NULL AND s."expiresAt" > now()`;
      return row;
    },

    branches(assignedId?: number, archived = false) {
      return assignedId === undefined
        ? sql<Branch>`SELECT to_jsonb(b) AS data FROM (SELECT id, code, name FROM "Branch"
            WHERE ("archivedAt" IS NOT NULL) = (${Number(archived)} = 1) ORDER BY id) b`
        : sql<Branch>`SELECT to_jsonb(b) AS data FROM (SELECT id, code, name FROM "Branch"
            WHERE id = ${assignedId} AND "archivedAt" IS NULL) b`;
    },

    staff(branch: number, employeeId?: number) {
      return sql`SELECT jsonb_build_object('id', e.id, 'name', e.name, 'email', e.email,
        'active', e.active, 'roles', ARRAY(
          SELECT role FROM "EmployeeRole" WHERE "employeeId" = e.id ORDER BY role
        )) AS data
        FROM "Employee" e WHERE e."branchId" = ${branch}
          AND (${employeeId ?? 0} = 0 OR e.id = ${employeeId ?? 0}) ORDER BY e.id`;
    },

    inventory(branch: number, financials: boolean, alerts: boolean,
      { warehouseId = 0, productId = 0, q = '' }: { warehouseId?: number; productId?: number; q?: string }) {
      return sql`SELECT jsonb_build_object('warehouseId', w.id, 'warehouse', w.name,
        'productId', p.id, 'sku', p.sku, 'name', p.name, 'priceSyp', p."priceSyp"::text,
        'available', s.available, 'damaged', s.damaged, 'lowThreshold', s."lowThreshold",
        'lowStock', s.available <= s."lowThreshold")
        || CASE WHEN ${Number(financials)} = 1 THEN jsonb_build_object('costSyp', p."costSyp"::text)
                ELSE '{}'::jsonb END AS data
        FROM "Stock" s JOIN "Warehouse" w ON w.id = s."warehouseId"
        JOIN "Product" p ON p.id = s."productId"
        WHERE w."branchId" = ${branch} AND w."archivedAt" IS NULL AND p.active
          AND (${warehouseId}=0 OR w.id=${warehouseId}) AND (${productId}=0 OR p.id=${productId})
          AND (${Number(alerts)}=0 OR s.available <= s."lowThreshold")
          AND (strpos(lower(p.name),lower(${q}::text))>0 OR strpos(lower(p.sku),lower(${q}::text))>0)
        ORDER BY w.id, p.id`;
    },

    async summary(branch: number, from: string, to: string, financials: boolean) {
      const [row] = await sql`
        SELECT jsonb_build_object('netSalesSyp', coalesce(sum("grossSyp" - "discountSyp" - "refundSyp"), 0)::text)
          || CASE WHEN ${Number(financials)} = 1 THEN jsonb_build_object(
              'profitSyp', coalesce(sum("grossSyp" - "discountSyp" - "refundSyp" - "netCostSyp"), 0)::text)
              ELSE '{}'::jsonb END AS data
        FROM "ProfitEvent" WHERE "branchId" = ${branch}
          AND "occurredAt" >= ${from}::timestamptz AND "occurredAt" < ${to}::timestamptz`;
      return row;
    },
  };
}
