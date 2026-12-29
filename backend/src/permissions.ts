export const roles = [
  'OPERATIONS_MANAGER', 'BRANCH_MANAGER', 'WAREHOUSE_MANAGER',
  'ACCOUNTANT', 'SALES_STAFF', 'EMPLOYEE',
] as const;
export type Role = typeof roles[number];

export type Employee = {
  id: number;
  name: string;
  email: string;
  branchId: number;
  roles: Role[];
};

export const isOperations = (actor: Employee) => actor.roles.includes('OPERATIONS_MANAGER');

export const canReadBranch = (actor: Employee, id: number) =>
  isOperations(actor) || (actor.roles.includes('BRANCH_MANAGER') && actor.branchId === id);

export const canSell = (actor: Employee, id: number) =>
  isOperations(actor) || (actor.roles.includes('SALES_STAFF') && actor.branchId === id);

export const canReconcile = (actor: Employee, id: number) =>
  actor.roles.includes('ACCOUNTANT') && actor.branchId === id;

export const canReviewSales = (actor: Employee, id: number) =>
  canReadBranch(actor, id) || canReconcile(actor, id);

export const canTransfer = (actor: Employee, id: number) =>
  actor.branchId === id && actor.roles.includes('WAREHOUSE_MANAGER');

export function canReviewAdjustment(
  actor: Employee,
  request: { branchId: number; requestedById: number; requestedAs: Role },
) {
  if (actor.id === request.requestedById) return false;
  if (request.requestedAs === 'BRANCH_MANAGER') return isOperations(actor);
  return request.requestedAs === 'WAREHOUSE_MANAGER'
    && actor.roles.includes('BRANCH_MANAGER') && actor.branchId === request.branchId;
}
