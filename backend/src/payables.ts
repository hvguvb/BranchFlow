import express, { type Response } from 'express';
import { z } from 'zod';
import { canReconcile, isOperations, type Employee } from './permissions.ts';
import { repository, type Sql } from './repository.ts';
import { amount, id, pathId, reference } from './validation.ts';

const authorize = z.strictObject({ orderId: id, reference, amountSyp: amount.refine(v => /[1-9]/.test(v)) });
const cancel = z.strictObject({ reference });
const payment = cancel.extend({ registerId: id, day: z.iso.date().refine(day => !day.startsWith('0000')) });
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });
const codes = {
  INVALID_REQUEST: 400, FORBIDDEN: 403, BRANCH_NOT_FOUND: 404, PAYABLE_NOT_FOUND: 404,
  REGISTER_NOT_FOUND: 404, VOUCHER_NOT_FOUND: 404, PAYMENT_CONFLICT: 409, VOUCHER_PENDING: 409,
  EXCEEDS_DUE: 409, VOUCHER_CLOSED: 409, DAY_CHANGED: 409, REGISTER_CLOSED: 409, INSUFFICIENT_CASH: 409,
};
type Result = { error: keyof typeof codes } | { id: number; status: string; reference: string; replay: boolean };
function send(res: Response, result?: Result, create = false) {
  if (!result) throw new Error('Missing supplier payment result');
  if ('error' in result) return res.status(codes[result.error]).json(result);
  res.status(create && !result.replay ? 201 : 200).json(result);
}

export function payableRoutes(sql: Sql) {
  const router = express.Router({ mergeParams: true });
  const store = repository(sql);
  router.use(async (req, res, next) => {
    const branch = pathId.safeParse(req.params.branchId);
    if (!branch.success) return invalid(res);
    const actor: Employee = res.locals.actor;
    res.locals.ops = isOperations(actor);
    res.locals.accountant = canReconcile(actor, branch.data);
    if (!res.locals.ops && !res.locals.accountant) return forbidden(res);
    if (!(await store.branches(branch.data)).length) return res.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    res.locals.home = branch.data;
    next();
  });
  router.use(express.json({ limit: '4kb' }));

  router.get('/', async (_req, res) => {
    if (!res.locals.ops) return forbidden(res);
    res.json(await sql`SELECT jsonb_build_object(
        'id',b.id,'supplierId',b."supplierId",'supplier',b."supplierName",'reference',b.reference,'receivedAt',b."closedAt",
        'totalSyp',b."totalSyp"::text,'paidSyp',b."paidSyp"::text,'dueSyp',b."dueSyp"::text,
        'payments',(SELECT coalesce(jsonb_agg(jsonb_build_object(
          'id',v.id,'reference',v.reference,'amountSyp',v."amountSyp"::text,'status',v.status,
          'authorizedAt',v."authorizedAt",'settledAt',v."settledAt",'register',r.name)
          ORDER BY v.id DESC),'[]') FROM "SupplierPayment" v LEFT JOIN "Register" r ON r.id=v."registerId"
          WHERE v."orderId"=b.id)) AS data
      FROM "PurchaseBalance" b
      WHERE b."branchId"=${res.locals.home} AND is_active_operations(${res.locals.actor.id}::int)
      ORDER BY (b."dueSyp">0) DESC,b."closedAt" DESC,b.id DESC`);
  });

  // Accountants receive only their branch's payment instructions, never an
  // order reference, line costs, quantities or outstanding supplier balance.
  router.get('/vouchers', async (_req, res) => {
    if (!res.locals.accountant) return forbidden(res);
    res.json(await sql`SELECT jsonb_build_object('id',v.id,'reference',v.reference,'supplier',p."supplierName",'supplierId',p."supplierId",
      'amountSyp',v."amountSyp"::text,'status',v.status,'authorizedAt',v."authorizedAt",
      'settledAt',v."settledAt",'register',r.name,'own',v."authorizedById"=${res.locals.actor.id}) AS data
      FROM "SupplierPayment" v JOIN "PurchaseOrder" p ON p.id=v."orderId"
      LEFT JOIN "Register" r ON r.id=v."registerId"
      WHERE v."branchId"=${res.locals.home}
      ORDER BY (v.status='AUTHORIZED') DESC,v.id DESC`);
  });

  router.post('/', async (req, res) => {
    if (!res.locals.ops) return forbidden(res);
    const body = authorize.safeParse(req.body);
    if (!body.success) return invalid(res);
    const { orderId, reference, amountSyp } = body.data;
    const [result] = await sql<Result>`SELECT authorize_supplier_payment(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${orderId}::int,${reference}::text,${amountSyp}::numeric) AS data`;
    send(res, result, true);
  });
  router.post('/:id/cancel', async (req, res) => {
    if (!res.locals.ops) return forbidden(res);
    const target = pathId.safeParse(req.params.id);
    const body = cancel.safeParse(req.body);
    if (!target.success || !body.success) return invalid(res);
    const [result] = await sql<Result>`SELECT settle_supplier_payment(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${target.data}::int,${body.data.reference}::text,NULL,NULL) AS data`;
    send(res, result);
  });
  router.post('/:id/pay', async (req, res) => {
    if (!res.locals.accountant) return forbidden(res);
    const target = pathId.safeParse(req.params.id);
    const body = payment.safeParse(req.body);
    if (!target.success || !body.success) return invalid(res);
    const { reference, registerId, day } = body.data;
    const [result] = await sql<Result>`SELECT settle_supplier_payment(${res.locals.actor.id}::int,
      ${res.locals.home}::int,${target.data}::int,${reference}::text,${registerId}::int,${day}::date) AS data`;
    send(res, result);
  });
  return router;
}
