import argon2 from 'argon2';
import { withTransaction, type Queryable } from '../database/pool.js';
import { config } from '../config/env.js';
import { HttpError, PG } from '../utils/httpError.js';
import * as userRepository from '../repositories/user.repository.js';
import type { PublicUser } from '../repositories/user.repository.js';
import { consumeToken, issueToken } from './token.service.js';
import { enqueue } from './notification.service.js';
import type { RegisterInput } from '../validators/auth.validator.js';

// ---------------------------------------------------------------------------
// SERVICE = business rules. Knows nothing about HTTP (no req/res): it takes
// plain values, decides, calls repositories, and throws HttpError when a rule
// says no. That's what makes it testable and reusable (jobs call services too).
// ---------------------------------------------------------------------------

/** Adds what the website needs to know about this server's rules for the user. */
export const withRules = <T extends { email_verified: boolean }>(user: T) => ({
  ...user,
  // Checkout is blocked until the email is confirmed (only if this server requires it)
  must_verify_email: config.REQUIRE_VERIFIED_EMAIL && !user.email_verified,
});

/** Queues the "confirm your email" message (in the caller's transaction). */
async function sendVerification(db: Queryable, user: { id: string; email: string; name: string }) {
  const token = await issueToken(db, user.id, 'verify_email');
  await enqueue(db, 'email', user.email, 'verify_email', {
    name: user.name,
    link: `${config.APP_URL}/verify-email?token=${token}`,
  });
}

/** New account + "confirm your email" message, in ONE transaction. 409 if the email is taken. */
export async function register(input: RegisterInput) {
  const passwordHash = await argon2.hash(input.password); // Argon2id, random salt, stored inside the hash
  try {
    const row = await withTransaction(async (db) => {
      const user = await userRepository.insertUser(db, {
        email: input.email,
        passwordHash,
        name: input.name,
        role: config.ADMIN_EMAILS.includes(input.email) ? 'admin' : 'customer',
      });
      await sendVerification(db, user);
      return user;
    });
    const { token_version, ...user } = row;
    return { user: withRules(user), tokenVersion: token_version };
  } catch (e: any) {
    if (e.code === PG.UNIQUE_VIOLATION) throw new HttpError(409, 'email_taken');
    throw e;
  }
}

/** Same answer whether the email or the password is wrong: don't reveal which accounts exist. */
export async function login(email: string, password: string) {
  const found = await userRepository.findByEmailWithPassword(email);
  if (!found || !(await argon2.verify(found.password_hash, password))) {
    throw new HttpError(401, 'invalid_credentials');
  }
  const { password_hash: _hash, token_version, ...user } = found;
  return { user: withRules(user), tokenVersion: token_version };
}

/** Every session on every device stops working. */
export function logoutEverywhere(userId: number) {
  return userRepository.bumpTokenVersion(userId);
}

export async function me(userId: number) {
  return withRules(await userRepository.findPublicById(userId));
}

/** No login needed: the link may be opened on another device. */
export async function verifyEmail(token: string) {
  const user: PublicUser = await withTransaction(async (db) => {
    const userId = await consumeToken(db, token, 'verify_email');
    if (!userId) throw new HttpError(400, 'invalid_or_expired_token');
    return userRepository.markEmailVerified(db, userId);
  });
  return withRules(user);
}

export async function resendVerification(userId: number) {
  await withTransaction(async (db) => {
    const user = await userRepository.lockForUpdate(db, userId);
    if (user.email_verified_at) throw new HttpError(409, 'already_verified');
    await sendVerification(db, user);
  });
}

/** Silent when the account doesn't exist, so the form can't reveal who has one. */
export async function forgotPassword(email: string) {
  await withTransaction(async (db) => {
    const user = await userRepository.findContactByEmail(db, email);
    if (!user) return;
    const token = await issueToken(db, user.id, 'reset_password');
    await enqueue(db, 'email', user.email, 'reset_password', {
      name: user.name,
      link: `${config.APP_URL}/reset-password?token=${token}`,
    });
  });
}

/** New password; every existing session (maybe the attacker's) is logged out. */
export async function resetPassword(token: string, password: string) {
  const passwordHash = await argon2.hash(password);
  await withTransaction(async (db) => {
    const userId = await consumeToken(db, token, 'reset_password');
    if (!userId) throw new HttpError(400, 'invalid_or_expired_token');
    await userRepository.resetPassword(db, userId, passwordHash);
  });
}
