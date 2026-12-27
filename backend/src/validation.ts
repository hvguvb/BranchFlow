import { z } from 'zod';

export const id = z.int().positive().max(2147483647);
export const pathId = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id);
export const displayName = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
export const branchCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,20}$/);
export const newPassword = z.string().min(12).max(256);
