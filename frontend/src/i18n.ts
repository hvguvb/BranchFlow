import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

const en = {
  total: 'Total', nextBatch: 'Next batch', previousBatch: 'Previous batch',
  today: 'Current balances and alerts', report: 'Report type',
  first: 'Every branch.', second: 'One workspace.',
  welcome: 'Welcome back', intro: 'Sign in to your BranchFlow account.',
  email: 'Email address', password: 'Password', enterPassword: 'Enter your password',
  show: 'Show password', hide: 'Hide password', forgot: 'Forgot password?',
  reset: 'Reset your password', contact: 'Contact your Branch Operations Manager to reset your password. After the reset, sign in with the new password.',
  close: 'Close', login: 'Sign in', loggingIn: 'Signing in…', logout: 'Sign out',
  invalid: 'Check your email address and password and try again.',
  rate: 'Too many attempts. Please wait a minute and try again.',
  error: 'Couldn’t load your data. Check your connection and try again.',
  logoutError: 'Sign-out failed. Check your connection and try again.',
  retry: 'Try again', loading: 'Loading…', light: 'Light mode', dark: 'Dark mode',
  online: 'System online', offline: 'API offline', checking: 'Checking connection…',
  overview: 'Overview', reports: 'Reports', profile: 'My profile', menu: 'Open menu',
  month: 'Month', branch: 'Branch', all: 'All branches', role: 'Role', branchId: 'Assigned branch ID',
  sales: 'Sales', branches: 'Branches', products: 'Products', registers: 'Registers',
  'low-stock': 'Low stock', live: 'Current snapshot', net: 'Net sales', profit: 'Gross profit',
  units: 'Net units sold', cash: 'Register balance', alerts: 'Low-stock alerts',
  trend: 'Daily net sales', top: 'Top products', empty: 'No records for this selection.',
  amount: 'SYP', download: 'Download', inventory: 'Inventory', catalog: 'Available products',
  refunds: 'Approved returns', sku: 'SKU', name: 'Product', warehouse: 'Warehouse',
  available: 'Available', damaged: 'Damaged', priceSyp: 'Price (SYP)', reference: 'Return',
  invoiceNo: 'Invoice', refundSyp: 'Refund (SYP)', next: 'Next', previous: 'Previous',
  OPERATIONS_MANAGER: 'Branch Operations Manager', BRANCH_MANAGER: 'Branch Manager',
  WAREHOUSE_MANAGER: 'Warehouse Manager', ACCOUNTANT: 'Accountant', SALES_STAFF: 'Sales Staff', EMPLOYEE: 'Employee',
}
const ar: Record<keyof typeof en, string> = {
  total: 'المجموع', nextBatch: 'المجموعة التالية', previousBatch: 'المجموعة السابقة',
  today: 'الأرصدة والتنبيهات الحالية', report: 'نوع التقرير',
  first: 'كل فروعك', second: 'في مكان واحد.',
  welcome: 'أهلاً بعودتك', intro: 'سجّل الدخول إلى حسابك في BranchFlow.',
  email: 'البريد الإلكتروني', password: 'كلمة المرور', enterPassword: 'أدخل كلمة المرور',
  show: 'إظهار كلمة المرور', hide: 'إخفاء كلمة المرور', forgot: 'نسيت كلمة المرور؟',
  reset: 'إعادة تعيين كلمة المرور', contact: 'تواصل مع مدير عمليات الفروع لإعادة تعيين كلمة المرور، ثم سجّل الدخول باستخدام كلمة المرور الجديدة.',
  close: 'إغلاق', login: 'تسجيل الدخول', loggingIn: 'جارٍ تسجيل الدخول…', logout: 'تسجيل الخروج',
  invalid: 'تحقّق من البريد الإلكتروني وكلمة المرور وحاول مجدداً.',
  rate: 'محاولات كثيرة. انتظر دقيقة ثم حاول مجدداً.',
  error: 'تعذّر تحميل البيانات. تحقّق من الاتصال وحاول مجدداً.',
  logoutError: 'تعذّر تسجيل الخروج. تحقّق من الاتصال وحاول مجدداً.',
  retry: 'إعادة المحاولة', loading: 'جارٍ التحميل…', light: 'الوضع الفاتح', dark: 'الوضع الداكن',
  online: 'النظام متصل', offline: 'الخادم غير متصل', checking: 'جارٍ التحقق من الاتصال…',
  overview: 'نظرة عامة', reports: 'التقارير', profile: 'حسابي', menu: 'فتح القائمة',
  month: 'الشهر', branch: 'الفرع', all: 'كل الفروع', role: 'الدور', branchId: 'رقم الفرع المعيّن',
  sales: 'المبيعات', branches: 'الفروع', products: 'المنتجات', registers: 'الصناديق',
  'low-stock': 'نقص المخزون', live: 'الوضع الحالي', net: 'صافي المبيعات', profit: 'إجمالي الربح',
  units: 'صافي الوحدات المباعة', cash: 'رصيد الصناديق', alerts: 'تنبيهات نقص المخزون',
  trend: 'صافي المبيعات اليومي', top: 'المنتجات الأكثر مبيعاً', empty: 'لا توجد سجلات لهذا الاختيار.',
  amount: 'ل.س', download: 'تنزيل', inventory: 'المخزون', catalog: 'المنتجات المتاحة',
  refunds: 'المرتجعات المعتمدة', sku: 'رمز المنتج', name: 'المنتج', warehouse: 'المستودع',
  available: 'المتاح', damaged: 'التالف', priceSyp: 'السعر (ل.س)', reference: 'المرتجع',
  invoiceNo: 'الفاتورة', refundSyp: 'المبلغ المسترد (ل.س)', next: 'التالي', previous: 'السابق',
  OPERATIONS_MANAGER: 'مدير عمليات الفروع', BRANCH_MANAGER: 'مدير الفرع', WAREHOUSE_MANAGER: 'مدير المستودع',
  ACCOUNTANT: 'محاسب', SALES_STAFF: 'موظف مبيعات', EMPLOYEE: 'موظف',
}

function setLanguage(language: string) {
  document.documentElement.lang = language
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr'
  localStorage.setItem('language', language)
}
i18n.on('languageChanged', setLanguage)
void i18n.use(initReactI18next).init({
  showSupportNotice: false,
  lng: localStorage.getItem('language') === 'ar' ? 'ar' : 'en',
  fallbackLng: 'en', resources: { en: { translation: en }, ar: { translation: ar } },
  interpolation: { escapeValue: false },
})
document.documentElement.dataset.theme = localStorage.getItem('theme') === 'dark' ? 'dark' : 'light'
