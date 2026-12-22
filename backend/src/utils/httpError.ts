/**
 * Throw this from any layer (service, repository helper, middleware) to send a
 * specific HTTP status + error code. The error handler middleware turns it into
 * the JSON response `{ error: code, details }`.
 */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    public details?: unknown,
  ) {
    super(code);
  }
}

/** PostgreSQL error codes the services translate into friendly HTTP errors. */
export const PG = {
  UNIQUE_VIOLATION: '23505',
  CHECK_VIOLATION: '23514',
} as const;
