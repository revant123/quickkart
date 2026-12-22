import type { RequestHandler } from 'express';

/** Any route nothing else answered: 404 as JSON (never Express's HTML page). */
export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'not_found' });
};
