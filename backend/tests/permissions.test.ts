import { expect, it } from 'vitest';
import { canReviewAdjustment, type Employee } from '../src/permissions.ts';

it('requires the assigned reviewer and blocks multi-role self approval', () => {
  const actor: Employee = { id: 2, email: 'manager@example.com', name: 'Manager', branchId: 1, roles: ['BRANCH_MANAGER'] };
  const request = { branchId: 1, requestedById: 3, requestedAs: 'WAREHOUSE_MANAGER' } as const;
  expect(canReviewAdjustment(actor, request)).toBe(true);
  expect(canReviewAdjustment(actor, { ...request, branchId: 2 })).toBe(false);
  const fromManager = { ...request, requestedAs: 'BRANCH_MANAGER' } as const;
  expect(canReviewAdjustment(actor, fromManager)).toBe(false);
  actor.roles.push('OPERATIONS_MANAGER');
  expect(canReviewAdjustment(actor, { ...fromManager, branchId: 2 })).toBe(true);
  expect(canReviewAdjustment(actor, { ...request, requestedById: actor.id })).toBe(false);
});
