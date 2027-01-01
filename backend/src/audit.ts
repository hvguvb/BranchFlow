import express from 'express';
import { z } from 'zod';
import { canReadBranch, isOperations, type Employee } from './permissions.ts';
import type { Sql } from './repository.ts';
import { pathId } from './validation.ts';

const day = z.iso.date().refine(value => !value.startsWith('0000'));
const filters = z.strictObject({
  branchId: z.union([pathId, z.literal('company')]).optional(),
  entity: z.enum(['Branch','Employee','Category','Supplier','Product','Warehouse','Stock',
    'Adjustment','Register','Sale','ReturnRequest','Transfer','PurchaseOrder','SupplierPayment','Customer','OpeningDebt','Collection','CompanySettings']).optional(),
  action: z.enum(['BOOTSTRAP','CREATE','UPDATE','ARCHIVE','RESTORE','DEACTIVATE','REACTIVATE',
    'TRANSFER_IN','TRANSFER_OUT','THRESHOLD','OPENING','REQUEST','APPROVED','REJECTED',
    'COUNT','CLOSE','EXPENSE','REQUESTED','INSPECTED','REFUNDED','DISPATCH','RECEIPT','RECEIVED','CANCELLED','AUTHORIZED','PAID']).optional(),
  from: day.optional(), to: day.optional(),
  q: z.string().trim().max(120).regex(/^[^\p{Cc}]*$/u).default(''),
  beforeId: pathId.optional(), beforeTime: z.iso.datetime({ offset: true }).optional(),
}).refine(f => (!f.from || !f.to || f.from <= f.to) && !!f.beforeId === !!f.beforeTime);

type Fields = Record<string, unknown>;
type Event = {
  id: number; branchId: number | null; branch: string | null;
  actorId: number | null; actor: string | null; occurredAt: string;
  entity: string; entityId: number; action: string; details: Fields;
};

// Never return an audit JSON snapshot directly. In particular, future nested
// fields must not become searchable or visible just because a writer adds them.
function pick(value: unknown, keys: string[]) {
  const result: Fields = {};
  if (!value || typeof value !== 'object') return result;
  for (const key of keys) {
    const field = (value as Fields)[key];
    if (typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') result[key] = field;
    if (key === 'roles' && Array.isArray(field)) result[key] = field.filter(role => typeof role === 'string');
  }
  return result;
}

function present({ details, ...event }: Event, ops: boolean) {
  const fields: Record<string, string[]> = {
    Register: ['reference','amountSyp','category','day','name','openingSyp','expectedSyp','countedSyp','differenceSyp','note'],
    OpeningDebt: ['customerId','openingDebtSyp'],
    Collection: ['customerId','reference','invoiceNo','registerId','collectionSyp'],
    Sale: ['customerId','depositSyp','invoiceNo','warehouseId','registerId','grossSyp','discountSyp','totalSyp'],
    Adjustment: ['warehouseId','productId','recorded','counted','reason','requestedById','requestedAt',
      'reviewedById','reviewedAt','before','after'],
    SupplierPayment: ['reference','registerId', ...(ops ? ['paymentSyp'] : [])],
    PurchaseOrder: ['reference','warehouseId','supplier'],
    Transfer: ['reference','fromBranchId','toBranchId','sourceId','destinationId'],
    ReturnRequest: ['reference','invoiceNo', ...(ops ? ['sellingBranchId','receivingBranchId','warehouseId'] : [])],
  };
  const snapshots: Record<string, string[]> = {
    CompanySettings: ['name','phone','address','footer','accent','showSeller'],
    Customer: ['name','active'], Employee: ['name','roles','active'], Branch: ['name','code'], Warehouse: ['name'],
    Product: ['name','sku','priceSyp','categoryId','active'], Supplier: ['name'], Category: ['name'],
    Stock: ['productId','warehouseId','available','damaged','lowThreshold'],
  };
  const keys = snapshots[event.entity] ?? [];
  const before = event.action === 'TRANSFER_IN' && !ops ? {} : pick(details.before, keys);
  const after = pick(details.after, keys);
  const facts = pick(details, fields[event.entity] ?? []);
  if (event.entity === 'Employee' && details.passwordReset === true && ops) facts.accessReset = true;
  const lines = ['Transfer','Sale','ReturnRequest','PurchaseOrder'].includes(event.entity) && Array.isArray(details.lines)
    ? details.lines.map(line => pick(line, ['name','sku','saleLineId','quantity','received','condition','refundSyp','totalSyp']))
    : [];
  return { ...event, facts, before, after, lines };
}

export function auditRoutes(sql: Sql) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const actor: Employee = res.locals.actor;
    const ops = isOperations(actor);
    if (!canReadBranch(actor, actor.branchId)) return res.status(403).json({ error: 'FORBIDDEN' });
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    const { branchId, entity = '', action = '', q, from, to, beforeId, beforeTime } = parsed.data;
    if (!ops && branchId !== undefined && branchId !== actor.branchId) {
      return res.status(403).json({ error: 'FORBIDDEN' });
    }
    const scope = branchId ?? (ops ? 0 : actor.branchId);
    const pageSize = 25;
    // Filter on visible names and references only, before limiting the page.
    // Two entries can share a timestamp, e.g. the two sides of a transfer.
    const rows = await sql<Event>`
      WITH visible AS (
        SELECT a.*, b.name AS branch, e.name AS actor, e.id AS visible_actor,
          CASE WHEN a.entity IN ('ReturnRequest','Transfer','Register','PurchaseOrder','SupplierPayment','Collection') THEN a.details->>'reference' END AS ref,
          CASE WHEN a.entity IN ('Sale','ReturnRequest','Collection') THEN a.details->>'invoiceNo' END AS invoice,
          CASE WHEN a.entity IN ('Employee','Branch','Product','Warehouse','Supplier','Category','Register','Customer','CompanySettings')
            THEN coalesce(a.details->'after'->>'name',a.details->'before'->>'name',a.details->>'name') END AS subject
        FROM "AuditEvent" a LEFT JOIN "Branch" b ON b.id=a."branchId"
        LEFT JOIN "Employee" e ON e.id=a."actorId" AND (${Number(ops)}=1 OR e."branchId"=a."branchId")
        WHERE (${Number(scope === 0)}=1 OR a."branchId"=${typeof scope === 'number' ? scope : 0}
          OR (${Number(scope === 'company')}=1 AND a."branchId" IS NULL))
          AND (${entity}::text='' OR a.entity=${entity}) AND (${action}::text='' OR a.action=${action})
          AND a."occurredAt" >= (${from ?? '0001-01-01'}::date::timestamp AT TIME ZONE 'Asia/Damascus')
          AND a."occurredAt" < ((${to ?? '9999-12-31'}::date + 1)::timestamp AT TIME ZONE 'Asia/Damascus')
          AND (${beforeId ?? 0}=0 OR (a."occurredAt",a.id)<(${beforeTime ?? 'infinity'}::timestamptz,${beforeId ?? 0}::int))
      )
      SELECT jsonb_build_object('id',id,'branchId',"branchId",'branch',branch,'actorId',visible_actor,'actor',actor,
        'entity',entity,'entityId',"entityId",'action',action,'occurredAt',"occurredAt",'details',details) AS data
      FROM visible
      WHERE strpos(lower(concat_ws(' ',actor,subject,ref,invoice,'#'||"entityId")),lower(${q}::text))>0
      ORDER BY "occurredAt" DESC,id DESC LIMIT ${pageSize + 1}`;
    res.json({ entries: rows.slice(0,pageSize).map(row => present(row, ops)), hasMore: rows.length > pageSize });
  });
  return router;
}
