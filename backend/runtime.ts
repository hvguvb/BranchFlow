import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { z } from 'zod';
import { createApp } from './src/app.ts';
import { bootstrap } from './src/bootstrap.ts';
import type { Sql } from './src/repository.ts';

function sqlFor(client: Pick<PrismaClient, '$queryRaw'>): Sql {
  return async <T>(parts: TemplateStringsArray, ...values: (string | number)[]) => {
    const rows = await client.$queryRaw<{ data: T }[]>(parts, ...values);
    return rows.map(row => row.data);
  };
}

async function main() {
  const connectionString = z.string().min(1).parse(process.env.DATABASE_URL);
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    if (process.argv[2] === 'bootstrap') {
      const id = await client.$transaction(async tx => {
        await tx.$executeRaw`LOCK TABLE "Employee" IN SHARE ROW EXCLUSIVE MODE`;
        return bootstrap(sqlFor(tx), {
          name: process.env.ADMIN_NAME, email: process.env.ADMIN_EMAIL,
          password: process.env.ADMIN_PASSWORD, code: process.env.BRANCH_CODE,
          branchName: process.env.BRANCH_NAME,
        });
      });
      console.log('Created operations manager', id);
      await client.$disconnect();
      return;
    }

    const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? 4000);
    const app = createApp(sqlFor(client), {
      secret: process.env.JWT_SECRET ?? '',
      secureCookies: process.env.NODE_ENV !== 'development',
    });
    await client.$queryRaw`SELECT id FROM "Session" LIMIT 1`;
    const server = app.listen(port, '127.0.0.1', () => {
      console.log('BranchFlow listening on http://127.0.0.1:' + port);
    });
    const stop = () => server.close(() => void client.$disconnect());
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (err) {
    await client.$disconnect();
    throw err;
  }
}

main().catch((err: unknown) => {
  if (err instanceof z.ZodError) {
    console.error('Check configuration fields', err.issues.map(issue => issue.path.join('.')));
  } else if (err instanceof Error && err.message === 'Already initialized') {
    console.error('Bootstrap stopped because employees already exist.');
  } else {
    console.error('Startup failed. Check database connectivity, migrations and JWT_SECRET.');
  }
  process.exitCode = 1;
});
