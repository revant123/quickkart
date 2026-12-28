import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type pg from 'pg';

// ---------------------------------------------------------------------------
// SQL query log: one line per query, with its time, row count and the request
// that ran it. Turned on with QUERY_LOG (see config/env.ts).
//
// Parameter values are NEVER logged, only $1, $2...: they include emails and
// password hashes. For the same reason a failure logs PostgreSQL's error code,
// not its message (which can quote a value), and URLs lose their ?query part.
// ---------------------------------------------------------------------------

const SLOW_MS = 200;
const MAX_SQL_LENGTH = 300; // the sample-data script is one enormous "query"

const currentRequest = new AsyncLocalStorage<string>();

/** Remembers which request is running, for every query made while handling it. */
export const trackRequest: RequestHandler = (req, _res, next) => {
  // Render polls the health check all day: treat it like a background job
  if (req.path === '/api/health') return next();
  currentRequest.run(`${req.method} ${req.path}`, next);
};

/**
 * Logs every query that goes through `pool`, including those in transactions.
 *   'all'  - every query made by a request; background work only if slow or failed
 *   'slow' - only slow or failed queries
 */
export function logQueries(pool: pg.Pool, mode: 'all' | 'slow') {
  // When every connection is busy, pool.query() waits, and is resumed by whichever
  // request frees one. bind() keeps the query under the request that asked for it.
  const connect = pool.connect.bind(pool) as (cb?: (...args: any[]) => void) => any;
  pool.connect = ((cb?: (...args: any[]) => void) => connect(cb && AsyncResource.bind(cb))) as typeof pool.connect;

  // Emitted once per new connection, before its first query
  pool.on('connect', (client) => {
    const query = client.query.bind(client) as (...args: any[]) => any;

    client.query = ((...args: any[]) => {
      const request = currentRequest.getStore();
      const start = performance.now();
      const done = (err: { code?: string } | null | undefined, result?: pg.QueryResult) => {
        const ms = performance.now() - start;
        if (!err && ms < SLOW_MS && (mode === 'slow' || !request)) return;
        const outcome = err ? `FAILED ${err.code ?? 'no code'}` : `${result?.rowCount ?? 0} rows`;
        const text: string = typeof args[0] === 'string' ? args[0] : args[0].text;
        const sql = text.slice(0, MAX_SQL_LENGTH * 4).replace(/\s+/g, ' ').trim().slice(0, MAX_SQL_LENGTH);
        console.log(`[query] ${ms.toFixed(1)} ms | ${outcome} | ${request ?? 'background'} | ${sql}`);
      };

      // pool.query() passes a callback; code inside a transaction awaits a promise
      const cb = args.at(-1);
      if (typeof cb === 'function') {
        return query(...args.slice(0, -1), (err: any, result: any) => {
          done(err, result);
          cb(err, result);
        });
      }
      const running = query(...args);
      running.then((result: pg.QueryResult) => done(null, result), done);
      return running;
    }) as typeof client.query;
  });
}
