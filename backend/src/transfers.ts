import express, { type Response } from 'express';
import { z } from 'zod';
import { canReadBranch, canTransfer, type Employee } from './permissions.ts';
import { repository, type Sql } from './repository.ts';
import { id, pathId, reference } from './validation.ts';

const dispatch = z.strictObject({
  reference, sourceId: id, toBranchId: id, destinationId: id,
  lines: z.array(z.strictObject({ productId: id, quantity: id })).min(1).max(100)
    .refine(lines => new Set(lines.map(item => item.productId)).size === lines.length),
});
const receipt = z.strictObject({ reference });
const filters = z.strictObject({
  status: z.enum(['IN_TRANSIT', 'RECEIVED']).optional(),
  direction: z.enum(['INBOUND', 'OUTBOUND']).optional(),
  reference: reference.optional(), beforeId: pathId.optional(),
});
const statusCodes = {
  INVALID_REQUEST: 400, SAME_BRANCH: 400, FORBIDDEN: 403, ROUTE_NOT_FOUND: 404,
  PRODUCT_NOT_FOUND: 404, TRANSFER_NOT_FOUND: 404, INSUFFICIENT_STOCK: 409,
  TRANSFER_CONFLICT: 409, ALREADY_RECEIVED: 409, STOCK_OUT_OF_RANGE: 409,
};
type Result = { created: boolean; transfer: unknown } | { error: keyof typeof statusCodes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });
function send(res: Response, result: Result | undefined) {
  if (!result) throw new Error('Missing transfer result');
  if ('error' in result) return res.status(statusCodes[result.error]).json(result);
  return res.status(result.created ? 201 : 200).json(result.transfer);
}

export function transferRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  router.use(async (req, res, next) => {
    const home = pathId.safeParse(req.params.branchId);
    if (!home.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    if (!canTransfer(actor, home.data) && !canReadBranch(actor, home.data)) return forbidden(res);
    if (!(await store.branches(home.data)).length) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.home = home.data;
    next();
  });
  router.use(express.json({ limit: '16kb' }));

  // The other branch can share its receiving warehouse ID without exposing
  // its inventory or staff directory to the sender.
  router.get('/warehouses', async (_req, res) => {
    res.json(await sql`SELECT jsonb_build_object('id',id,'name',name) AS data FROM "Warehouse"
      WHERE "branchId"=${res.locals.home} AND "archivedAt" IS NULL ORDER BY id`);
  });

  router.get('/in-transit', async (_req, res) => {
    const home: number = res.locals.home;
    res.json(await sql`SELECT jsonb_build_object('warehouseId',local_id,'productId',product_id,
        'incoming',sum(incoming),'outgoing',sum(outgoing)) AS data
      FROM (
        SELECT CASE WHEN t."fromBranchId"=${home} THEN t."sourceId" ELSE t."destinationId" END AS local_id,
          l."productId" AS product_id,
          CASE WHEN t."toBranchId"=${home} THEN l.quantity ELSE 0 END AS incoming,
          CASE WHEN t."fromBranchId"=${home} THEN l.quantity ELSE 0 END AS outgoing
        FROM "Transfer" t JOIN "TransferLine" l ON l."transferId"=t.id
        WHERE t.status='IN_TRANSIT' AND ${home} IN (t."fromBranchId",t."toBranchId")
      ) transit GROUP BY local_id,product_id ORDER BY local_id,product_id`);
  });

  router.get('/', async (req, res) => {
    const query = filters.safeParse(req.query);
    if (!query.success) return invalid(res);
    const { status = '', direction = '', reference = '', beforeId = 0 } = query.data;
    const home: number = res.locals.home;
    res.json(await sql`SELECT transfer_details(t.id) AS data FROM "Transfer" t
      WHERE ((t."fromBranchId"=${home} AND ${direction}::text<>'INBOUND')
        OR (t."toBranchId"=${home} AND ${direction}::text<>'OUTBOUND'))
        AND (${status}::text='' OR t.status::text=${status})
        AND (${reference}::text='' OR t.reference=${reference})
        AND (${beforeId}=0 OR t.id<${beforeId})
      ORDER BY t.id DESC LIMIT 50`);
  });

  router.get('/:id', async (req, res) => {
    const target = pathId.safeParse(req.params.id);
    if (!target.success) return invalid(res);
    const [record] = await sql`SELECT transfer_details(id) AS data FROM "Transfer"
      WHERE id=${target.data} AND ${res.locals.home} IN ("fromBranchId","toBranchId")`;
    if (!record) return res.status(404).json({ error: 'TRANSFER_NOT_FOUND' });
    res.json(record);
  });

  router.post('/', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (!canTransfer(actor, res.locals.home)) return forbidden(res);
    const body = dispatch.safeParse(req.body);
    if (!body.success) return invalid(res);
    const { reference, toBranchId, sourceId, destinationId, lines } = body.data;
    const [result] = await sql<Result>`SELECT dispatch_transfer(${actor.id}::int,${res.locals.home}::int,
      ${toBranchId}::int,${sourceId}::int,${destinationId}::int,${reference}::text,
      ${JSON.stringify(lines)}::jsonb) AS data`;
    return send(res, result);
  });

  router.post('/:id/receive', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (!canTransfer(actor, res.locals.home)) return forbidden(res);
    const target = pathId.safeParse(req.params.id);
    const body = receipt.safeParse(req.body);
    if (!target.success || !body.success) return invalid(res);
    const [result] = await sql<Result>`SELECT receive_transfer(${actor.id}::int,${res.locals.home}::int,
      ${target.data}::int,${body.data.reference}::text) AS data`;
    return send(res, result);
  });
  return router;
}
