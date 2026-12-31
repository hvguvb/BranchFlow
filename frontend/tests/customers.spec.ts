import { expect, test } from '@playwright/test'
import { useDemo } from './demo'

const demo = useDemo('showcase')
const { login } = demo

test('credit checkout, customer directory and a cash collection with a lost response', async ({ page }, info) => {
  test.setTimeout(150000)
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  const dialog = page.getByRole('dialog')
  const submit = dialog.locator('button[type=submit]')
  const logout = async () => {
    await button('Sign out').click()
    await expect(page.locator('#email')).toBeVisible()
  }
  await login(page,'accountant')
  await button('Customers').click()
  await expect(page.locator('.customer-ledger .metric')).toContainText('100,000')
  await button('New customer').click()
  await dialog.getByLabel('Full name').fill('Test Customer')
  await dialog.getByLabel('Phone number').fill('٠٩٠٠٠٠٠٠١٢')
  await submit.click()
  await expect(page.getByText('+963900000012')).toBeVisible()
  await logout()
  await login(page,'sales')
  await expect(button('Customers')).toHaveCount(0)
  await button('Add to basket CHG-20').click()
  await page.getByLabel('Payment method').selectOption('credit')
  await page.getByRole('combobox',{name:'Customer',exact:true}).selectOption('3')
  await page.getByLabel('Down payment').fill('85000')
  await expect(button('Review sale')).toBeDisabled()
  await page.getByLabel('Down payment').fill('٢٠٠٠٠٫٢٥')
  await button('Review sale').click()
  await expect(dialog).toContainText('64,999.75')
  await submit.click()
  await expect(page.locator('.receipt')).toContainText('Credit invoice')
  await expect(page.locator('.receipt')).toContainText('64,999.75')
  await logout()
  await login(page,'accountant')
  await button('Customers').click()
  await page.getByLabel('Name, phone or invoice').fill('Test Customer')
  await expect(page.locator('.customer-ledger .metric')).toContainText('64,999.75')
  await page.screenshot({path:info.outputPath('ledger.png'),fullPage:true})
  await page.setViewportSize({width:375,height:812})
  await page.getByText('العربية').click()
  await expect(button('تسجيل تحصيل')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({path:info.outputPath('ledger-ar.png'),fullPage:true})
  await button('تسجيل تحصيل').click()
  await button('تحديد كامل المبلغ المتبقي').click()
  await dialog.getByRole('combobox').selectOption('1')
  await dialog.getByRole('checkbox').check()
  await page.route('**/customers/collections',async route => {
    expect((await route.fetch()).status()).toBe(201)
    await route.abort()
  },{times:1})
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('تعذّر تأكيد التحصيل')
  await submit.click()
  await expect(page.locator('.saved')).toContainText('64,999.75')
  await expect(page.locator('.credit-record')).toContainText('مسدّد بالكامل')
  await expect(page.locator('.credit-record details > div')).toHaveCount(1)
})

test('a credit return reduces debt without asking for a cash payout', async ({ page, request }) => {
  const api = '/api/branches/2/'
  const auth = async (role:string) => {
    const login = await request.post('/api/auth/login',{ headers:{'X-BranchFlow':'1'},
      data:{email:role+'@example.com',password:demo.password} })
    expect(login.ok()).toBeTruthy()
    return {Authorization:'Bearer '+(await login.json()).accessToken}
  }
  const headers = await auth('sales')
  const lookup = await request.get(api+'returns/lookup?invoiceNo=CR-1001',{headers})
  const saleLineId = (await lookup.json()).lines[0].saleLineId
  const ticket = await request.post(api+'returns',{headers,data:{reference:'RT-CREDIT',invoiceNo:'CR-1001',
    warehouseId:2,lines:[{saleLineId,quantity:1}]}})
  expect(ticket.status()).toBe(201)
  const path = api+'returns/'+(await ticket.json()).id
  expect((await request.patch(path+'/inspection',{headers:await auth('warehouse'),
    data:{lines:[{saleLineId,received:1,condition:'SELLABLE'}]}})).ok()).toBeTruthy()
  expect((await request.patch(path+'/review',{headers:await auth('manager'),data:{decision:'APPROVED'}})).ok()).toBeTruthy()
  await login(page,'accountant')
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  await button('Returns').click()
  await button('Settle credit return').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Cash to refund 0 SYP')
  await expect(dialog).toContainText('Returns applied to debt 85,000 SYP')
  await dialog.getByRole('combobox').selectOption('1')
  await dialog.getByRole('checkbox',{name:/without paying cash/}).check()
  await dialog.locator('button[type=submit]').click()
  await expect(page.locator('.saved')).toContainText('Return settled')
  await button('Branch accounts').click()
  await button('Customers').click()
  await page.getByLabel('Name, phone or invoice').fill('CR-1001')
  await expect(page.locator('.customer-ledger .metric')).toContainText('15,000')
})
