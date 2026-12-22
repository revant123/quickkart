import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';

// ---------------------------------------------------------------------------
// VALIDATION: checks the request against Zod schemas BEFORE the controller runs.
//
//   router.post('/register', validate({ body: RegisterBody }), authController.register)
//
// On failure Zod throws, and the error handler answers 400 validation_failed with
// the list of problems. On success the parsed (trimmed, coerced, defaulted) values
// replace the raw ones, and unknown fields are stripped, so a client can never
// slip in a field like "price" that the controller didn't ask for.
//
// Express 5 makes req.query read-only, so parsed query and params are stored on
// req.validated; controllers read them with the typed helpers below.
// ---------------------------------------------------------------------------

type Schemas = { params?: z.ZodType; query?: z.ZodType; body?: z.ZodType };

declare global {
  namespace Express {
    interface Request {
      validated?: { params?: unknown; query?: unknown };
    }
  }
}

export const validate =
  (schemas: Schemas): RequestHandler =>
  (req, _res, next) => {
    // Same order as the URL is read: path, then query string, then body
    const validated: NonNullable<Request['validated']> = {};
    if (schemas.params) validated.params = schemas.params.parse(req.params);
    if (schemas.query) validated.query = schemas.query.parse(req.query);
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
    req.validated = validated;
    next();
  };

/** The parsed path parameters (after validate({ params })). */
export const paramsOf = <S extends z.ZodType>(req: Request, _schema: S) => req.validated?.params as z.output<S>;
/** The parsed query string (after validate({ query })). */
export const queryOf = <S extends z.ZodType>(req: Request, _schema: S) => req.validated?.query as z.output<S>;
/** The parsed body (after validate({ body })). */
export const bodyOf = <S extends z.ZodType>(req: Request, _schema: S) => req.body as z.output<S>;
