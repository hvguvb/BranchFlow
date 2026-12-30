import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { disposableDatabase } from '../local/postgres.ts';
import { createApp } from '../src/app.ts';
import { bootstrap } from '../src/bootstrap.ts';

const db = disposableDatabase();
const http = request(createApp(db.sql, { secret: randomBytes(32).toString('hex'), secureCookies: false }));
const password = randomBytes(24).toString('hex');
const tokens = new Map<string,string>();
function read(path: string, name = 'ops') {
  return http.get('/api/' + path).auth(tokens.get(name)!, { type: 'bearer' });
}
const privateFields = /profit|netCost|cost of sales|الربح|تكلفة/i;

beforeAll(async () => {
  db.migrate();
  await bootstrap(db.sql, { name: 'Operations', branchName: 'Damascus', code: 'DAM', email: 'ops@example.com', password });
  for (const file of ['sample','returns']) db.execute(readFileSync(new URL('../local/' + file + '.sql', import.meta.url), 'utf8'));
  // Damascus sells at the first instant of February local time. Aleppo refunds
  // the second item at the end of that month. Its own January sale is separate.
  db.execute(`
    INSERT INTO "Register" ("branchId",name) VALUES (1,'Main');
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp")
      VALUES ('A','سماعات',1,9000,5000), ('B','=Cable, "USB"',1,1000,600);
    INSERT INTO "Stock" ("warehouseId","productId",available) VALUES (1,2,1),(1,3,1);
    SELECT checkout_sale(1,1,1,2,'DAM-A','[{"productId":2,"quantity":1,"discountSyp":"500"}]');
    SELECT checkout_sale(1,1,1,2,'DAM-B','[{"productId":3,"quantity":1,"discountSyp":"0"}]');
    UPDATE "Sale" SET "soldAt"='2026-01-31T21:00:00Z' WHERE id=2;
    UPDATE "Sale" SET "soldAt"='2026-02-01T21:00:00Z' WHERE id=3;
    SELECT request_return(4,2,2,'R1','DAM-B','[{"saleLineId":3,"quantity":1}]');
    SELECT inspect_return(3,2,1,'[{"saleLineId":3,"received":1,"condition":"SELLABLE"}]');
    SELECT review_return(2,2,1,'APPROVED');
    SELECT pay_return(5,2,1,1,'CASH');
    UPDATE "Refund" SET "paidAt"='2026-02-28T20:59:59Z';
    SELECT request_return(4,2,2,'OPEN','DAM-A','[{"saleLineId":2,"quantity":1}]');`);
  for (const name of ['ops','manager','warehouse','sales','accountant']) {
    const login = await http.post('/api/auth/login').set('X-BranchFlow','1')
      .send({ email: name + '@example.com', password }).expect(200);
    tokens.set(name, login.body.accessToken);
  }
}, 300_000);
afterAll(() => db.close());

it('uses the original selling branch, paid returns and Damascus calendar dates', async () => {
  const { body } = await read('dashboard?month=2026-02').expect(200);
  expect(body.sales.totals).toEqual({ grossSyp: '10000.00', discountSyp: '500.00', refundSyp: '1000.00',
    netSalesSyp: '8500.00', netCostSyp: '5000.00', profitSyp: '3500.00', soldUnits: 2, returnedUnits: 1, netUnits: 1 });
  expect(body.sales.rows.map((row: {period:string}) => row.period)).toEqual(['2026-02-01','2026-02-02','2026-02-28']);
  expect(body.sales.rows[2]).toMatchObject({ netSalesSyp: '-1000.00', profitSyp: '-400.00' });
  expect(body.branches.rows[0]).toMatchObject({ code: 'DAM', profitSyp: '3500.00' });
  expect(body.branches.rows[1]).toMatchObject({ code: 'ALP', profitSyp: '0.00' });
  expect(body.products.rows).toHaveLength(1);
  expect(body.products.rows[0]).toMatchObject({ sku: 'A', netUnits: 1, product: 'سماعات' });
  expect(body.registers.totals.balanceSyp).toBe('9500.00');
  expect(body['low-stock'].totals.alerts).toBe(3);
  expect(body.registers.from).toBeUndefined();
  expect((await read('reports/sales?day=2026-01-31').expect(200)).body.rows).toEqual([]);
  const custom = (await read('reports/sales?from=2026-01-01&to=2026-02-28&groupBy=month').expect(200)).body;
  expect(custom.rows).toHaveLength(2);
  expect(custom.totals.profitSyp).toBe('4100.00');
  expect((await read('reports/products?month=2026-02&branchId=1').expect(200)).body.rows).toHaveLength(2);
}, 90_000);

it('scopes rows, totals and labels before any output and denies unauthorized formats', async () => {
  const { body } = await read('dashboard?month=2026-01&lang=ar','manager').expect(200);
  expect(JSON.stringify(body)).not.toMatch(privateFields);
  for (const report of Object.values(body) as { branchId: number; rows: unknown[] }[]) {
    expect(report.branchId).toBe(2);
    expect(JSON.stringify(report.rows)).not.toContain('Damascus');
  }
  expect(body.branches.rows).toHaveLength(1);
  expect(body.branches.rows[0].code).toBe('ALP');
  expect(body.sales.branchId).toBe(2);
  expect(body.sales.totals.netSalesSyp).toBe('1000.00');
  expect(body.registers.totals.balanceSyp).toBe('0.00');
  expect(body['low-stock'].totals.alerts).toBe(1);
  expect(body.products.title).toBe('مبيعات المنتجات');
  for (const format of ['json','csv','pdf']) {
    await read('reports/branches?branchId=1&format=' + format,'manager').expect(403);
    await read('reports/products?format=' + format,'accountant').expect(403);
  }
  for (const role of ['warehouse','sales','accountant']) await read('dashboard',role).expect(403);
  await http.get('/api/reports/sales?format=csv').expect(401);
  await read('dashboard?branchId=999').expect(404);
  expect(await db.sql`SELECT branch_report(2,0,'sales','2026-01-01','2026-02-01','day','',false) AS data`)
    .toEqual([{ error: 'FORBIDDEN' }]);
}, 90_000);

it('uses identical search results and decimal totals in Arabic, English, CSV and PDF', async () => {
  const query = 'reports/products?month=2026-02&q=' + encodeURIComponent('سماعات');
  const ar = (await read(query + '&lang=ar').expect(200)).body;
  const en = (await read(query + '&lang=en').expect(200)).body;
  expect(ar.rows).toEqual(en.rows);
  expect(ar.rows).toHaveLength(1);
  expect(ar.totals).toEqual(en.totals);
  expect(ar.totals.netSalesSyp).toBe('8500.00');
  const arCsv = await read(query + '&lang=ar&format=csv').expect(200);
  expect(arCsv.text).toContain('إجمالي الربح (SYP)');
  expect(arCsv.text).toContain('سماعات');
  expect(arCsv.text.trim().split('\r\n')).toHaveLength(3);
  expect(arCsv.text).toContain(',8500.00,5000.00,3500.00');
  const csv = await read('reports/products?month=2026-02&format=csv').expect(200);
  expect(csv.text).toContain(`"'=Cable, ""USB"""`);
  const managerCsv = await read('reports/branches?month=2026-01&format=csv','manager').expect(200);
  expect(managerCsv.text).not.toMatch(privateFields);
  expect(managerCsv.text).not.toContain('Damascus');
  expect(managerCsv.text).toContain('Aleppo');
  for (const [path,role] of [[query + '&lang=ar','ops'],['reports/sales?month=2026-01','manager']]) {
    const response = await read(path + '&format=pdf',role).expect(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.headers['content-disposition']).toMatch(/attachment;.*\.pdf/);
    expect(response.body.subarray(0,5).toString()).toBe('%PDF-');
  }
}, 120_000);

it('validates time ranges and keeps current snapshots independent of historical periods', async () => {
  for (const query of ['day=2026-02-29','from=2026-01-10','month=2026-13','branchId=0',
    'from=2026-02-02&to=2026-02-01','day=2026-01-01&month=2026-01','lang=fr','profit=true']) {
    await read('reports/sales?' + query).expect(400);
  }
  await read('reports/registers?day=2026-01-01').expect(400);
  await read('reports/low-stock?month=2026-01').expect(400);
  await read('reports/products?format=html').expect(400);
  await read('reports/unknown').expect(404);
  expect((await read('reports/low-stock?q=Aleppo')).body.totals.alerts).toBe(1);
  expect((await read('reports/registers?q=Main')).body.totals.balanceSyp).toBe('9500.00');
  expect((await read('reports/branches?q=missing')).body.totals.profitSyp).toBe('0.00');
}, 90_000);

it('deducts each expense once per paying branch and limits adjusted profit to Operations', async () => {
  db.execute(`
    INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
      SELECT 1,'finance@example.com','Damascus accountant',"passwordHash" FROM "Employee" WHERE id=1;
    INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (6,'ACCOUNTANT');
    INSERT INTO "CashExpense" ("branchId","registerId","actorId",reference,category,note,"amountSyp","paidAt") VALUES
      (1,2,6,'E-1','RENT','Private memo',1200.10,'2026-01-31T21:00:00Z'),
      (1,2,6,'E-2','TRANSPORT','Delivery',50.25,'2026-02-28T20:59:59Z'),
      (2,1,5,'E-3','TRANSPORT','Van',24.50,'2026-02-01T10:00:00Z'),
      (2,1,5,'E-4','TRANSPORT','Delivery',15,'2026-02-05T10:00:00Z'),
      (2,1,5,'E-5','OTHER','Next month',40,'2026-02-28T21:00:00Z');`);
  const { body } = await read('dashboard?month=2026-02').expect(200);
  expect(body.expenses.totals).toEqual({ expenseCount: 4, expenseSyp: '1289.85' });
  expect(body.branches.totals).toMatchObject({
    netSalesSyp: '8500.00', profitSyp: '3500.00', expenseSyp: '1289.85', profitAfterExpensesSyp: '2210.15',
  });
  expect(body.branches.rows).toMatchObject([
    { code: 'DAM', expenseSyp: '1250.35', profitAfterExpensesSyp: '2249.65' },
    { code: 'ALP', expenseSyp: '39.50', profitAfterExpensesSyp: '-39.50' },
  ]);
  expect(body.sales.totals.profitSyp).toBe('3500.00');
  const path = 'reports/expenses?month=2026-02';
  const local = (await read(path + '&lang=ar','manager').expect(200)).body;
  expect(local.rows).toMatchObject([{ code: 'ALP', categoryLabel: 'نقل', expenseCount: 2, expenseSyp: '39.50' }]);
  expect(local.branch).toBe('Aleppo');
  expect(JSON.stringify(local.rows)).not.toMatch(/Damascus|Private memo|Van|profit|cost/i);
  expect(local.totals).toEqual({ expenseCount: 2, expenseSyp: '39.50' });
  const own = (await read('reports/branches?month=2026-02','manager').expect(200)).body;
  expect(own.totals.expenseSyp).toBe('39.50');
  expect(JSON.stringify(own)).not.toMatch(privateFields);
  expect((await read('reports/branches?month=2026-02&format=csv','manager')).text).not.toMatch(privateFields);
  const filtered = (await read(path + '&q=transport&lang=ar&format=csv').expect(200)).text;
  expect(filtered).toContain('نقل');
  expect(filtered).toContain('89.75');
  expect(filtered).not.toContain('1200.10');
  expect((await read('reports/expenses?day=2026-03-01')).body.totals.expenseSyp).toBe('40.00');
  expect((await read(path + '&branchId=1&q=other')).body.totals.expenseSyp).toBe('0.00');
  for (const format of ['json','csv','pdf']) {
    await read(path + '&branchId=1&format=' + format,'manager').expect(403);
    await read(path + '&format=' + format,'accountant').expect(403);
  }
  for (const kind of ['branches','expenses']) {
    const pdf = await read('reports/' + kind + '?month=2026-02&format=pdf&lang=ar').expect(200);
    expect(pdf.body.subarray(0,5).toString()).toBe('%PDF-');
  }
}, 120_000);
