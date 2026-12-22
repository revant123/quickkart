import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../database/pool.js';
import * as tokenRepository from '../repositories/token.repository.js';
import type { TokenPurpose } from '../repositories/token.repository.js';

// Single-use links for "confirm your email" and "reset your password".
// The link carries a random 256-bit token; the database keeps only its SHA-256
// hash, so someone who reads the database can't use the links. (A fast hash is
// fine here, unlike for passwords: the token is random, not guessable.)

export const TOKEN_LIFETIME: Record<TokenPurpose, string> = { verify_email: '24 hours', reset_password: '1 hour' };

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Creates a new token, cancelling any older unused one for the same purpose. */
export async function issueToken(db: Queryable, userId: number | string, purpose: TokenPurpose): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await tokenRepository.cancelUnused(db, userId, purpose);
  await tokenRepository.insert(db, userId, purpose, hash(token), TOKEN_LIFETIME[purpose]);
  return token;
}

/** Uses up a token: its user id, or null if it's unknown, expired or already used. */
export function consumeToken(db: Queryable, token: string, purpose: TokenPurpose) {
  return tokenRepository.consume(db, hash(token), purpose);
}
