import { z } from 'zod';
import { Id, Pincode, nonEmpty } from './common.validator.js';

// ---- Inventory ---------------------------------------------------------------

export const InventoryParams = z.object({ storeId: Id, productId: Id });

export const InventoryQuery = z.object({
  q: z.string().trim().min(1).max(60).optional(),
  lowStockBelow: z.coerce.number().int().min(1).max(10000).optional(),
  afterId: z.coerce.number().int().min(0).default(0), // keyset pagination by product id
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const InventoryPatchBody = nonEmpty(
  z.object({
    pricePaise: z.number().int().positive().max(10_000_000).optional(),
    isListed: z.boolean().optional(),
    // RELATIVE change ("24 arrived" = +24, "3 damaged" = -3), never an absolute value.
    // Setting "stock = 30" from a screen opened 5 minutes ago would erase sales made
    // since then: the lost-update bug again, caused by a human this time.
    adjustStockBy: z.number().int().min(-100_000).max(100_000).optional(),
  }),
);

// ---- Delivery slots ----------------------------------------------------------

export const NewSlotBody = z.object({
  startsAt: z.coerce.date(),
  durationMinutes: z.number().int().min(10).max(240).default(30),
  capacity: z.number().int().min(1).max(1000),
});

// ---- Orders ------------------------------------------------------------------

export const ORDER_STATUSES = ['PENDING_PAYMENT', 'PLACED', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const;

export const AdminOrdersQuery = z.object({
  storeId: z.coerce.number().int().positive().optional(),
  status: z.enum(ORDER_STATUSES).optional(),
});

export const OrderStatusBody = z.object({ status: z.enum(['PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']) });

// ---- Reports -----------------------------------------------------------------

export const SalesQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const TopProductsQuery = z.object({
  storeId: z.coerce.number().int().positive(),
  days: z.coerce.number().int().min(1).max(365).default(7),
});

export const SlotsReportQuery = z.object({ storeId: z.coerce.number().int().positive() });

// ---- Stores ------------------------------------------------------------------

export const NewStoreBody = z.object({
  name: z.string().trim().min(3).max(60),
  pincode: Pincode,
  address: z.string().trim().max(120).optional(),
  // Exact location (e.g. from the admin's phone). Without it, the pincode's centre is used.
  lat: z.number().min(6).max(37.5).optional(),
  lng: z.number().min(68).max(97.5).optional(),
  radiusKm: z.number().min(1).max(30).default(7),
});
export type NewStoreInput = z.infer<typeof NewStoreBody>;

export const StorePatchBody = nonEmpty(
  z.object({
    name: z.string().trim().min(3).max(60).optional(),
    address: z.string().trim().max(120).optional(),
    radiusKm: z.number().min(1).max(30).optional(),
    // Closing a store hides it from customers; its orders and data stay.
    isActive: z.boolean().optional(),
  }),
);

// ---- Riders ------------------------------------------------------------------

export const NewRiderBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  storeId: z.number().int().positive(),
});
