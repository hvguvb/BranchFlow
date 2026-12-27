import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { isOperations } from './permissions.ts';
import type { Sql } from './repository.ts';
import { displayName, pathId } from './validation.ts';

type Kind = 'Warehouse' | 'Category' | 'Supplier';

const named = z.strictObject({ name: displayName });
const supplier = named.extend({
  phone: z.string().trim().max(32).regex(/^\+?[0-9() .-]+$/)
    .refine(value => value.replace(/\D/g, '').length >= 3).nullable().optional(),
});
const filters = z.strictObject({
  q: z.string().trim().max(120).regex(/^[^\p{Cc}]*$/u).default(''),
  archived: z.enum(['true', 'false']).default('false'),
});
const statusCodes = {
  FORBIDDEN: 403, INVALID_REQUEST: 400, NOT_FOUND: 404, BRANCH_NOT_FOUND: 404,
  ALREADY_ARCHIVED: 409, NAME_EXISTS: 409, WAREHOUSE_IN_USE: 409,
  CATEGORY_IN_USE: 409, SUPPLIER_IN_USE: 409,
};
type SaveResult = { id: number } | { error: keyof typeof statusCodes };
const invalid = (res: Response) => res.status(400).json({ error: 'INVALID_REQUEST' });
const forbidden = (res: Response) => res.status(403).json({ error: 'FORBIDDEN' });

export function inventoryRoutes(sql: Sql, kind: Kind) {
  const router = express.Router();
  const create = kind === 'Supplier' ? supplier : named;
  const edit = create.partial().extend({ archived: z.literal(false).optional() })
    .refine(data => Object.keys(data).length > 0);

  // The parent branch middleware has already authorized and resolved the warehouse's branch.
  router.use((req, res, next) => {
    const readWarehouse = kind === 'Warehouse' && res.locals.branch && ['GET', 'HEAD'].includes(req.method);
    if (!readWarehouse && !isOperations(res.locals.actor)) return forbidden(res);
    next();
  });
  router.use(express.json({ limit: '8kb' }));
  router.param('recordId', (_req, res, next, value) => {
    const id = pathId.safeParse(value);
    if (!id.success) return invalid(res);
    res.locals.recordId = id.data;
    next();
  });

  async function read(req: Request, res: Response) {
    const parsed = filters.safeParse(req.query);
    if (!parsed.success) return invalid(res);
    const { q, archived } = parsed.data;
    if (archived === 'true' && !isOperations(res.locals.actor)) return forbidden(res);
    const flag = Number(archived === 'true');
    const id = res.locals.recordId ?? 0;
    let rows: unknown[];
    switch (kind) {
      case 'Warehouse':
        rows = await sql`SELECT jsonb_build_object('id',id,'name',name,'branchId',"branchId",'archivedAt',"archivedAt") AS data
          FROM "Warehouse" WHERE "branchId"=${res.locals.branch} AND (${id}=0 OR id=${id})
          AND ("archivedAt" IS NOT NULL)=(${flag}=1) AND strpos(lower(name), lower(${q}::text)) > 0
          ORDER BY name, id`;
        break;
      case 'Category':
        rows = await sql`SELECT jsonb_build_object('id',id,'name',name,'archivedAt',"archivedAt") AS data
          FROM "Category" WHERE (${id}=0 OR id=${id}) AND ("archivedAt" IS NOT NULL)=(${flag}=1)
          AND strpos(lower(name), lower(${q}::text)) > 0 ORDER BY name, id`;
        break;
      case 'Supplier':
        rows = await sql`SELECT jsonb_build_object('id',id,'name',name,'phone',phone,'archivedAt',"archivedAt") AS data
          FROM "Supplier" WHERE (${id}=0 OR id=${id}) AND ("archivedAt" IS NOT NULL)=(${flag}=1)
          AND strpos(lower(name), lower(${q}::text)) > 0 ORDER BY name, id`;
        break;
    }
    if (!id) return res.json(rows);
    if (!rows.length) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.json(rows[0]);
  }

  async function save(res: Response, changes: object, status: number) {
    const branch = kind === 'Warehouse' ? res.locals.branch : 0;
    const [row] = await sql<SaveResult>`SELECT manage_inventory_record(
      ${res.locals.actor.id}::int, ${kind}::text, nullif(${branch}::int, 0),
      nullif(${res.locals.recordId ?? 0}::int, 0), ${JSON.stringify(changes)}::jsonb
    ) AS data`;
    if (!row) throw new Error('Missing inventory result');
    if ('error' in row) return res.status(statusCodes[row.error]).json(row);
    return status === 204 ? res.sendStatus(204) : res.status(status).json(row);
  }

  router.get('/', read);
  router.get('/:recordId', read);
  router.post('/', (req, res) => {
    const body = create.safeParse(req.body);
    if (!body.success) return invalid(res);
    return save(res, body.data, 201);
  });
  router.patch('/:recordId', (req, res) => {
    const body = edit.safeParse(req.body);
    if (!body.success) return invalid(res);
    return save(res, body.data, 200);
  });
  router.delete('/:recordId', (_req, res) => save(res, { archived: true }, 204));
  return router;
}
