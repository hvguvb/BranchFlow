import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { isOperations } from './permissions.ts';
import type { Sql } from './repository.ts';
import { displayName, id, pathId } from './validation.ts';

const sku = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/);
// Accept ordinary JSON prices or exact decimal strings up to NUMERIC(18,2).
const amount = z.union([
  z.string(),
  z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 100).transform(String),
]).pipe(z.string().regex(/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/));
const product = z.strictObject({
  sku, name: displayName, categoryId: id, priceSyp: amount, costSyp: amount,
  supplierIds: z.array(id).max(100).refine(values => values.length === new Set(values).size).optional(),
});
const edit = product.partial().extend({ active: z.literal(true).optional() })
  .refine(body => Object.keys(body).length > 0);
const filters = z.strictObject({
  archived: z.enum(['true','false']).default('false'),
  categoryId: pathId.optional(), supplierId: pathId.optional(),
  q: z.string().trim().max(120).regex(/^[^\p{Cc}]*$/u).default(''),
});

const statusCodes = {
  FORBIDDEN: 403, PRODUCT_NOT_FOUND: 404, SKU_EXISTS: 409, PRODUCT_ARCHIVED: 409,
  PRODUCT_IN_USE: 409, CATEGORY_UNAVAILABLE: 409, SUPPLIER_UNAVAILABLE: 409,
};
type Result = { id: number } | { error: keyof typeof statusCodes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });

export function productRoutes(sql: Sql) {
  const router = express.Router();
  router.use((_req, res, next) => {
    if (!isOperations(res.locals.actor)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
  });
  router.use(express.json({ limit: '8kb' }));
  router.param('productId', (_req, res, next, value) => {
    const parsed = pathId.safeParse(value);
    if (!parsed.success) return invalid(res);
    res.locals.productId = parsed.data;
    next();
  });

  async function read(req: Request, res: Response) {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const { archived, q, categoryId = 0, supplierId = 0 } = parsed.data;
    const target = res.locals.productId ?? 0;
    const rows = await sql`SELECT product_record(p) AS data FROM "Product" p
      WHERE p.active = (${Number(archived === 'false')} = 1)
        AND (${target}=0 OR p.id=${target})
        AND (${categoryId}=0 OR p."categoryId"=${categoryId})
        AND (${supplierId}=0 OR EXISTS (SELECT FROM "ProductSupplier" link
             WHERE link."productId"=p.id AND link."supplierId"=${supplierId}))
        AND (strpos(lower(p.name),lower(${q}::text))>0 OR strpos(lower(p.sku),lower(${q}::text))>0)
      ORDER BY p.name, p.id`;
    if (!target) return res.json(rows);
    if (!rows.length) return res.status(404).json({ error: 'PRODUCT_NOT_FOUND' });
    return res.json(rows[0]);
  }

  async function save(res: Response, changes: object, status: number) {
    const [result] = await sql<Result>`SELECT save_product(${res.locals.actor.id}::int,
      nullif(${res.locals.productId ?? 0}::int,0), ${JSON.stringify(changes)}::jsonb) AS data`;
    if (!result) throw new Error('Missing product result');
    if ('error' in result) return res.status(statusCodes[result.error]).json(result);
    return status === 204 ? res.sendStatus(204) : res.status(status).json(result);
  }

  router.get('/', read);
  router.get('/:productId', read);
  router.post('/', (req, res) => {
    const body = product.safeParse(req.body);
    return body.success ? save(res, body.data, 201) : invalid(res);
  });
  router.patch('/:productId', (req, res) => {
    const body = edit.safeParse(req.body);
    return body.success ? save(res, body.data, 200) : invalid(res);
  });
  router.delete('/:productId', (_req, res) => save(res, { active: false }, 204));
  return router;
}
