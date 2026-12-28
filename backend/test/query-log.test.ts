import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { logQueries, trackRequest } from '../src/database/queryLog.js';

let pool: pg.Pool;
let lines: string[];

const newPool = (mode: 'all' | 'slow', max = 2) => {
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max });
  logQueries(pool, mode);
};

/** An app whose every URL runs `handler`, tracked like the real one. */
const appRunning = (handler: (path: string) => Promise<unknown>) =>
  express()
    .use(trackRequest)
    .use(async (req, res) => {
      await handler(req.path).catch(() => {});
      res.end();
    });

beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line) => void lines.push(line));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await pool.end();
});

describe('query log', () => {
  it('logs time, rows, request and SQL, but no values or ?query part', async () => {
    newPool('all');
    await request(appRunning(() => pool.query('SELECT $1::text\n   AS email', ['secret@example.com'])))
      .get('/api/things?token=abc');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[query\] \d+\.\d ms \| 1 rows \| GET \/api\/things \| SELECT \$1::text AS email$/);
  });

  it('logs queries inside a transaction', async () => {
    newPool('all');
    await request(appRunning(async () => {
      const client = await pool.connect();
      await client.query('BEGIN');
      await client.query('SELECT 1');
      await client.query('COMMIT');
      client.release();
    })).post('/tx');
    expect(lines.map((l) => l.split(' | ').slice(2).join(' '))).toEqual([
      'POST /tx BEGIN', 'POST /tx SELECT 1', 'POST /tx COMMIT',
    ]);
  });

  it('names the right request when queries wait for a busy pool', async () => {
    newPool('all', 1);
    const server = appRunning((path) => pool.query(`SELECT pg_sleep(0.02) AS "${path}"`)).listen(0);
    const paths = ['/a', '/b', '/c', '/d'];
    await Promise.all(paths.map((p) => request(server).get(p)));
    server.close();
    expect(lines).toHaveLength(4);
    for (const p of paths) expect(lines.find((l) => l.includes(`"${p}"`))).toContain(`GET ${p} |`);
  });

  it('a failed query logs its error code, not the value, and still throws', async () => {
    newPool('slow');
    await expect(pool.query('SELECT $1::int', ['secret'])).rejects.toThrow(/secret/);
    const client = await pool.connect();
    await expect(client.query('SELECT $1::int', ['secret'])).rejects.toThrow(/secret/);
    client.release();
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).toContain('FAILED 22P02 | background | SELECT $1::int');
      expect(l).not.toContain('secret');
    }
  });

  it('background jobs and health checks are silent unless slow', async () => {
    newPool('all');
    await pool.query('SELECT 1');
    await request(appRunning(() => pool.query('SELECT 1'))).get('/api/health');
    expect(lines).toEqual([]);
    await pool.query('SELECT pg_sleep(0.21)');
    expect(lines).toHaveLength(1);
  });

  it("'slow' skips fast queries and logs slow ones", async () => {
    newPool('slow');
    await request(appRunning(async () => {
      await pool.query('SELECT 1');
      await pool.query('SELECT pg_sleep(0.21)');
    })).get('/x');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('GET /x | SELECT pg_sleep(0.21)');
  });
});
