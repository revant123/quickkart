import { z } from 'zod';

// GET /api/stores/:storeId/products?q=milk&category=dairy&limit=20&cursor=...
export const ProductQuery = z.object({
  q: z.string().trim().min(1).max(60).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});
export type ProductQueryInput = z.infer<typeof ProductQuery>;
