import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { canReadBranch, canReviewAdjustment, isOperations, type Employee, type Role } from './permissions.ts';
import { repository, type Sql } from './repository.ts';
import { id, pathId } from './validation.ts';

const units = z.int().min(0).max(2147483647);
const location = z.strictObject({ warehouseId: id, productId: id });
const opening = location.extend({ available: units, lowThreshold: units.default(0) });
const threshold = location.extend({ lowThreshold: units });
const requestCount = location.extend({
  counted: units, recorded: units.optional(),
  reason: z.string().trim().min(1).max(500).regex(/^[^\p{Cc}]+$/u),
  requestedAs: z.enum(['WAREHOUSE_MANAGER','BRANCH_MANAGER']).optional(),
});
const review = z.strictObject({ decision: z.enum(['APPROVED','REJECTED']) });
const selection = z.object({ warehouseId: pathId.optional(), productId: pathId.optional() });
const stockQuery = selection.extend({ q: z.string().trim().max(120).regex(/^[^\p{Cc}]*$/u).optional() });
const adjustmentQuery = selection.extend({ decision: z.enum(['PENDING','APPROVED','REJECTED']).optional() });
const statusCodes = {
  FORBIDDEN: 403, SELF_APPROVAL: 403, STOCK_CONTEXT_NOT_FOUND: 404, STOCK_NOT_FOUND: 404,
  ADJUSTMENT_NOT_FOUND: 404, STOCK_EXISTS: 409, STALE_COUNT: 409, COUNT_PENDING: 409,
  UNCHANGED_COUNT: 400, ALREADY_REVIEWED: 409, STOCK_OUT_OF_RANGE: 409,
};
type Result = { id: number } | { error: keyof typeof statusCodes };
type Adjustment = { requestedById: number; requestedAs: Role; decision: string };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });

function send(res: Response, result: Result | undefined, status: number) {
  if (!result) throw new Error('Missing stock result');
  if ('error' in result) return res.status(statusCodes[result.error]).json(result);
  return res.status(status).json(result);
}

export function stockRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  router.use(async (req, res, next) => {
    const home = pathId.safeParse(req.params.branchId);
    if (!home.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    const warehouse = actor.branchId === home.data && actor.roles.includes('WAREHOUSE_MANAGER');
    if (!canReadBranch(actor, home.data) && !warehouse) return forbidden(res);
    if (!(await store.branches(home.data)).length) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.branch = home.data;
    next();
  });
  router.use(express.json({ limit: '8kb' }));

  const inventory = (alerts: boolean) => async (req: Request, res: Response) => {
    const query = stockQuery.safeParse(req.query);
    if (!query.success) return invalid(res);
    res.json(await store.inventory(res.locals.branch, isOperations(res.locals.actor), alerts, query.data));
  };
  router.get('/', inventory(false));
  router.get('/alerts', inventory(true));

  router.get('/movements', async (req, res) => {
    const query = selection.safeParse(req.query);
    if (!query.success) return invalid(res);
    const { warehouseId = 0, productId = 0 } = query.data;
    res.json(await sql`SELECT jsonb_build_object('id',m.id, 'warehouseId',w.id, 'productId',m."productId",
        'name',p.name, 'sku',p.sku, 'warehouse',w.name,
        'kind',m.kind, 'delta',m.delta, 'condition',m.condition, 'occurredAt',m."occurredAt",
        'actorId',m."actorId", 'adjustmentId',m."adjustmentId", 'saleLineId',m."saleLineId",
        'returnLineId',m."returnLineId",'transferLineId',m."transferLineId")
        || CASE WHEN m."purchaseLineId" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('purchaseLineId',m."purchaseLineId") END AS data
      FROM "StockMovement" m JOIN "Warehouse" w ON w.id=m."warehouseId"
      JOIN "Product" p ON p.id=m."productId"
      WHERE w."branchId"=${res.locals.branch} AND (${warehouseId}=0 OR w.id=${warehouseId})
        AND (${productId}=0 OR m."productId"=${productId})
      ORDER BY m."occurredAt" DESC, m.id DESC`);
  });

  async function configure(req: Request, res: Response) {
    const actor: Employee = res.locals.actor;
    if (!isOperations(actor)) return forbidden(res);
    const create = req.method === 'POST';
    const body = (create ? opening : threshold).safeParse(req.body);
    if (!body.success) return invalid(res);
    const { warehouseId, productId, lowThreshold } = body.data;
    const initial = 'available' in body.data && typeof body.data.available === 'number' ? body.data.available : -1;
    const [row] = await sql<Result>`SELECT configure_stock(${actor.id}::int, ${res.locals.branch}::int,
      ${warehouseId}::int, ${productId}::int, nullif(${initial}::int,-1), ${lowThreshold}::int) AS data`;
    return send(res, row, create ? 201 : 200);
  }
  router.post('/stock', configure);
  router.patch('/stock', configure);

  router.get('/adjustments', async (req, res) => {
    const query = adjustmentQuery.safeParse(req.query);
    if (!query.success) return invalid(res);
    const { decision = '', warehouseId = 0, productId = 0 } = query.data;
    const actor: Employee = res.locals.actor;
    const branchId: number = res.locals.branch;
    const all = canReadBranch(actor, branchId);
    const rows = await sql<Adjustment>`SELECT to_jsonb(a) ||
      jsonb_build_object('name',p.name, 'sku',p.sku, 'warehouse',w.name) AS data FROM "Adjustment" a
      JOIN "Warehouse" w ON w.id=a."warehouseId" JOIN "Product" p ON p.id=a."productId"
      WHERE w."branchId"=${branchId}
        AND (${Number(all)}=1 OR a."requestedById"=${actor.id})
        AND (${warehouseId}=0 OR w.id=${warehouseId}) AND (${productId}=0 OR a."productId"=${productId})
        AND (${decision}::text='' OR a.decision::text=${decision})
      ORDER BY a."requestedAt" DESC, a.id DESC`;
    res.json(rows.map(row => ({
      ...row, canReview: row.decision === 'PENDING' && canReviewAdjustment(actor, { ...row, branchId }),
    })));
  });

  router.post('/adjustments', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (actor.branchId !== res.locals.branch ||
        !actor.roles.some(role => role === 'BRANCH_MANAGER' || role === 'WAREHOUSE_MANAGER')) return forbidden(res);
    const body = requestCount.safeParse(req.body);
    if (!body.success) return invalid(res);
    const { warehouseId, productId, counted, reason, requestedAs, recorded } = body.data;
    const role = requestedAs ?? (actor.roles.includes('BRANCH_MANAGER') ? 'BRANCH_MANAGER' : 'WAREHOUSE_MANAGER');
    if (!actor.roles.includes(role)) return forbidden(res);
    const [row] = await sql<Result>`SELECT request_adjustment(${actor.id}::int, ${res.locals.branch}::int,
      ${warehouseId}::int, ${productId}::int, ${counted}::int, ${reason}::text, ${role}::"Role",
      nullif(${recorded ?? -1}::int,-1)) AS data`;
    return send(res, row, 201);
  });

  router.patch('/adjustments/:id', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (!canReadBranch(actor, res.locals.branch)) return forbidden(res);
    const target = pathId.safeParse(req.params.id);
    const body = review.safeParse(req.body);
    if (!target.success || !body.success) return invalid(res);
    // PostgreSQL checks the requester's role, branch and independence under the row lock.
    const [row] = await sql<Result>`SELECT decide_adjustment(${actor.id}::int, ${res.locals.branch}::int,
      ${target.data}::int, ${body.data.decision}::"Decision") AS data`;
    return send(res, row, 200);
  });
  return router;
}
