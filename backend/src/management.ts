import express, { type Response } from 'express';
import { z } from 'zod';
import { credentials, hashPassword } from './identity.ts';
import { branchCode, displayName, id, newPassword, pathId } from './validation.ts';
import { isOperations, roles } from './permissions.ts';
import type { Sql } from './repository.ts';

const branch = z.strictObject({ code: branchCode, name: displayName });
const branchEdit = branch.partial().extend({ archived: z.literal(false).optional() })
  .refine(data => Object.keys(data).length > 0);
const employee = credentials.extend({
  name: displayName,
  password: newPassword,
  roles: z.array(z.enum(roles)).min(1).max(roles.length)
    .refine(list => new Set(list).size === list.length),
});
const employeeEdit = employee.partial().extend({
  active: z.boolean().optional(),
  branchId: id.optional(),
}).refine(data => Object.keys(data).length > 0);

const statusCodes = {
  BRANCH_NOT_FOUND: 404, EMPLOYEE_NOT_FOUND: 404, BRANCH_ARCHIVED: 409,
  EMAIL_EXISTS: 409, BRANCH_CODE_EXISTS: 409, BRANCH_IN_USE: 409,
  SELF_ACCESS_CHANGE: 403, FORBIDDEN: 403,
};
type Result = { id: number } | { error: keyof typeof statusCodes };

function send(res: Response, result: Result | undefined, status: number) {
  if (!result) throw new Error('Missing management result');
  if ('error' in result) return res.status(statusCodes[result.error]).json(result);
  return status === 204 ? res.sendStatus(204) : res.status(status).json(result);
}

export function managementRoutes(sql: Sql) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return next('router');
    if (!isOperations(res.locals.actor)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
  });
  router.use(express.json({ limit: '8kb' }));
  for (const param of ['id', 'employeeId']) {
    router.param(param, (_req, res, next, value) => {
      const parsed = pathId.safeParse(value);
      if (!parsed.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
      res.locals[param] = parsed.data;
      next();
    });
  }

  async function saveBranch(res: Response, changes: object, status: number) {
    const [result] = await sql<Result>`SELECT manage_branch(
      ${res.locals.actor.id}::int, nullif(${res.locals.id ?? 0}::int, 0), ${JSON.stringify(changes)}::jsonb) AS data`;
    return send(res, result, status);
  }

  router.post('/', (req, res) => {
    const body = branch.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    return saveBranch(res, body.data, 201);
  });
  router.patch('/:id', (req, res) => {
    const body = branchEdit.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    return saveBranch(res, body.data, 200);
  });
  router.delete('/:id', (_req, res) => saveBranch(res, { archived: true }, 204));

  async function saveEmployee(res: Response, input: z.infer<typeof employeeEdit>, status: number) {
    const { password, ...fields } = input;
    const changes = password ? { ...fields, passwordHash: await hashPassword(password) } : fields;
    const [result] = await sql<Result>`SELECT manage_employee(
      ${res.locals.actor.id}::int, ${res.locals.id}::int,
      nullif(${res.locals.employeeId ?? 0}::int, 0), ${JSON.stringify(changes)}::jsonb) AS data`;
    return send(res, result, status);
  }

  router.post('/:id/staff', (req, res) => {
    const body = employee.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    return saveEmployee(res, body.data, 201);
  });
  router.patch('/:id/staff/:employeeId', (req, res) => {
    const body = employeeEdit.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'INVALID_REQUEST' });
    return saveEmployee(res, body.data, 200);
  });
  router.delete('/:id/staff/:employeeId', (_req, res) => saveEmployee(res, { active: false }, 204));
  return router;
}
