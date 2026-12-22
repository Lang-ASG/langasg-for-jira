import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Identity } from '../scan';
import { CONFIRMATION_MS } from '../contracts';

export interface AdmissionWindow { start: number; end: number }
export function inWindow(window: AdmissionWindow | undefined, time: number) {
  return !window || (window.start <= time && time < window.end);
}

// An encrypted Forge environment variable, only needed for optional live voting.
// The signer is never shared with the bridge or stored alongside review data.
export function configured(key: string | undefined): key is string {
  return typeof key === 'string' && key.trim().length >= 32;
}

export function confirmations(key: string, now: () => number) {
  if (!configured(key)) throw new Error('Invalid confirmation configuration');
  function mac(identity: Identity, revision: string, round: string | undefined, at: number) {
    return createHmac('sha256', key).update(JSON.stringify([
      'langasg/confirm/v1', identity.installation, identity.viewer, revision, round ?? null, at,
    ])).digest('hex');
  }
  return {
    now,
    issue(identity: Identity, revision: string, round: string | undefined, at: number) {
      return String(at) + '.' + mac(identity, revision, round, at);
    },
    verify(token: unknown, identity: Identity, revision: string, round: string | undefined) {
      if (typeof token !== 'string' || token.length > 81 || !/^[1-9][0-9]{0,15}\.[a-f0-9]{64}$/.test(token)
        || !/^[a-f0-9]{64}$/.test(revision) || (round !== undefined && round.length > 64)) return;
      const [stamp, signature] = token.split('.');
      const start = Number(stamp);
      const window = { start, end: start + CONFIRMATION_MS };
      if (!Number.isSafeInteger(window.end) || !inWindow(window, now())) return;
      if (timingSafeEqual(Buffer.from(signature), Buffer.from(mac(identity, revision, round, start)))) return window;
    },
  };
}
