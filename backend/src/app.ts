import { companyRoutes } from './company.ts';
import { notifications } from './notifications.ts';
import { parseCookie } from 'cookie';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import { accessSeconds, accessTokens, credentials, digest, newRefreshToken, passwordMatches } from './identity.ts';
import { canReadBranch, isOperations, type Employee } from './permissions.ts';
import { repository, type Session, type Sql } from './repository.ts';
import { managementRoutes } from './management.ts';
import { inventoryRoutes } from './inventory.ts';
import { productRoutes } from './products.ts';
import { stockRoutes } from './stock.ts';
import { salesRoutes } from './sales.ts';
import { returnRoutes } from './returns.ts';
import { payableRoutes } from './payables.ts';
import { purchaseRoutes } from './purchases.ts';
import { transferRoutes } from './transfers.ts';
import { reportRoutes } from './reports.ts';
import { auditRoutes } from './audit.ts';
import { pathId } from './validation.ts';

const period = z.strictObject({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
}).refine(({ from, to }) => Date.parse(from) < Date.parse(to));
const deny = (res: Response, status: number, error: string) => res.status(status).json({ error });
const unauthorized = (res: Response) => deny(res, 401, 'UNAUTHORIZED');
const invalid = (res: Response) => deny(res, 400, 'INVALID_REQUEST');
function refreshToken(req: Request, refreshCookie: string) {
  const value = parseCookie(req.headers.cookie ?? '')[refreshCookie];
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

export function createApp(sql: Sql, options: { secret: string; secureCookies: boolean; cookieName?: 'bf_demo_refresh' }) {
  const refreshCookie = options.cookieName ?? 'bf_refresh';
  const store = repository(sql);
  const jwt = accessTokens(options.secret);
  const cookie = { path: '/api/auth', sameSite: 'strict' as const, httpOnly: true, secure: options.secureCookies };
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet(), (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/', (_req, res) => res.json({
    service: 'BranchFlow API',
    status: 'ok',
    health: '/health',
    signIn: 'POST /api/auth/login',
  }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  const auth = express.Router();
  // Same-origin browser API. Never grant cross-origin preflights for cookie actions.
  auth.use((req, res, next) => {
    if (req.method === 'POST' && req.get('X-BranchFlow') !== '1') return deny(res, 403, 'FORBIDDEN');
    next();
  });
  async function issue(res: Response, session: Session | undefined, refresh: string) {
    if (!session) return unauthorized(res);
    const accessToken = await jwt.issue(session.employeeId, session.id);
    res.cookie(refreshCookie, refresh, { ...cookie, expires: new Date(session.expiresAt) });
    return res.json({ accessToken, tokenType: 'Bearer', expiresIn: accessSeconds });
  }

  const loginLimit = rateLimit({
    windowMs: 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'TOO_MANY_ATTEMPTS' },
  });
  auth.post('/login', loginLimit, express.json({ limit: '4kb' }), async (req, res) => {
    const body = credentials.safeParse(req.body);
    if (!body.success) return invalid(res);
    const user = await store.loginRecord(body.data.email);
    const matches = await passwordMatches(body.data.password, user?.passwordHash);
    if (!matches || !user) return unauthorized(res);
    const refresh = newRefreshToken();
    return issue(res, await store.startSession(user, digest(refresh)), refresh);
  });

  auth.post('/refresh', async (req, res) => {
    const old = refreshToken(req, refreshCookie);
    if (!old) return unauthorized(res);
    const refresh = newRefreshToken();
    return issue(res, await store.rotate(digest(old), digest(refresh)), refresh);
  });

  auth.post('/logout', async (req, res) => {
    const token = refreshToken(req, refreshCookie);
    if (token) await store.logout(digest(token));
    res.clearCookie(refreshCookie, cookie);
    res.sendStatus(204);
  });
  app.use('/api/auth', auth);

  const api = express.Router();
  api.use(async (req, res, next) => {
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (!token) return unauthorized(res);
    const claims = await jwt.verify(token).catch(() => null);
    if (!claims) return unauthorized(res);
    const actor = await store.employee(claims.sub, claims.sid);
    if (!actor) return unauthorized(res);
    res.locals.actor = actor;
    next();
  });
  api.get('/auth/me', (_req, res) => res.json(res.locals.actor));
  api.get('/notifications', async (req, res) => {
    if (Object.keys(req.query).length) return invalid(res);
    res.set('Cache-Control','no-store').json(await notifications(sql, res.locals.actor));
  });
  api.use('/company', companyRoutes(sql));
  api.use(reportRoutes(sql));
  api.use('/audit', auditRoutes(sql));
  api.use('/categories', inventoryRoutes(sql, 'Category'));
  api.use('/suppliers', inventoryRoutes(sql, 'Supplier'));
  api.use('/products', productRoutes(sql));
  // Stock counts have their own two-level approval policy, independent of staff management.
  api.use('/branches/:branchId/inventory', stockRoutes(sql));
  api.use('/branches/:branchId/sales', salesRoutes(sql));
  api.use('/branches/:branchId/returns', returnRoutes(sql));
  api.use('/branches/:branchId/payables', payableRoutes(sql));
  api.use('/branches/:branchId/purchases', purchaseRoutes(sql));
  api.use('/branches/:branchId/transfers', transferRoutes(sql));
  api.use('/branches', managementRoutes(sql));
  api.get('/branches', async (req, res) => {
    const actor: Employee = res.locals.actor;
    if (!canReadBranch(actor, actor.branchId)) return deny(res, 403, 'FORBIDDEN');
    const { archived } = req.query;
    if (archived !== undefined && archived !== 'true' && archived !== 'false') return invalid(res);
    if (archived === 'true' && !isOperations(actor)) return deny(res, 403, 'FORBIDDEN');
    res.json(await store.branches(isOperations(actor) ? undefined : actor.branchId, archived === 'true'));
  });

  api.use('/branches/:id', async (req, res, next) => {
    const id = pathId.safeParse(req.params.id);
    if (!id.success) return invalid(res);
    if (!canReadBranch(res.locals.actor, id.data)) return deny(res, 403, 'FORBIDDEN');
    const [branch] = await store.branches(id.data);
    if (!branch) return deny(res, 404, 'BRANCH_NOT_FOUND');
    res.locals.branchRecord = branch;
    res.locals.branch = id.data;
    next();
  });
  api.get('/branches/:id', (_req, res) => res.json(res.locals.branchRecord));
  api.use('/branches/:id/warehouses', inventoryRoutes(sql, 'Warehouse'));
  api.get('/branches/:id/staff', async (_req, res) => {
    res.json(await store.staff(res.locals.branch));
  });
  api.get('/branches/:id/staff/:employeeId', async (req, res) => {
    const employeeId = pathId.safeParse(req.params.employeeId);
    if (!employeeId.success) return invalid(res);
    const [employee] = await store.staff(res.locals.branch, employeeId.data);
    if (!employee) return deny(res, 404, 'EMPLOYEE_NOT_FOUND');
    res.json(employee);
  });
  api.get('/branches/:id/sales-summary', async (req, res) => {
    const dates = period.safeParse(req.query);
    if (!dates.success) return invalid(res);
    const { from, to } = dates.data;
    res.json(await store.summary(res.locals.branch, from, to, isOperations(res.locals.actor)));
  });

  app.use('/api', api);
  app.use((_req, res) => deny(res, 404, 'NOT_FOUND'));
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return deny(res, 413, 'PAYLOAD_TOO_LARGE');
    if (err.type === 'entity.parse.failed') return invalid(res);
    if (err.status === 415) return deny(res, 415, 'UNSUPPORTED_MEDIA_TYPE');
    return deny(res, 500, 'INTERNAL_ERROR');
  };
  app.use(errors);
  return app;
}
