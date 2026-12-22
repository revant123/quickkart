import nodemailer from 'nodemailer';
import { config } from '../config/env.js';

// ---------------------------------------------------------------------------
// INTEGRATION = an outside service behind a small interface. The rest of the
// app only knows "a Mailer sends an OutgoingMail"; which one is used is decided
// here, from configuration:
//   RESEND_API_KEY set -> Resend's HTTPS API (Render's free plan blocks SMTP ports)
//   SMTP_URL set       -> any SMTP server (nodemailer)
//   neither            -> print to the log, so links can still be clicked locally
// ---------------------------------------------------------------------------

export type OutgoingMail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Stable per outbox row: lets the provider drop a duplicate if we retry after a timeout */
  idempotencyKey?: string;
};
export type Mailer = (mail: OutgoingMail) => Promise<void>;

/** Resend's REST API over HTTPS (port 443), for hosts that block SMTP ports. */
function resendMailer(apiKey: string): Mailer {
  return async (m) => {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(m.idempotencyKey ? { 'Idempotency-Key': m.idempotencyKey } : {}),
      },
      body: JSON.stringify({ from: config.MAIL_FROM, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
  };
}

function defaultMailer(): Mailer {
  if (config.RESEND_API_KEY) return resendMailer(config.RESEND_API_KEY);
  if (!config.SMTP_URL) {
    return async (m) => {
      console.log(`[mail] to ${m.to}: ${m.subject}\n${m.text}\n`);
    };
  }
  const transport = nodemailer.createTransport(config.SMTP_URL);
  return async (m) => {
    await transport.sendMail({ from: config.MAIL_FROM, ...m });
  };
}

let mailer: Mailer | null = null; // created on first use, so config changes (tests) apply

export function getMailer(): Mailer {
  mailer ??= defaultMailer();
  return mailer;
}

/** Tests replace the mailer to capture or fail messages. Returns the previous one. */
export function setMailer(m: Mailer | null): Mailer | null {
  const prev = mailer;
  mailer = m;
  return prev;
}
