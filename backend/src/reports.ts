import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { canReadBranch, isOperations, type Employee } from './permissions.ts';
import type { Sql } from './repository.ts';
import { pathId } from './validation.ts';
import { csv, describe, pdf, type Report } from './report-export.ts';

const kinds = ['sales', 'branches', 'expenses', 'products', 'low-stock', 'registers'] as const;
const date = z.iso.date().refine(day => !day.startsWith('0000'));
const selection = z.strictObject({
  branchId: pathId.optional(),
  day: date.optional(),
  month: z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/).optional(),
  from: date.optional(), to: date.optional(),
  groupBy: z.enum(['day','month']).optional(),
  lang: z.enum(['en','ar']).default('en'),
});
const filters = selection.extend({
  q: z.string().trim().max(120).regex(/^[^\p{Cc}]*$/u).optional(),
  format: z.enum(['json','csv','pdf']).default('json'),
});

function period(input: z.infer<typeof selection>) {
  const { day, month, from, to } = input;
  if ([day,month,from || to].filter(Boolean).length > 1) return;
  if (from || to) return from && to && from <= to ? { from, to } : undefined;
  if (day) return { from: day, to: day };
  const current = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Damascus', year: 'numeric', month: '2-digit',
  }).format(new Date());
  const start = (month ?? current) + '-01';
  const last = new Date(start + 'T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return { from: start, to: last.toISOString().slice(0,10) };
}

type Failure = { error: 'FORBIDDEN' | 'BRANCH_NOT_FOUND' | 'INVALID_REQUEST' };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });

export function reportRoutes(sql: Sql) {
  const router = express.Router();
  async function read(req: Request, res: Response) {
    const actor: Employee = res.locals.actor;
    if (!canReadBranch(actor, actor.branchId)) return res.status(403).json({ error: 'FORBIDDEN' });
    const preview = req.params.report === undefined;
    const kind = preview ? undefined : z.enum(kinds).safeParse(req.params.report);
    if (kind && !kind.success) return res.status(404).json({ error: 'REPORT_NOT_FOUND' });
    if (preview && !selection.safeParse(req.query).success) return invalid(res);
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const { branchId, day, month, from, to, groupBy, q = '', lang, format } = parsed.data;
    const report = kind?.data;
    if (report && report !== 'sales' && groupBy) return invalid(res);
    if ((report === 'registers' || report === 'low-stock') && (day || month || from || to)) return invalid(res);
    const dates = period(parsed.data);
    if (!dates) return invalid(res);
    const scope = branchId ?? (isOperations(actor) ? 0 : actor.branchId);
    if (scope && !canReadBranch(actor, scope)) return res.status(403).json({ error: 'FORBIDDEN' });

    // Resolve every dashboard card against a single database snapshot.
    const results = await sql<Report | Failure>`SELECT branch_report(${actor.id}::int,${scope}::int,
        name,${dates.from}::date,${dates.to}::date,${groupBy ?? 'day'}::text,${q}::text,${Number(preview)}=1) AS data
      FROM unnest(string_to_array(${report ?? kinds.join(',')}::text,',')) AS name`;
    const sections = new Map<string, ReturnType<typeof describe>>();
    for (const result of results) {
      if ('error' in result) {
        const status = { FORBIDDEN: 403, BRANCH_NOT_FOUND: 404, INVALID_REQUEST: 400 };
        return res.status(status[result.error]).json(result);
      }
      sections.set(result.report, describe(result, lang));
    }
    if (!report) return res.json(Object.fromEntries(sections));
    const selected = sections.get(report);
    if (!selected) throw new Error('Missing report data');
    if (format === 'json') return res.json(selected);
    const content = format === 'pdf' ? await pdf(selected) : csv(selected);
    res.attachment(`branchflow-${report}-${lang}.${format}`);
    res.type(format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8');
    res.send(content);
  }
  router.get('/dashboard', read);
  router.get('/reports/:report', read);
  return router;
}
