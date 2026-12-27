# BranchFlow

BranchFlow is a bilingual sales and inventory system for a company with multiple branches. The repository currently contains the [requirements](BranchFlow.md), [system design](docs/architecture.md), [Prisma model](prisma/schema.prisma), PostgreSQL migrations and database tests. The Express API and React client are planned.

## Run the database checks

The checks require Node.js and the PostgreSQL server tools. They create a disposable cluster, apply all migrations, run [the SQL scenarios](tests/constraints.sql) and remove the cluster. They never connect to the database in `DATABASE_URL`. No npm packages or Docker daemon are needed for this command.

In PowerShell, set `PG_BIN` to your PostgreSQL installation if the tools are outside your PATH.

```powershell
$env:PG_BIN = 'C:\Program Files\PostgreSQL\19\bin'
npm run test:db
```

The test covers a Damascus sale returned in Aleppo, the 3,500 SYP profit example, and rejected writes such as a second refund or an adjustment approved by its requester.

## Create a local development database

Use an empty database dedicated to BranchFlow. This setup uses Node.js 22.19, npm and Docker Compose. From the project root, copy the example once.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Set a unique password in both places in `.env`. Encode URL special characters in the connection string. Docker binds PostgreSQL to localhost on port 5433 to leave port 5432 available for other projects.

```powershell
docker compose up -d --wait db
npm install
npm run db:validate
npm run db:migrate
npm run db:generate
```

For an existing local PostgreSQL installation, create an empty `branchflow` database, set `DATABASE_URL` to its actual credentials and port, and skip the Docker command. Keep the SQL migrations as the deployment history. They include checks and a reporting view beyond the Prisma model.

## Explore in pgAdmin

For Docker, register a server with host `127.0.0.1`, port `5433`, database and username `branchflow`, and the password from `.env`. In Query Tool, inspect the tables and the reporting view.

```sql
SELECT table_name, table_type
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_type, table_name;
```

The development database starts empty. Test fixtures live only in the disposable cluster. To stop the Docker service and retain its data, run `docker compose down`.
