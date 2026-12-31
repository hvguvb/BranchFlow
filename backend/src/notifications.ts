import type { Employee } from './permissions.ts';
import type { Sql } from './repository.ts';

// One snapshot of current work. Scope each source before grouping so the
// response never includes another branch's figures, names or references.
export function notifications(sql: Sql, actor: Employee) {
  const has = (role: Employee['roles'][number]) => Number(actor.roles.includes(role));
  return sql`
    WITH scope AS (
      SELECT id, name,
        ${has('OPERATIONS_MANAGER')}::int=1 AS ops,
        id=${actor.branchId} AND ${has('BRANCH_MANAGER')}::int=1 AS manager,
        id=${actor.branchId} AND ${has('WAREHOUSE_MANAGER')}::int=1 AS warehouse,
        id=${actor.branchId} AND ${has('ACCOUNTANT')}::int=1 AS accountant
      FROM "Branch" WHERE "archivedAt" IS NULL AND (id=${actor.branchId} OR ${has('OPERATIONS_MANAGER')}::int=1)
    ), tasks AS (
      SELECT b.id, CASE q.status WHEN 'REQUESTED' THEN 'inspect' WHEN 'INSPECTED' THEN 'review' ELSE 'refund' END AS kind
      FROM scope b JOIN "ReturnRequest" q ON q."branchId"=b.id
      WHERE (b.warehouse AND q.status='REQUESTED') OR (b.manager AND q.status='INSPECTED')
         OR (b.accountant AND q.status='APPROVED')
      UNION ALL
      SELECT b.id,'adjust' FROM scope b JOIN "Warehouse" w ON w."branchId"=b.id
      JOIN "Adjustment" a ON a."warehouseId"=w.id
      WHERE a.decision='PENDING' AND a."requestedById"<>${actor.id}
        AND ((b.ops AND a."requestedAs"='BRANCH_MANAGER') OR (b.manager AND a."requestedAs"='WAREHOUSE_MANAGER'))
      UNION ALL
      SELECT b.id,'incoming' FROM scope b JOIN "Transfer" t ON t."toBranchId"=b.id
      WHERE b.warehouse AND t.status='IN_TRANSIT'
      UNION ALL
      SELECT b.id,'delivery' FROM scope b JOIN "PurchaseOrder" p ON p."branchId"=b.id
      WHERE b.warehouse AND p.status='ORDERED'
      UNION ALL
      SELECT b.id,'voucher' FROM scope b JOIN "SupplierPayment" v ON v."branchId"=b.id
      WHERE b.accountant AND v.status='AUTHORIZED' AND v."authorizedById"<>${actor.id}
      UNION ALL
      SELECT b.id,'supplier' FROM scope b JOIN "PurchaseBalance" p ON p."branchId"=b.id
      WHERE b.ops AND p."dueSyp">0 AND NOT EXISTS (
        SELECT FROM "SupplierPayment" v WHERE v."orderId"=p.id AND v.status='AUTHORIZED')
      UNION ALL
      SELECT b.id,'customer' FROM scope b JOIN "Customer" c ON c."branchId"=b.id
      WHERE (b.accountant OR b.ops) AND (
        EXISTS (SELECT FROM "Receivable" d WHERE d."customerId"=c.id AND d."dueSyp">0)
        OR EXISTS (SELECT FROM "OpeningBalance" o WHERE o."customerId"=c.id AND o."dueSyp">0))
      UNION ALL
      SELECT b.id,'low' FROM scope b JOIN "Warehouse" w ON w."branchId"=b.id
      JOIN "Stock" s ON s."warehouseId"=w.id JOIN "Product" p ON p.id=s."productId"
      WHERE (b.ops OR b.manager OR b.warehouse) AND w."archivedAt" IS NULL AND p.active AND s.available<=s."lowThreshold"
    )
    SELECT jsonb_build_object('branchId',b.id,'branch',b.name,'kind',t.kind,'count',count(*)) AS data
    FROM tasks t JOIN scope b ON b.id=t.id
    GROUP BY b.id,b.name,t.kind ORDER BY b.name,b.id,t.kind`;
}
