import type { Request } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';

/** Escape user input before embedding it in a RegExp (literal search). */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const objectIdQuery = z.string().refine(isValidObjectId, 'معرّف غير صالح');
export const searchQuery = z.string().trim().max(200).optional();
export const dateQuery = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'تاريخ غير صالح')
  .optional();

export function paginationQuery(maxLimit = 100, defaultLimit = 20) {
  return {
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
  };
}

/**
 * Validate req.query against a strict zod schema. Unknown keys (including
 * operator-style keys like `status[$ne]`) and invalid values throw ZodError,
 * which the error handler maps to 400 VALIDATION_ERROR.
 */
export function parseQuery<T extends z.ZodRawShape>(req: Request, shape: T): z.infer<z.ZodObject<T>> {
  return z.strictObject(shape).parse(req.query);
}

/** Validate known query fields' types while allowing other known params handled elsewhere. */
export function parseQueryLoose<T extends z.ZodRawShape>(req: Request, shape: T): z.infer<z.ZodObject<T>> {
  return z.looseObject(shape).parse(req.query) as z.infer<z.ZodObject<T>>;
}
