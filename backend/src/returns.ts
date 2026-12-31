import express, { type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { Employee, Role } from './permissions.ts';
import { repository, type Sql } from './repository.ts';
import { id, pathId, reference } from './validation.ts';

const distinct = (lines: { saleLineId: number }[]) =>
  new Set(lines.map(line => line.saleLineId)).size === lines.length;
const lookup = z.strictObject({ invoiceNo: reference });
const requestBody = lookup.extend({
  reference, warehouseId: id,
  lines: z.array(z.strictObject({ saleLineId: id, quantity: id })).min(1).max(100).refine(distinct),
});
const inspection = z.strictObject({
  lines: z.array(z.strictObject({
    saleLineId: id, received: z.int().min(0).max(2147483647),
    condition: z.enum(['SELLABLE', 'DAMAGED']),
  })).min(1).max(100).refine(distinct),
});
const review = z.strictObject({ decision: z.enum(['APPROVED', 'REJECTED']) });
const payment = z.strictObject({ registerId: id, paymentRef: reference,
  expectedCashSyp: z.string().regex(/^\d{1,30}(\.\d{1,2})?$/).optional() });
const queue = z.strictObject({
  status: z.enum(['REQUESTED', 'INSPECTED', 'APPROVED']), afterId: pathId.optional(),
});
const handlers = {
  REQUESTED: 'WAREHOUSE_MANAGER', INSPECTED: 'BRANCH_MANAGER', APPROVED: 'ACCOUNTANT',
} as const;
const statusCodes = {
  FORBIDDEN: 403, INVALID_REQUEST: 400, INVALID_INSPECTION: 400, NOTHING_RECEIVED: 409,
  RETURN_NOT_FOUND: 404, INVOICE_NOT_FOUND: 404, INVOICE_LINE_NOT_FOUND: 404,
  WAREHOUSE_NOT_FOUND: 404, REGISTER_NOT_FOUND: 404, REGISTER_CLOSED: 409, RETURN_CONFLICT: 409,
  REFUND_CHANGED: 409, RETURN_STATE_CONFLICT: 409, RETURN_QUANTITY_EXCEEDED: 409, PAYMENT_CONFLICT: 409,
  PRODUCT_ARCHIVED: 409, STOCK_OUT_OF_RANGE: 409, REFUND_OUT_OF_RANGE: 409,
};
type Result = { id: number; replay?: boolean } | { error: keyof typeof statusCodes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });
function send(res: Response, result: Result | undefined, status = 200) {
  if (!result) throw new Error('Missing return result');
  if ('error' in result) return res.status(statusCodes[result.error]).json(result);
  return res.status(result.replay ? 200 : status).json(result);
}

export function returnRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  const requireRole = (role: Role): RequestHandler => (_req, res, next) => {
    const actor: Employee = res.locals.actor;
    if (!actor.roles.includes(role)) return forbidden(res);
    next();
  };
  router.use(async (req, res, next) => {
    const home = pathId.safeParse(req.params.branchId);
    if (!home.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    if (actor.branchId !== home.data || !actor.roles.some(role =>
      role === 'SALES_STAFF' || role === 'WAREHOUSE_MANAGER' ||
      role === 'BRANCH_MANAGER' || role === 'ACCOUNTANT')) return forbidden(res);
    if (!(await store.branches(home.data)).length) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.home = home.data;
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  router.param('returnId', (_req, res, next, value) => {
    const target = pathId.safeParse(value);
    if (!target.success) return invalid(res);
    res.locals.target = target.data;
    next();
  });

  router.get('/warehouses', requireRole('SALES_STAFF'), async (_req, res) => {
    res.json(await sql`SELECT jsonb_build_object('id',id,'name',name) AS data FROM "Warehouse"
      WHERE "branchId"=${res.locals.home} AND "archivedAt" IS NULL ORDER BY id`);
  });
  router.get('/registers', requireRole('ACCOUNTANT'), async (_req, res) => {
    res.json(await sql`SELECT jsonb_build_object('id',id,'name',name) AS data FROM "Register"
      WHERE "branchId"=${res.locals.home} AND NOT register_closed(id) ORDER BY id`);
  });
  router.get('/lookup', requireRole('SALES_STAFF'), async (req, res) => {
    const parsed = lookup.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const lines = await sql`SELECT jsonb_build_object('saleLineId',c.id,'sku',c.sku,'name',c."productName",
        'remaining',c.remaining,'refundableSyp',c.refundable::text) AS data
      FROM "Sale" s JOIN "ReturnCapacity" c ON c."saleId"=s.id
      WHERE s."invoiceNo"=${parsed.data.invoiceNo} ORDER BY c.id`;
    if (!lines.length) return res.status(404).json({ error: 'INVOICE_NOT_FOUND' });
    res.json({ invoiceNo: parsed.data.invoiceNo, lines });
  });

  // Only the role handling this step can read its queue. Keep financial data
  // out of inspections and exclude seller identities, branch and till details.
  router.get('/', async (req, res) => {
    const parsed = queue.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const { status, afterId = 0 } = parsed.data;
    const actor: Employee = res.locals.actor;
    if (!actor.roles.includes(handlers[status])) return forbidden(res);
    res.json(await sql`SELECT jsonb_build_object('id',q.id,'reference',q.reference,'status',q.status,
        'invoiceNo',s."invoiceNo",'warehouseId',q."warehouseId",'requestedAt',q."requestedAt",
        'lines',jsonb_agg(jsonb_build_object('saleLineId',l.id,'sku',l.sku,'name',l."productName",
          'quantity',r.quantity) || CASE WHEN q.status='REQUESTED' THEN '{}'::jsonb ELSE
            jsonb_build_object('received',r.received,'condition',r.condition,'refundSyp',r."refundSyp"::text)
          END ORDER BY l.id)) || CASE WHEN q.status='REQUESTED' THEN '{}'::jsonb ELSE
          jsonb_build_object('refundSyp',sum(r."refundSyp")::text) END ||
          CASE WHEN q.status='APPROVED' AND d.id IS NOT NULL THEN jsonb_build_object(
            'offsetSyp',least(sum(r."refundSyp"),d."dueSyp")::text,
            'cashRefundSyp',greatest(sum(r."refundSyp")-d."dueSyp",0.00)::text)
          ELSE '{}'::jsonb END AS data
      FROM "ReturnRequest" q JOIN "Sale" s ON s.id=q."saleId"
      LEFT JOIN "Receivable" d ON d.id=s.id
      JOIN "ReturnLine" r ON r."returnId"=q.id JOIN "SaleLine" l ON l.id=r."saleLineId"
      WHERE q."branchId"=${res.locals.home} AND q.status=${status}::"ReturnStatus" AND q.id>${afterId}
      GROUP BY q.id,s."invoiceNo",d.id,d."dueSyp" ORDER BY q.id LIMIT 50`);
  });

  router.post('/', requireRole('SALES_STAFF'), async (req, res) => {
    const body = requestBody.safeParse(req.body);
    if (!body.success) return invalid(res);
    const { reference, invoiceNo, warehouseId, lines } = body.data;
    const [result] = await sql<Result>`SELECT request_return(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${warehouseId}::int,${reference}::text,${invoiceNo}::text,
      ${JSON.stringify(lines)}::jsonb) AS data`;
    return send(res, result, 201);
  });
  router.patch('/:returnId/inspection', requireRole('WAREHOUSE_MANAGER'), async (req, res) => {
    const body = inspection.safeParse(req.body);
    if (!body.success) return invalid(res);
    const [result] = await sql<Result>`SELECT inspect_return(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${res.locals.target}::int,${JSON.stringify(body.data.lines)}::jsonb) AS data`;
    return send(res, result);
  });
  router.patch('/:returnId/review', requireRole('BRANCH_MANAGER'), async (req, res) => {
    const body = review.safeParse(req.body);
    if (!body.success) return invalid(res);
    const [result] = await sql<Result>`SELECT review_return(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${res.locals.target}::int,${body.data.decision}::text) AS data`;
    return send(res, result);
  });
  router.post('/:returnId/refund', requireRole('ACCOUNTANT'), async (req, res) => {
    const body = payment.safeParse(req.body);
    if (!body.success) return invalid(res);
    const [result] = await sql<Result>`SELECT pay_return(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${res.locals.target}::int,${body.data.registerId}::int,
      ${body.data.paymentRef}::text,nullif(${body.data.expectedCashSyp ?? ''}::text,'')::numeric) AS data`;
    return send(res, result, 201);
  });
  return router;
}
