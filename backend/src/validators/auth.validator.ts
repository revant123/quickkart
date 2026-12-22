import { z } from 'zod';
import { Email, Password } from './common.validator.js';

export const RegisterBody = z.object({
  email: Email,
  password: Password,
  name: z.string().trim().min(1).max(80),
});
export type RegisterInput = z.infer<typeof RegisterBody>;

export const LoginBody = z.object({ email: Email, password: Password });

export const EmailBody = z.object({ email: Email });

const Token = z.string().min(20).max(100);
export const TokenBody = z.object({ token: Token });
export const ResetPasswordBody = z.object({ token: Token, password: Password });
