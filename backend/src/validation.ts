import { z } from 'zod';

export const id = z.int().positive().max(2147483647);
export const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id);
export const reference = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/);
export const displayName = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
export const branchCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,20}$/);
export const newPassword = z.string().min(12).max(256);

// Accept ordinary JSON amounts or exact decimal strings up to NUMERIC(18,2).
export const amount = z.union([
  z.string(),
  z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 100).transform(String),
]).pipe(z.string().regex(/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/));
