import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import multer from 'multer';
import { HttpError } from '../utils/httpError.js';

/**
 * Central error handler: the LAST middleware in app.ts.
 * Express 5 forwards errors thrown in async handlers here automatically, so
 * controllers and services just `throw`, they never format error responses.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    // Thrown by the validate() middleware (or a schema parsed inside a service)
    res.status(400).json({ error: 'validation_failed', details: err.issues });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, details: err.details });
    return;
  }
  if (err instanceof multer.MulterError) {
    // e.g. LIMIT_FILE_SIZE: the upload is bigger than allowed
    const tooLarge = err.code === 'LIMIT_FILE_SIZE';
    res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'image_too_large' : 'bad_upload' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json' });
    return;
  }
  console.error(err); // unexpected: log the real error, hide details from the client
  res.status(500).json({ error: 'internal_error' });
};
