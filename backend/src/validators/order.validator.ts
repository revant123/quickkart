import { z } from 'zod';

// POST /api/orders. Any other field the client sends (e.g. a fake "price") is
// stripped by Zod: prices always come from the database.
export const CheckoutBody = z
  .object({
    storeId: z.number().int().positive(),
    slotId: z.number().int().positive(),
    // A saved address (checked against the store's delivery area)...
    addressId: z.number().int().positive().optional(),
    // ...or, for API clients and the load tests, free text with no area check
    address: z.string().trim().min(5).max(300).optional(),
    // cod: pay the rider in cash · online: pay now (order waits in PENDING_PAYMENT)
    paymentMethod: z.enum(['cod', 'online']).default('cod'),
    items: z
      .array(
        z.object({
          productId: z.number().int().positive(),
          quantity: z.number().int().min(1).max(20),
        }),
      )
      .min(1)
      .max(50),
  })
  .refine((b) => b.addressId !== undefined || b.address !== undefined, {
    message: 'addressId or address is required',
    path: ['addressId'],
  });
export type CheckoutInput = z.infer<typeof CheckoutBody>;

// POST /api/orders/:id/payment/verify (what Razorpay's window returned)
export const VerifyPaymentBody = z.object({
  razorpay_order_id: z.string().max(100).optional(),
  razorpay_payment_id: z.string().min(1).max(100),
  razorpay_signature: z.string().min(1).max(200),
});

// POST /api/payments/fake/pay (built-in test gateway only)
export const FakePayBody = z.object({
  providerOrderId: z.string().min(1).max(100),
  outcome: z.enum(['success', 'failure']),
});
