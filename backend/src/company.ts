import express from 'express';
import { z } from 'zod';
import { isOperations } from './permissions.ts';
import type { Sql } from './repository.ts';
import { displayName, id } from './validation.ts';

const field = (length: number) => z.string().trim().max(length).regex(/^[^\p{Cc}]*$/u);
const settings = z.strictObject({
  id, name: displayName, address: field(180), footer: field(240),
  phone: field(32).refine(value => !value || /^[+\p{Nd} ().-]+$/u.test(value) && /\p{Nd}/u.test(value)),
  accent: z.enum(['#077759','#235198','#7A3D75','#90451B']),
  showSeller: z.boolean(),
});

export function companyRoutes(sql: Sql) {
  const router = express.Router();
  router.use((_req, res, next) => {
    if (!isOperations(res.locals.actor)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
  });
  router.get('/', async (_req, res) => {
    const [current] = await sql`SELECT to_jsonb(c) AS data FROM "CompanySettings" c ORDER BY id DESC LIMIT 1`;
    res.json(current);
  });
  router.patch('/', express.json({ limit: '8kb' }), async (req, res) => {
    const body = settings.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    const { id: expected, ...values } = body.data;
    const [result] = await sql<{ error?: string }>`SELECT change_company(
      ${res.locals.actor.id}::int, ${expected}::int, ${JSON.stringify(values)}::jsonb) AS data`;
    if (!result) throw new Error('Missing company settings');
    if (result.error) return res.status(result.error === 'FORBIDDEN' ? 403 : 409).json(result);
    res.json(result);
  });
  return router;
}
