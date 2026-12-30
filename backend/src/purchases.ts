import express, { type Response } from 'express';
import { z } from 'zod';
import { canReadBranch, isOperations, type Employee } from './permissions.ts';
import { repository, type Sql } from './repository.ts';
import { amount, id, pathId, reference } from './validation.ts';

const order = z.strictObject({
  reference, supplierId: id, warehouseId: id,
  lines: z.array(z.strictObject({ productId: id, quantity: id, unitCostSyp: amount })).min(1).max(100)
    .refine(rows => new Set(rows.map(row => row.productId)).size === rows.length),
});
const filters = z.strictObject({
  status: z.enum(['ORDERED','RECEIVED','CANCELLED']).optional(),
  beforeId: pathId.optional(), q: z.string().trim().max(120).default(''),
});
const codes = {
  INVALID_REQUEST: 400, FORBIDDEN: 403, BRANCH_NOT_FOUND: 404, WAREHOUSE_NOT_FOUND: 404,
  SUPPLIER_NOT_FOUND: 404, PURCHASE_NOT_FOUND: 404, SUPPLIER_PRODUCT_MISMATCH: 409,
  PURCHASE_CONFLICT: 409, PURCHASE_CLOSED: 409, PURCHASE_INACTIVE: 409, STOCK_OUT_OF_RANGE: 409,
};
type Result = { created?: boolean; order: unknown } | { error: keyof typeof codes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });
function send(res: Response, result?: Result) {
  if (!result) throw new Error('Missing purchase result');
  if ('error' in result) return res.status(codes[result.error]).json(result);
  res.status(result.created ? 201 : 200).json(result.order);
}

export function purchaseRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  router.use(async (req, res, next) => {
    const branch = pathId.safeParse(req.params.branchId);
    if (!branch.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    const warehouse = actor.branchId === branch.data && actor.roles.includes('WAREHOUSE_MANAGER');
    if (!warehouse && !canReadBranch(actor,branch.data)) return forbidden(res);
    if (!(await store.branches(branch.data)).length) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.home = branch.data;
    res.locals.receive = warehouse;
    next();
  });
  router.use(express.json({ limit: '24kb' }));

  router.get('/options', async (_req, res) => {
    if (!isOperations(res.locals.actor)) return forbidden(res);
    const [options] = await sql`SELECT jsonb_build_object(
      'warehouses', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]')
        FROM "Warehouse" WHERE "branchId"=${res.locals.home} AND "archivedAt" IS NULL),
      'products', (SELECT coalesce(jsonb_agg(jsonb_build_object('supplierId',s.id,'supplier',s.name,
        'productId',p.id,'sku',p.sku,'name',p.name,'unitCostSyp',p."costSyp"::text) ORDER BY s.name,s.id,p.sku),'[]')
        FROM "ProductSupplier" link JOIN "Product" p ON p.id=link."productId"
        JOIN "Supplier" s ON s.id=link."supplierId" WHERE p.active AND s."archivedAt" IS NULL)) AS data`;
    res.json(options);
  });

  router.get('/', async (req, res) => {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const { status = '', q, beforeId = 0 } = parsed.data;
    res.json(await sql`SELECT purchase_details(p.id,${res.locals.actor.id}::int) AS data
      FROM "PurchaseOrder" p JOIN "Warehouse" w ON w.id=p."warehouseId"
      WHERE p."branchId"=${res.locals.home} AND (${status}::text='' OR p.status=${status})
        AND (${beforeId}=0 OR p.id<${beforeId})
        AND strpos(lower(concat_ws(' ',p.reference,p."supplierName",w.name)),lower(${q}::text))>0
      ORDER BY p.id DESC LIMIT 50`);
  });

  router.post('/', async (req, res) => {
    if (!isOperations(res.locals.actor)) return forbidden(res);
    const parsed = order.safeParse(req.body);
    if (!parsed.success) return invalid(res);
    const { reference, warehouseId, supplierId, lines } = parsed.data;
    const [result] = await sql<Result>`SELECT order_purchase(${res.locals.actor.id}::int,${res.locals.home}::int,
      ${warehouseId}::int,${supplierId}::int,${reference}::text,${JSON.stringify(lines)}::jsonb) AS data`;
    send(res, result);
  });

  for (const receive of [true,false]) {
    router.post(receive ? '/:id/receive' : '/:id/cancel', async (req, res) => {
      if (!(receive ? res.locals.receive : isOperations(res.locals.actor))) return forbidden(res);
      const target = pathId.safeParse(req.params.id);
      const parsed = z.strictObject({ reference }).safeParse(req.body);
      if (!target.success || !parsed.success) return invalid(res);
      const [result] = await sql<Result>`SELECT finish_purchase(${res.locals.actor.id}::int,${res.locals.home}::int,
        ${target.data}::int,${parsed.data.reference}::text,${receive ? 'RECEIVED' : 'CANCELLED'}::text) AS data`;
      send(res, result);
    });
  }
  return router;
}
