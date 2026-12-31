import express from 'express';
import { z } from 'zod';
import { canReconcile, isOperations } from './permissions.ts';
import type { Sql } from './repository.ts';
import { amount, displayName, id, pathId, reference } from './validation.ts';

const customer = z.strictObject({ openingDebtSyp: amount.default('0'), name: displayName, phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/) });
const update = customer.extend({ active: z.boolean() });
const collection = z.strictObject({
  saleId: id.optional(), openingCustomerId: id.optional(), registerId: id, reference, amountSyp: amount.refine(v => /[1-9]/.test(v)),
  day: z.iso.date().refine(v => !v.startsWith('0000')),
}).refine(v => (v.saleId === undefined) !== (v.openingCustomerId === undefined));
type Result = { error?: string; replay?: boolean };
function respond(res: express.Response, result?: Result, create = false) {
  if (!result) throw new Error('Missing customer result');
  const status: Record<string, number> = {
    FORBIDDEN: 403, INVALID_REQUEST: 400, BRANCH_NOT_FOUND: 404, CUSTOMER_NOT_FOUND: 404,
    REGISTER_NOT_FOUND: 404, CREDIT_NOT_FOUND: 404, REGISTER_CLOSED: 409, DAY_CHANGED: 409,
    OPENING_EXISTS: 409, OPENING_NOT_FOUND: 404,
    PAYMENT_CONFLICT: 409, COLLECTION_EXCEEDS: 409, PHONE_EXISTS: 409,
  };
  res.status(result.error ? status[result.error] ?? 500 : create && !result.replay ? 201 : 200).json(result);
}

// Mounted inside /sales, after branch resolution. The checkout directory
// deliberately excludes balances, full phone numbers and payment history.
export function customerRoutes(sql: Sql) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.locals.collector = canReconcile(res.locals.actor, res.locals.branch);
    if (!res.locals.collector && !isOperations(res.locals.actor)) return res.status(403).json({ error:'FORBIDDEN' });
    next();
  });
  router.get('/', async (_req, res) => {
    res.json(await sql`SELECT jsonb_build_object('id',c.id,'name',c.name,'phone',c.phone,'active',c.active,
      'dueSyp',(coalesce(sum(d."dueSyp"),0.00)+coalesce(o."dueSyp",0.00))::text,
      'opening',CASE WHEN o."customerId" IS NOT NULL THEN jsonb_build_object(
        'totalSyp',o."amountSyp"::text,'collectedSyp',o."collectedSyp"::text,
        'dueSyp',o."dueSyp"::text,'recordedAt',o."recordedAt",
        'collections',(SELECT coalesce(jsonb_agg(jsonb_build_object('reference',p.reference,'paidAt',p."paidAt",
          'amountSyp',p."amountSyp"::text,'register',r.name) ORDER BY p.id DESC),'[]')
          FROM "Collection" p JOIN "Register" r ON r.id=p."registerId" WHERE p."openingCustomerId"=c.id))
        END,
      'invoices',coalesce(jsonb_agg(jsonb_build_object('id',d.id,'invoiceNo',d."invoiceNo",'soldAt',d."soldAt",
        'totalSyp',d."totalSyp"::text,'dueSyp',d."dueSyp"::text,'depositSyp',d."depositSyp"::text,
        'offsetSyp',d."offsetSyp"::text,'collectedSyp',d."collectedSyp"::text,
        'collections',(SELECT coalesce(jsonb_agg(jsonb_build_object('reference',p.reference,'paidAt',p."paidAt",
          'amountSyp',p."amountSyp"::text,'register',r.name) ORDER BY p.id DESC),'[]')
          FROM "Collection" p JOIN "Register" r ON r.id=p."registerId" WHERE p."saleId"=d.id))
        ORDER BY (d."dueSyp">0) DESC,d.id DESC) FILTER (WHERE d.id IS NOT NULL),'[]')) AS data
      FROM "Customer" c LEFT JOIN "Receivable" d ON d."customerId"=c.id
      LEFT JOIN "OpeningBalance" o ON o."customerId"=c.id
      WHERE c."branchId"=${res.locals.branch}
      GROUP BY c.id,o."customerId",o."amountSyp",o."collectedSyp",o."dueSyp",o."recordedAt"
      ORDER BY coalesce(sum(d."dueSyp"),0)+coalesce(o."dueSyp",0) DESC,c.name,c.id`);
  });
  router.post('/', async (req, res) => {
    const body = customer.safeParse(req.body);
    if (!body.success) return respond(res, { error:'INVALID_REQUEST' });
    const [result] = await sql<Result>`SELECT save_customer_account(${res.locals.actor.id}::int,${res.locals.branch}::int,
      NULL,${body.data.name}::text,${body.data.phone}::text,true,${body.data.openingDebtSyp}::numeric) AS data`;
    respond(res,result,true);
  });
  router.patch('/:id', async (req, res) => {
    const body = update.safeParse(req.body);
    const target = pathId.safeParse(req.params.id);
    if (!target.success || !body.success) return respond(res, { error:'INVALID_REQUEST' });
    const [result] = await sql<Result>`SELECT save_customer_account(${res.locals.actor.id}::int,${res.locals.branch}::int,
      ${target.data}::int,${body.data.name}::text,${body.data.phone}::text,${Number(body.data.active)}::int=1,
      ${body.data.openingDebtSyp}::numeric) AS data`;
    respond(res,result);
  });
  router.post('/collections', async (req, res) => {
    if (!res.locals.collector) return respond(res, { error:'FORBIDDEN' });
    const body = collection.safeParse(req.body);
    if (!body.success) return respond(res, { error:'INVALID_REQUEST' });
    const { saleId, openingCustomerId, registerId, reference, amountSyp, day } = body.data;
    const [result] = await sql<Result>`SELECT collect_debt(${res.locals.actor.id}::int,${res.locals.branch}::int,
      nullif(${saleId ?? 0}::int,0),nullif(${openingCustomerId ?? 0}::int,0),${registerId}::int,${reference}::text,${amountSyp}::numeric,${day}::date) AS data`;
    respond(res,result,true);
  });
  return router;
}
