import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const categories = {
  RENT: ['Rent', 'إيجار'], UTILITIES: ['Utilities', 'خدمات وفواتير'],
  TRANSPORT: ['Transport', 'نقل'], SUPPLIES: ['Supplies', 'مستلزمات'],
  MAINTENANCE: ['Maintenance', 'صيانة'], OTHER: ['Other', 'أخرى'],
} as const;

const titles = {
  cash: ['Daily cash movements', 'حركة الصناديق اليومية'],
  expenses: ['Expenses by branch and category', 'المصاريف حسب الفرع والتصنيف'],
  sales: ['Sales over time', 'المبيعات حسب الفترة'],
  branches: ['Branch performance', 'أداء الفروع'],
  products: ['Product performance', 'مبيعات المنتجات'],
  'low-stock': ['Low stock', 'تنبيهات نقص المخزون'],
  registers: ['Cash registers', 'أرصدة الصناديق'],
};
const labels = {
  expenseCount: ['Payments','عدد الدفعات'], categoryLabel: ['Category','التصنيف'],
  profitAfterExpensesSyp: ['Profit after recorded expenses','الربح بعد المصاريف المسجّلة'],
  time: ['Time', 'الوقت'], reference: ['Invoice / payment', 'الفاتورة أو رقم الصرف'],
  cashInSyp: ['Receipts', 'المقبوضات'], cashOutSyp: ['Refunds paid', 'المرتجعات المصروفة'],
  supplierPaidSyp: ['Supplier payments', 'دفعات الموردين'],
  expenseSyp: ['Expenses','المصاريف'], description: ['Description','البيان'],
  netCashSyp: ['Net cash flow', 'صافي الحركة'],
  period: ['Period','الفترة'], code: ['Code','الرمز'], branch: ['Branch','الفرع'],
  product: ['Product','المنتج'], sku: ['SKU','رمز المنتج'], warehouse: ['Warehouse','المستودع'],
  register: ['Register','الصندوق'], available: ['Available','المتاح'], lowThreshold: ['Threshold','حد التنبيه'],
  openingSyp: ['Opening','الرصيد الافتتاحي'], balanceSyp: ['Balance','الرصيد الحالي'],
  soldUnits: ['Sold','المباع'], returnedUnits: ['Returned','المرتجع'], netUnits: ['Net units','صافي الوحدات'],
  grossSyp: ['Gross sales','إجمالي المبيعات'], discountSyp: ['Discounts','الخصومات'],
  refundSyp: ['Refunds','المبالغ المستردة'], netSalesSyp: ['Net sales','صافي المبيعات'],
  netCostSyp: ['Net cost of sales','صافي تكلفة المبيعات'], profitSyp: ['Gross profit','إجمالي الربح'],
};
type Key = keyof typeof labels;
type Row = Record<string, string | number>;
export type Report = {
  report: keyof typeof titles; branchId: number | null; branch: string | null;
  asOf: string; timeZone: string; currency: 'SYP'; q: string; from?: string; to?: string;
  groupBy?: 'day' | 'month'; rows: Row[]; totals: Row;
};
const dimensions: Record<Report['report'], Key[]> = {
  cash: ['time','register','reference','description'],
  expenses: ['code','branch','categoryLabel'],
  sales: ['period'], branches: ['code','branch'], products: ['sku','product'],
  'low-stock': ['branch','warehouse','sku','product'], registers: ['branch','register'],
};
const measures: Key[] = ['cashInSyp','cashOutSyp','soldUnits','returnedUnits','netUnits','grossSyp','discountSyp',
  'refundSyp','netSalesSyp','netCostSyp','profitSyp','expenseCount','expenseSyp','supplierPaidSyp','netCashSyp','profitAfterExpensesSyp',
  'available','lowThreshold','openingSyp','balanceSyp'];

export function describe(data: Report, lang: 'en' | 'ar') {
  const index = lang === 'ar' ? 1 : 0;
  if (data.report === 'expenses') {
    for (const row of data.rows) row.categoryLabel = categories[row.category as keyof typeof categories][index];
  }
  // Database totals are already authorized. An omitted metric gets no column,
  // including for empty reports where there is no first row to inspect.
  const keys = [...dimensions[data.report], ...measures.filter(key => Object.hasOwn(data.totals,key))];
  const columns = keys.map(key => ({
    key, label: labels[key][index] + (key.endsWith('Syp') ? ' (SYP)' : ''),
    numeric: measures.includes(key),
  }));
  return { ...data, title: titles[data.report][index], lang, columns };
}

type Table = ReturnType<typeof describe>;
function cells(report: Table) {
  const render = (row: Row) => report.columns.map(c => String(row[c.key] ?? ''));
  const total = render(report.totals);
  total[0] = report.lang === 'ar' ? 'المجموع' : 'Total';
  if (report.report === 'low-stock') total[0] += ' (' + report.totals.alerts + ')';
  return { rows: report.rows.map(render), total };
}

// Neutralize spreadsheet formulas in labels only. Negative amounts stay numeric.
function quote(value: string) {
  const text = /^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"','""') + '"';
}

export function csv(report: Table) {
  const { rows, total } = cells(report);
  const line = (values: string[]) => values.map((value,i) => report.columns[i]?.numeric ? value : quote(value)).join(',');
  return '\uFEFF' + [report.columns.map(c => quote(c.label)).join(','), ...rows.map(line), line(total)].join('\r\n') + '\r\n';
}

function pdfData(report: Table) {
  const ar = report.lang === 'ar';
  const { rows, total } = cells(report);
  const scope = report.branch ?? (ar ? 'كل الفروع' : 'All branches');
  const filters = [scope, report.from ? report.from + ' – ' + report.to : (ar ? 'الأرصدة الحالية' : 'Current snapshot')];
  if (report.groupBy) filters.push(report.groupBy === 'month' ? (ar ? 'شهري' : 'Monthly') : (ar ? 'يومي' : 'Daily'));
  if (report.q) {
    const category = report.q.toUpperCase() as keyof typeof categories;
    if (report.report === 'expenses' && Object.hasOwn(categories, category)) {
      filters.push(categories[category][ar ? 1 : 0]);
    } else {
      filters.push((ar ? 'بحث عن ' : 'Search for ') + report.q);
    }
  }
  const display = (values: string[]) => values.map((value,i) => {
    // Offer line breaks between thousands groups and inside unusually long
    // identifiers. Keep the exact digits in narrow landscape report columns.
    if (report.columns[i]?.numeric) {
      const grouped = value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return grouped.length > 9 ? grouped.replaceAll(',', ',\u200B') : grouped;
    }
    return value.replace(/[\p{L}\p{N}._-]{12,}/gu,
      word => word.replace(/(.{7})(?=.)/gu, '$1\u200B'));
  });
  return {
    title: report.title, lang: report.lang, filters, asOf: report.asOf,
    columns: report.columns, rows: rows.map(display), total: display(total),
  };
}

// The native compiler can crash during worker-thread teardown on Windows.
// Isolate it in a short-lived process and send only the authorized table on stdin.
export function pdf(report: Table): Promise<Buffer> {
  const script = fileURLToPath(new URL('./report-pdf.mjs',import.meta.url));
  return new Promise((resolve,reject) => {
    const child = execFile(process.execPath, [script], {
      windowsHide: true, encoding: 'buffer', timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
    }, (error, bytes) => {
      if (error) return reject(error);
      if (bytes.subarray(0,5).toString() !== '%PDF-') return reject(new Error('Invalid PDF'));
      resolve(bytes);
    });
    child.stdin?.once('error', reject);
    child.stdin?.end(JSON.stringify(pdfData(report)));
  });
}
