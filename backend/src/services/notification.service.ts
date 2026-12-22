import { config } from '../config/env.js';
import type { Queryable } from '../database/pool.js';
import * as outboxRepository from '../repositories/outbox.repository.js';
import { getMailer, type OutgoingMail } from '../integrations/mailer.js';
import { render, type Template, type TemplateData } from '../templates/notificationTemplates.js';

// ---------------------------------------------------------------------------
// The transactional outbox.
//
// Problem: "commit the order, then send the email" can fail in between (crash,
// SMTP down), and "send the email, then commit" can email about an order that
// then rolls back. Neither is acceptable.
//
// Fix: INSERT the message into the `outbox` table inside the SAME transaction
// as the change. It is saved if and only if the change commits. A background
// job (jobs/notification.jobs.ts) then sends pending messages and retries
// failures with backoff. Delivery is "at least once": after a crash mid-send,
// a message can go twice.
// ---------------------------------------------------------------------------

export async function enqueue<K extends Template>(
  db: Queryable,
  channel: 'email' | 'sms',
  recipient: string,
  template: K,
  data: TemplateData[K],
) {
  await outboxRepository.insert(db, channel, recipient, template, data);
}

/** Order events: email the customer, and text them for the ones worth a text. */
export type OrderEvent = 'order_placed' | 'order_out_for_delivery' | 'order_delivered' | 'order_cancelled' | 'payment_refunded';
const ALSO_SMS: OrderEvent[] = ['order_placed', 'order_out_for_delivery'];

export async function notifyOrder(
  db: Queryable,
  orderId: number | string,
  event: OrderEvent,
  extra: { reason?: 'customer' | 'store' | 'payment_expired'; refundPaise?: number | null } = {},
) {
  const o = await outboxRepository.findOrderForMessage(db, orderId);
  if (!o) return;
  const base = { name: o.name as string, orderId: String(o.id) };
  const data = {
    order_placed: { ...base, totalPaise: o.total_paise, slotStart: new Date(o.starts_at).toISOString(), storeName: o.store_name, paymentMethod: o.payment_method },
    order_out_for_delivery: { ...base, riderName: o.rider_name ?? 'Your rider', totalPaise: o.total_paise, cashDue: o.payment_method === 'cod' },
    order_delivered: { ...base, totalPaise: o.total_paise },
    order_cancelled: { ...base, refundPaise: extra.refundPaise ?? null, reason: extra.reason ?? 'customer' },
    payment_refunded: { ...base, amountPaise: extra.refundPaise ?? o.total_paise },
  }[event];
  await enqueue(db, 'email', o.email, event, data as never);
  if (ALSO_SMS.includes(event) && o.phone) await enqueue(db, 'sms', o.phone, event, data as never);
}

// ---- Sending ------------------------------------------------------------------

const MAX_ATTEMPTS = 8;
const BATCH = 20;
/** 30 s, 1 min, 2 min, 4 min... capped at 1 hour */
const backoffSeconds = (attempts: number) => Math.min(3600, 30 * 2 ** (attempts - 1));

/** Turns an outbox row into the email to send (SMS go to the inbox, clearly labelled). */
export function toMail(row: { id?: string | number; channel: string; recipient: string; template: Template; data: never }): OutgoingMail {
  const r = render(row.template, row.data);
  const mail: OutgoingMail =
    row.channel === 'sms'
      // No free SMS gateway: deliver the text to the inbox, clearly labelled
      ? { to: `${row.recipient}@${config.SMS_EMAIL_DOMAIN}`, subject: `SMS to +91 ${row.recipient}`, text: r.sms }
      : { to: row.recipient, subject: r.subject, text: r.text, html: r.html };
  if (row.id !== undefined) mail.idempotencyKey = `quickkart-outbox-${row.id}`;
  if (config.MAIL_REDIRECT_TO) {
    // Demo mode: everything to one inbox, saying who it was really for
    if (row.channel === 'email') mail.subject = `[for ${row.recipient}] ${mail.subject}`; // SMS subjects already say
    mail.to = config.MAIL_REDIRECT_TO;
  }
  return mail;
}

/** Sends up to one batch of due messages. Returns how many were sent and failed. */
export async function drainOutbox(): Promise<{ sent: number; failed: number }> {
  const rows = await outboxRepository.claimDue(BATCH);
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await getMailer()(toMail(row));
      await outboxRepository.markSent(row.id);
      sent++;
    } catch (e) {
      failed++;
      await outboxRepository.markFailed(row.id, {
        giveUp: row.attempts >= MAX_ATTEMPTS,
        error: String((e as Error).message),
        retryInSeconds: backoffSeconds(row.attempts),
      });
    }
  }
  return { sent, failed };
}
