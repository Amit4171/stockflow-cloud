// Reusable Zod pieces: ObjectId, quantity, money, pagination, dates.

const { z } = require('zod');

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid id');

const hasMaxDecimals = (places) => (n) => Math.abs(Math.round(n * 10 ** places) - n * 10 ** places) < 1e-6;

const quantity = z.coerce
  .number({ error: 'Quantity must be a number' })
  .positive('Quantity must be greater than zero')
  .max(1e9)
  .refine(hasMaxDecimals(3), 'Quantity can have at most 3 decimal places');

const money = z.coerce.number().min(0, 'Amount cannot be negative').max(1e10).refine(hasMaxDecimals(4), 'Too many decimal places');

const booleanish = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());

const pagination = {
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};

const idParam = z.object({ id: objectId });

const optionalText = (max) => z.string().trim().max(max).optional();

const dateString = z.coerce.date();

module.exports = { z, objectId, quantity, money, booleanish, pagination, idParam, optionalText, dateString };
