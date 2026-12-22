import { z } from 'zod';
import { Pincode } from './common.validator.js';

// GET /api/stores/nearest?lat=30.74&lng=76.78  or  ?pincode=160017
export const NearestQuery = z.union([
  z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }),
  z.object({ pincode: Pincode }),
]);

export const PincodeParams = z.object({ pincode: Pincode });

export const AddressBody = z.object({
  label: z.string().trim().min(1).max(30).default('Home'),
  line1: z.string().trim().min(3).max(120),
  line2: z.string().trim().max(120).optional().transform((v) => v || null),
  city: z.string().trim().min(2).max(60),
  pincode: Pincode,
  // Accepts "98765 43210", "+91 9876543210"... and stores the 10 digits
  phone: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, '').replace(/^(\+91|0)/, ''))
    .pipe(z.string().regex(/^[6-9][0-9]{9}$/, 'a 10-digit mobile number')),
  // From the phone's GPS. Without it the pincode's centre point is used.
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  isDefault: z.boolean().optional(),
});
export type AddressInput = z.infer<typeof AddressBody>;

export const AddressPatchBody = AddressBody.partial();
export type AddressPatch = z.infer<typeof AddressPatchBody>;
