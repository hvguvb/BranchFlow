import express from 'express';
import { z } from 'zod';
import { canReconcile, canReviewSales, type Employee } from './permissions.ts';
import { csv, describe, pdf, type Report } from './report-export.ts';
import type { Sql } from './repository.ts';
import { amount, id } from './validation.ts';

const filters = z.strictObject({
  day: z.iso.date().refine(day => !day.startsWith('0000')),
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
          sum(l.quantity*l."unitPriceSyp"-l."discountSyp") AS incoming, 0::numeric AS outgoing
        FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id CROSS JOIN bounds
        WHERE s."branchId"=${home} AND s."soldAt">=start_at AND s."soldAt"<end_at GROUP BY s.id
        UNION ALL
        SELECT f."paidAt", f."registerId", f."paymentRef", 0::numeric, sum(l."refundSyp")
        FROM "Refund" f JOIN "ReturnLine" l ON l."returnId"=f."returnId" CROSS JOIN bounds
        WHERE f."branchId"=${home} AND f."paidAt">=start_at AND f."paidAt"<end_at GROUP BY f.id
      )
      SELECT jsonb_build_object('asOf',now(),'rows',coalesce(jsonb_agg(jsonb_build_object(
        'time',to_char(stamp AT TIME ZONE 'Asia/Damascus','HH24:MI:SS'),'register',r.name,'reference',ref,
        'cashInSyp',incoming::text,'cashOutSyp',outgoing::text,'netCashSyp',(incoming-outgoing)::text
      ) ORDER BY stamp DESC,till,ref),'[]'::jsonb),'totals',jsonb_build_object(
        'cashInSyp',coalesce(sum(incoming),0)::text,'cashOutSyp',coalesce(sum(outgoing),0)::text,
        'netCashSyp',coalesce(sum(incoming-outgoing),0)::text)) AS data
      FROM movements JOIN "Register" r ON r.id=till AND r."branchId"=${home}`;
    if (!data) throw new Error('Missing cash statement');
    const report = describe({ ...data, report: 'cash', branchId: home, branch: res.locals.branchName,
      currency: 'SYP', timeZone: 'Asia/Damascus', from: day, to: day, q: '' }, lang);
    if (format === 'json') return res.json(report);
    const content = format === 'pdf' ? await pdf(report) : csv(report);
    res.attachment(`branchflow-cash-${day}-${lang}.${format}`);
    res.type(format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8');
    res.send(content);
  });

  // A count is an observation at a point in time. Never adjust the register to hide a variance.
  router.post('/counts', async (req, res) => {
    const home: number = res.locals.branch;
    const actor: Employee = res.locals.actor;
    if (!canReconcile(actor, home)) return res.status(403).json({ error: 'FORBIDDEN' });
    const parsed = count.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    const { registerId, countedSyp, expectedSyp, note } = parsed.data;
    const [result] = await sql<{ error?: string }>`
      WITH snapshot AS (
        SELECT r.id,r."balanceSyp" AS balance,${countedSyp}::numeric(18,2) AS actual
        FROM "RegisterBalance" r WHERE r.id=${registerId} AND r."branchId"=${home}
      ), saved AS (
        INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
        SELECT ${home},${actor.id},'COUNT','Register',id,jsonb_build_object(
          'expectedSyp',balance::text,'countedSyp',actual::text,'differenceSyp',(actual-balance)::text,'note',${note}::text)
        FROM snapshot WHERE balance=${expectedSyp}::numeric AND (balance=actual OR ${note}::text<>'')
        RETURNING details
      )
      SELECT coalesce((SELECT details FROM saved),jsonb_build_object('error',
        CASE WHEN balance<>${expectedSyp}::numeric THEN 'CASH_CHANGED' ELSE 'CASH_NOTE_REQUIRED' END)) AS data
      FROM snapshot`;
    if (!result) return res.status(404).json({ error: 'REGISTER_NOT_FOUND' });
    if (result.error) return res.status(result.error === 'CASH_CHANGED' ? 409 : 400).json(result);
    res.status(201).json(result);
  });
  return router;
}
