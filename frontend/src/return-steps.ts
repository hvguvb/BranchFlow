import type { Role } from './api'

const handlers = {
  NEW: 'SALES_STAFF', REQUESTED: 'WAREHOUSE_MANAGER', INSPECTED: 'BRANCH_MANAGER', APPROVED: 'ACCOUNTANT',
} as const
export type Step = keyof typeof handlers
export function returnSteps(roles: Role[]) {
  return (Object.keys(handlers) as Step[]).filter(step => roles.includes(handlers[step]))
}

export type Item = { saleLineId: number; sku: string; name: string }
export type RequestedLine = Item & { quantity: number }
export type InspectedLine = RequestedLine & { received: number; condition: 'SELLABLE' | 'DAMAGED'; refundSyp: string }
export type Ticket = {
  offsetSyp?: string; cashRefundSyp?: string
  id: number; reference: string; invoiceNo: string; warehouseId: number; requestedAt: string
} & ({ status: 'REQUESTED'; lines: RequestedLine[] } |
  { status: 'INSPECTED' | 'APPROVED'; lines: InspectedLine[]; refundSyp: string })
export type Choice = { id: number; name: string }
export type Outcome = {
  reference: string; message: string; paymentRef?: string; refundSyp?: string
}
export function newReference(prefix: 'RT' | 'PAY') {
  return prefix + '-' + crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()
}
