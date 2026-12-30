import { ApiError } from './api'

export const expenseCategories = ['RENT','UTILITIES','TRANSPORT','SUPPLIES','MAINTENANCE','OTHER'] as const

export const digits = (value: string) => value.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16))

// Normalize the typed decimal as text to preserve NUMERIC(18,2) precision.
export function amount(value: string) {
  const normalized = digits(value.trim()).replace('٫', '.').replace(/^0+(?=\d)/, '')
  if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(normalized)) throw new ApiError(400, 'invalidAmount')
  const [whole, fraction = ''] = normalized.split('.')
  return whole + '.' + fraction.padEnd(2, '0')
}

// Only normalized nonnegative amounts enter the basket. Use integer hundredths
// because a single line can already exceed Number.MAX_SAFE_INTEGER.
export function hundredths(value: string) {
  return BigInt(amount(value).replace('.', ''))
}

export function decimal(value: bigint) {
  return String(value / 100n) + '.' + String(value % 100n).padStart(2, '0')
}
