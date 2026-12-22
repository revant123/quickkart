import { pool, type Queryable } from '../database/pool.js';

// outbox: messages saved in the same transaction as the change they announce.

export async function insert(db: Queryable, channel: 'email' | 'sms', recipient: string, template: string, data: unknown) {
  await db.query('INSERT INTO outbox (channel, recipient, template, data) VALUES ($1, $2, $3, $4)', [
    channel, recipient, template, data,
  ]);
}

/** Everything an order email or SMS mentions. */
export async function findOrderForMessage(db: Queryable, orderId: number | string) {
  const { rows } = await db.query(
    `SELECT o.id, o.total_paise, o.payment_method, o.payment_status, o.phone, ds.starts_at,
            s.name AS store_name, u.email, u.name, r.name AS rider_name
       FROM orders o
       JOIN users u ON u.id = o.user_id
       JOIN stores s ON s.id = o.store_id
       JOIN delivery_slots ds ON ds.id = o.slot_id
       LEFT JOIN users r ON r.id = o.rider_id
      WHERE o.id = $1`,
    [orderId],
  );
  return rows[0];
}

export type OutboxRow = { id: string; channel: string; recipient: string; template: any; data: never; attempts: number };

/**
 * Claims a batch with a LEASE: pushes next_attempt_at 2 minutes ahead. If this
 * process dies mid-send, the lease runs out and the messages are retried.
 * SKIP LOCKED: two senders never claim the same row.
 */
export async function claimDue(batch: number): Promise<OutboxRow[]> {
  const { rows } = await pool.query(
    `UPDATE outbox SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
      WHERE id IN (SELECT id FROM outbox
                    WHERE status = 'pending' AND next_attempt_at <= now()
                    ORDER BY id LIMIT ${Number(batch)} FOR UPDATE SKIP LOCKED)
      RETURNING id, channel, recipient, template, data, attempts`,
  );
  return rows;
}

export async function markSent(id: string) {
  await pool.query(`UPDATE outbox SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`, [id]);
}

/** A failed send: retry after `retryInSeconds`, or give up for good. */
export async function markFailed(id: string, f: { giveUp: boolean; error: string; retryInSeconds: number }) {
  await pool.query(
    `UPDATE outbox SET status = $2, last_error = $3,
            next_attempt_at = now() + make_interval(secs => $4)
      WHERE id = $1`,
    [id, f.giveUp ? 'failed' : 'pending', f.error.slice(0, 500), f.retryInSeconds],
  );
}
