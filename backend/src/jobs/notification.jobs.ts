import { config } from '../config/env.js';
import { drainOutbox } from '../services/notification.service.js';
import type { Job } from './jobRunner.js';

/** Sends emails and SMS waiting in the outbox, retrying failures with backoff. */
export const sendOutbox: Job = {
  name: 'send-notifications',
  everyMs: config.OUTBOX_POLL_MS,
  lockId: 7_320_002,
  async run() {
    const { sent, failed } = await drainOutbox();
    if (sent || failed) return `sent ${sent}, failed ${failed}`;
  },
};
