import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { CONFIRMATION_MS, type Analysis, type Choice, type Join, type Role } from '../src/contracts';

export const roleName: Record<Role, string> = { assignee: 'Assignee', reporter: 'Reporter' };
export const choiceName: Record<Choice, string> = { APPROVE: 'Approve', HOLD: 'Hold' };
export const outcome: Record<Join, string> = {
  BOTH_APPROVE: 'Both approved', BOTH_HOLD: 'Both held', SPLIT: 'Split',
};

export function startClock() {
  return { wall: Date.now(), monotonic: performance.now() };
}
export type ScanClock = ReturnType<typeof startClock>;

// Start *before* invoking Forge. Subtract the whole request, even on clients
// whose wall clock lags the server. The wall delta also covers suspended tabs
// where the monotonic clock can pause. Only the server authorizes a ballot.
export function reviewTimeLeft(data: Analysis, started: ScanClock) {
  if (data.sample) return Infinity;
  const { expiresAt, state, role, own, roundId } = data.review;
  const now = Date.now();
  const elapsed = Math.max(0, performance.now() - started.monotonic, now - started.wall);
  const confirming = data.source === 'scan' && state === 'waiting' && role && !own;
  const limit = confirming ? CONFIRMATION_MS - elapsed : Infinity;
  if (!expiresAt) return roundId || state === 'complete' ? 0 : limit;
  const expiry = Date.parse(expiresAt);
  const observed = Date.parse(data.scannedAt);
  if (!Number.isFinite(expiry) || !Number.isFinite(observed)) return 0;
  return Math.min(limit, expiry - observed - elapsed, expiry - now);
}

export function timestamp(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

export function Dialog({ title, close, children }: {
  title: string; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  return <dialog ref={ref} aria-labelledby={label}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === ref.current) close(); }}>
    <div className="row spread">
      <h2 id={label}>{title}</h2>
      <button className="icon quiet" aria-label="Close" onClick={close}><X /></button>
    </div>
    {children}
  </dialog>;
}

export function Ticket({ issueKey, sample }: { issueKey: string; sample: boolean }) {
  const [failed, setFailed] = useState(false);
  if (sample) return <span className="ticket">{issueKey}</span>;
  async function open() {
    try {
      const { router } = await import('@forge/bridge');
      await router.open({ target: 'issue', issueKey });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return <>
    <button className="ticket text-link" role="link" onClick={open} title="Open in Jira in a new tab">
      {issueKey}<ExternalLink aria-hidden="true"/>
    </button>
    {failed && <small role="alert">Open this issue from Jira.</small>}
  </>;
}

export function TicketList({ keys, sample }: { keys: string[]; sample: boolean }) {
  return <>{keys.map((key, index) => <React.Fragment key={key}>
    {index > 0 && (index === keys.length - 1 ? ' and ' : ', ')}
    <Ticket issueKey={key} sample={sample}/>
  </React.Fragment>)}</>;
}
