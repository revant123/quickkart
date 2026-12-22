export type Role = 'customer' | 'admin' | 'rider';

/** Who is making the request. Set on req.user by the authenticate middleware. */
export type SessionUser = { id: number; role: Role; storeId: number | null; emailVerified: boolean };
