import express from 'express';
import { z } from 'zod';
import { canReconcile, canReviewSales } from './permissions.ts';
import { categories, csv, describe, pdf, type Report } from './report-export.ts';
import type { Sql } from './repository.ts';
import { amount, id, reference } from './validation.ts';

const businessDay = z.iso.date().refine(day => !day.startsWith('0000'));
const expense = z.strictObject({
  registerId: id, reference, day: businessDay, category: z.enum(Object.keys(categories)),
  note: z.string().trim().min(1).max(240).regex(/^[^\p{Cc}]+$/u),
  amountSyp: amount.refine(value => /[1-9]/.test(value)),
});
type Result = { error?: string; replay?: boolean };
function respond(res: express.Response, result?: Result) {
  if (!result) throw new Error('Missing register result');
  const status: Record<string, number> = {
    FORBIDDEN: 403, INVALID_REQUEST: 400, CASH_NOTE_REQUIRED: 400, REGISTER_NOT_FOUND: 404,
    EXPENSE_CONFLICT: 409, DAY_CHANGED: 409, REGISTER_CLOSED: 409, INSUFFICIENT_CASH: 409, CASH_CHANGED: 409,
  };
  res.status(result.error ? status[result.error] ?? 500 : result.replay ? 200 : 201).json(result);
}

const filters = z.strictObject({
  day: businessDay,
  lang: z.enum(['en', 'ar']).default('en'),
  format: z.enum(['json', 'csv', 'pdf']).default('json'),
});
const count = z.strictObject({
  registerId: id, countedSyp: amount,
  expectedSyp: z.string().regex(/^-?\d{1,40}(\.\d{1,2})?$/),
  note: z.string().trim().max(240).regex(/^[^\p{Cc}]*$/u).default(''),
});

// Mounted inside sales after the branch has been resolved.
export function cashRoutes(sql: Sql) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const home: number = res.locals.branch;
    if (!canReviewSales(res.locals.actor, home)) return res.status(403).json({ error: 'FORBIDDEN' });
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    const { day, lang, format } = parsed.data;
    // Cash follows the paying register, even if another branch sold the goods.
    const [data] = await sql<Pick<Report, 'rows' | 'totals' | 'asOf'>>`
      WITH bounds AS (
        SELECT ${day}::date::timestamp AT TIME ZONE 'Asia/Damascus' AS start_at,
          (${day}::date + 1)::timestamp AT TIME ZONE 'Asia/Damascus' AS end_at
      ), movements AS (
        SELECT s."soldAt" AS stamp, s."registerId" AS till, s."invoiceNo" AS ref,
          sum(l.quantity*l."unitPriceSyp"-l."discountSyp") AS incoming, 0::numeric AS outgoing,
          0::numeric AS expense, 0::numeric AS supplier_paid, ''::text AS category, ''::text AS memo
        FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id CROSS JOIN bounds
        WHERE s."branchId"=${home} AND s."soldAt">=start_at AND s."soldAt"<end_at GROUP BY s.id
        UNION ALL
        SELECT f."paidAt", f."registerId", f."paymentRef", 0::numeric, sum(l."refundSyp"), 0::numeric, 0::numeric, '', ''
        FROM "Refund" f JOIN "ReturnLine" l ON l."returnId"=f."returnId" CROSS JOIN bounds
        WHERE f."branchId"=${home} AND f."paidAt">=start_at AND f."paidAt"<end_at GROUP BY f.id
        UNION ALL
        SELECT e."paidAt", e."registerId", e.reference, 0::numeric, 0::numeric, e."amountSyp", 0::numeric, e.category, e.note
        FROM "CashExpense" e CROSS JOIN bounds
        WHERE e."branchId"=${home} AND e."paidAt">=start_at AND e."paidAt"<end_at
        UNION ALL
        SELECT v."settledAt", v."registerId", v.reference, 0::numeric, 0::numeric, 0::numeric, v."amountSyp", '', ''
        FROM "SupplierPayment" v CROSS JOIN bounds
        WHERE v."branchId"=${home} AND v.status='PAID' AND v."settledAt">=start_at AND v."settledAt"<end_at
      )
      SELECT jsonb_build_object('asOf',now(),'closings',(
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'register',reg.name,'registerId',reg.id,'day',c.day,'at',c."closedAt",'actorId',c."actorId",
          'expectedSyp',c."expectedSyp"::text,'countedSyp',c."countedSyp"::text,'note',c.note,
          'differenceSyp',(c."countedSyp"-c."expectedSyp")::text) ORDER BY reg.id),'[]'::jsonb)
        FROM "RegisterClose" c JOIN "Register" reg ON reg.id=c."registerId"
        WHERE c."branchId"=${home} AND c.day=${day}::date
      ),'rows',coalesce(jsonb_agg(jsonb_build_object(
        'time',to_char(stamp AT TIME ZONE 'Asia/Damascus','HH24:MI:SS'),'register',r.name,'reference',ref,
        'category',category,'description',memo,'expenseSyp',expense::text,'supplierPaidSyp',supplier_paid::text,
        'cashInSyp',incoming::text,'cashOutSyp',outgoing::text,'netCashSyp',(incoming-outgoing-expense-supplier_paid)::text
      ) ORDER BY stamp DESC,till,ref),'[]'::jsonb),'totals',jsonb_build_object(
        'cashInSyp',coalesce(sum(incoming),0)::text,'cashOutSyp',coalesce(sum(outgoing),0)::text,
        'expenseSyp',coalesce(sum(expense),0)::text,'supplierPaidSyp',coalesce(sum(supplier_paid),0)::text,
        'netCashSyp',coalesce(sum(incoming-outgoing-expense-supplier_paid),0)::text)) AS data
      FROM movements JOIN "Register" r ON r.id=till AND r."branchId"=${home}`;
    if (!data) throw new Error('Missing cash statement');
    for (const row of data.rows) {
      if (row.category) {
        const label = categories[row.category as keyof typeof categories][lang === 'ar' ? 1 : 0];
        row.description = label + ' · ' + row.description;
      }
    }
    const report = describe({ ...data, report: 'cash', branchId: home, branch: res.locals.branchName,
      currency: 'SYP', timeZone: 'Asia/Damascus', from: day, to: day, q: '' }, lang);
    if (format === 'json') return res.json(report);
    const content = format === 'pdf' ? await pdf(report) : csv(report);
    res.attachment(`branchflow-cash-${day}-${lang}.${format}`);
    res.type(format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8');
    res.send(content);
  });

  router.use((_req, res, next) => {
    if (!canReconcile(res.locals.actor, res.locals.branch)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
  });
  router.post('/expenses', async (req, res) => {
    const parsed = expense.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    const { registerId, reference, category, note, amountSyp, day } = parsed.data;
    const [result] = await sql<Result>`SELECT post_expense(
      ${res.locals.actor.id}::int,${res.locals.branch}::int,${registerId}::int,${reference}::text,
      ${category}::text,${note}::text,${amountSyp}::numeric,${day}::date) AS data`;
    respond(res, result);
  });

  // Neither a count nor a closing silently adjusts the balance to hide a variance.
  for (const closing of [false, true]) {
    const schema = closing ? count.extend({ day: businessDay }) : count;
    router.post(closing ? '/closings' : '/counts', async (req, res) => {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
      const { registerId, countedSyp, expectedSyp, note } = parsed.data;
      const day = 'day' in parsed.data ? String(parsed.data.day) : '';
      const [result] = await sql<Result>`SELECT record_cash_count(
        ${res.locals.actor.id}::int,${res.locals.branch}::int,${registerId}::int,${expectedSyp}::numeric,
        ${countedSyp}::numeric,${note}::text,${Number(closing)}::int=1,nullif(${day}::text,'')::date) AS data`;
      respond(res, result);
    });
  }
  return router;
}
