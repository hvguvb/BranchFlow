import express, { type Response } from 'express';
import { z } from 'zod';
import { canReadBranch, canReviewSales, canSell, isOperations, type Employee } from './permissions.ts';
import { customerRoutes } from './customers.ts';
import { cashRoutes } from './cash.ts';
import { repository, type Sql } from './repository.ts';
import { amount, displayName, id, pathId, reference } from './validation.ts';

const register = z.strictObject({ name: displayName, openingSyp: amount.default('0') });
const line = z.strictObject({
  productId: id, quantity: id, discountSyp: amount.default('0'), expectedPriceSyp: amount.optional(),
});
const checkout = z.strictObject({
  credit: z.strictObject({ customerId: id, depositSyp: amount }).optional(),
  invoiceNo: reference, warehouseId: id, registerId: id,
  lines: z.array(line).min(1).max(100)
    .refine(lines => new Set(lines.map(item => item.productId)).size === lines.length),
});
const history = z.strictObject({ invoiceNo: reference.optional(), beforeId: pathId.optional() });
const statusCodes = {
  FORBIDDEN: 403, BRANCH_NOT_FOUND: 404, REGISTER_NOT_FOUND: 404, REGISTER_CLOSED: 409, WAREHOUSE_NOT_FOUND: 404,
  PRODUCT_NOT_FOUND: 404, INVALID_REQUEST: 400, INVALID_DISCOUNT: 400,
  CUSTOMER_NOT_FOUND: 404, INVALID_DEPOSIT: 400,
  INVOICE_CONFLICT: 409, REGISTER_EXISTS: 409, INSUFFICIENT_STOCK: 409, PRICE_CHANGED: 409,
};
type Failure = { error: keyof typeof statusCodes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });

export function salesRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  router.use(async (req, res, next) => {
    const home = pathId.safeParse(req.params.branchId);
    if (!home.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    if (!canReviewSales(actor, home.data) && !canSell(actor, home.data)) return forbidden(res);
    const [branch] = await store.branches(home.data);
    if (!branch) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.branchName = branch.name;
    res.locals.branch = home.data;
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  router.use('/customers', customerRoutes(sql));
  router.use('/cash', cashRoutes(sql));

  router.get('/registers', async (_req, res) => {
    const home: number = res.locals.branch;
    if (!canReviewSales(res.locals.actor, home)) return forbidden(res);
    res.json(await sql`SELECT jsonb_strip_nulls(jsonb_build_object('id',r.id,'branchId',r."branchId",'name',r.name,
      'closedToday',nullif(register_closed(r.id),false),
      'openingSyp',r."openingSyp"::text,'balanceSyp',r."balanceSyp"::text,'lastCount',(
        SELECT a.details || jsonb_build_object('at',a."occurredAt",'actorId',a."actorId")
        FROM "AuditEvent" a WHERE a.entity='Register' AND a.action IN ('COUNT','CLOSE') AND a."entityId"=r.id
          AND a."branchId"=r."branchId" ORDER BY a.id DESC LIMIT 1
      ))) AS data FROM "RegisterBalance" r WHERE r."branchId"=${home} ORDER BY r.id`);
  });

  router.post('/registers', async (req, res) => {
    const home: number = res.locals.branch;
    if (!canReadBranch(res.locals.actor, home)) return forbidden(res);
    const body = register.safeParse(req.body);
    if (!body.success) return invalid(res);
    const [result] = await sql<Failure | { id: number }>`SELECT open_register(
      ${res.locals.actor.id}::int,${home}::int,${body.data.name}::text,${body.data.openingSyp}::numeric) AS data`;
    if (!result) throw new Error('Missing register result');
    if ('error' in result) return res.status(statusCodes[result.error]).json(result);
    res.status(201).json(result);
  });

  // A cashier can select a till and sellable items without viewing cash or stock balances.
  router.get('/checkout', async (_req, res) => {
    const home: number = res.locals.branch;
    if (!canSell(res.locals.actor, home)) return forbidden(res);
    const registers = await sql`SELECT jsonb_build_object('id',id,'name',name) AS data
      FROM "Register" WHERE "branchId"=${home} AND NOT register_closed(id) ORDER BY id`;
    const products = await sql`SELECT jsonb_build_object('warehouseId',w.id,'warehouse',w.name,
      'productId',p.id,'sku',p.sku,'name',p.name,'priceSyp',p."priceSyp"::text) AS data
      FROM "Stock" s JOIN "Warehouse" w ON w.id=s."warehouseId"
      JOIN "Product" p ON p.id=s."productId"
      WHERE w."branchId"=${home} AND w."archivedAt" IS NULL AND p.active AND s.available>0
      ORDER BY w.id,p.id`;
    const customers = await sql`SELECT jsonb_build_object('id',id,'name',name,'lastFour',right(phone,4)) AS data
      FROM "Customer" WHERE active AND "branchId"=${home} ORDER BY name,id`;
    res.json({ registers, products, customers });
  });

  router.post('/', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (!canSell(actor, res.locals.branch)) return forbidden(res);
    const body = checkout.safeParse(req.body);
    if (!body.success) return invalid(res);
    const { invoiceNo, warehouseId, registerId, lines, credit } = body.data;
    if (!isOperations(actor) && lines.some(item => /[1-9]/.test(item.discountSyp))) return forbidden(res);
    // Keep the quoted prices locked through posting in the same statement.
    // A replay must return the original snapshot even after a catalog edit.
    const [result] = await sql<Failure | { created: boolean; invoice: unknown }>`
      WITH basket AS (SELECT ${JSON.stringify(lines)}::jsonb AS items),
      prices AS MATERIALIZED (
        SELECT p."priceSyp", i."expectedPriceSyp"
        FROM basket b, jsonb_to_recordset(b.items) i("productId" int, "expectedPriceSyp" numeric)
        JOIN "Product" p ON p.id=i."productId"
        WHERE i."expectedPriceSyp" IS NOT NULL ORDER BY p.id FOR SHARE OF p
      )
      SELECT CASE WHEN NOT EXISTS (SELECT FROM "Sale" WHERE "invoiceNo"=${invoiceNo})
        AND EXISTS (SELECT FROM prices WHERE "priceSyp"<>"expectedPriceSyp")
        THEN jsonb_build_object('error','PRICE_CHANGED')
        ELSE sell_invoice(${actor.id}::int,${res.locals.branch}::int,${warehouseId}::int,${registerId}::int,
          ${invoiceNo}::text,items,nullif(${credit?.customerId ?? 0}::int,0),
          nullif(${credit?.depositSyp ?? ''}::text,'')::numeric) END AS data FROM basket`;
    if (!result) throw new Error('Missing checkout result');
    if ('error' in result) return res.status(statusCodes[result.error]).json(result);
    res.status(result.created ? 201 : 200).json(result.invoice);
  });

  router.get('/', async (req, res) => {
    if (!canReviewSales(res.locals.actor, res.locals.branch)) return forbidden(res);
    const query = history.safeParse(req.query);
    if (!query.success) return invalid(res);
    const { invoiceNo = '', beforeId = 0 } = query.data;
    res.json(await sql`SELECT jsonb_build_object('id',s.id,'invoiceNo',s."invoiceNo",'soldAt',s."soldAt",
      'credit',s."customerId" IS NOT NULL,'soldById',s."soldById",'registerId',s."registerId",'warehouseId',s."warehouseId",
      'totalSyp',sum(l.quantity*l."unitPriceSyp"-l."discountSyp")::text) AS data
      FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id
      WHERE s."branchId"=${res.locals.branch} AND (${invoiceNo}::text='' OR s."invoiceNo"=${invoiceNo})
        AND (${beforeId}=0 OR s.id<${beforeId})
      GROUP BY s.id ORDER BY s.id DESC LIMIT 50`);
  });

  router.get(['/:saleId', '/invoice/:invoiceNo'], async (req, res) => {
    const target = req.params.saleId === undefined
      ? reference.safeParse(req.params.invoiceNo) : pathId.safeParse(req.params.saleId);
    if (!target.success) return invalid(res);
    const id = typeof target.data === 'number' ? target.data : 0;
    const invoiceNo = typeof target.data === 'string' ? target.data : '';
    const actor: Employee = res.locals.actor;
    const all = canReviewSales(actor, res.locals.branch);
    const [invoice] = await sql`SELECT invoice_details(id) AS data FROM "Sale"
      WHERE (id=${id} OR "invoiceNo"=${invoiceNo}) AND "branchId"=${res.locals.branch}
        AND (${Number(all)}=1 OR "soldById"=${actor.id})`;
    if (!invoice) return res.status(404).json({ error: 'SALE_NOT_FOUND' });
    res.json(invoice);
  });
  return router;
}
