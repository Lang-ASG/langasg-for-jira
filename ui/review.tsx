import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, CheckCheck, Copy, LockKeyhole } from 'lucide-react';
import type { Analysis, Choice, Review, Role } from '../src/contracts';
import { rehearse } from '../src/planner';
import { choiceName, Dialog, outcome, roleName, timestamp } from './shared';

const roles: Role[] = ['assignee', 'reporter'];
const choices: Choice[] = ['APPROVE', 'HOLD'];
const retention = 'Reviewer account IDs, issue IDs, status and link facts, a hash of visible change history IDs and counts, timestamps and decisions expire seven days after the first vote. Forge may take up to 48 more hours to delete expired records. No issue text is saved.';

export function Rehearsal() {
  const [assignee, setAssignee] = useState<Choice>('APPROVE');
  const [reporter, setReporter] = useState<Choice>('HOLD');
  const replay = rehearse(assignee, reporter);
  const methods = [
    ['Ordinary execution', replay.ordinary, replay.ordinaryJoin],
    ['Unsafe reuse', replay.unsafeReplay, replay.unsafeJoin],
    ['LangASG', replay.safe, replay.join],
  ] as const;
  return <section className="panel padded">
    <div className="row"><h2>Rehearse review</h2><span className="tag gold">Simulation</span></div>
    <p>You control both sample reviewers. Nothing is saved. This simulation cannot approve a release.</p>
    <div className="row ballots">
      {roles.map(role => <label key={role}>{roleName[role]}
        <select value={role === 'assignee' ? assignee : reporter}
          onChange={event => (role === 'assignee' ? setAssignee : setReporter)(event.target.value as Choice)}>
          {choices.map(choice => <option key={choice} value={choice}>{choiceName[choice]}</option>)}
        </select>
      </label>)}
    </div>
    <div className="scroll" role="region" tabIndex={0} aria-label="Rehearsal results" aria-live="polite">
      <table aria-label="Comparison of review methods">
        <thead><tr><th>Method</th><th>Assignee</th><th>Reporter</th><th>Simulated outcome</th></tr></thead>
        <tbody>{methods.map(([name, pair, result]) =>
          <tr key={name} className={result !== replay.join ? 'warning' : ''}>
            <th scope="row">{name}</th><td>{choiceName[pair[0]]}</td><td>{choiceName[pair[1]]}</td>
            <td>Simulated · <strong>{outcome[result]}</strong>{result !== replay.join && ' · Incorrect'}</td>
          </tr>)}</tbody>
      </table>
    </div>
    <p className="note"><AlertTriangle/>Unsafe reuse copies the assignee’s answer into the reporter’s slot.
      {replay.join === 'SPLIT' ? ' This erases their disagreement.' : ' Try different votes to see how it can erase disagreement.'}
      {' '}LangASG keeps both decisions separate.</p>
  </section>;
}

const explanation: Record<Review['state'], string> = {
  blocked: 'Clear all visible prerequisites before collecting decisions.',
  closed: 'The release was Done at scan time. Voting was closed.',
  reviewersNeeded: 'Set Assignee and Reporter in Jira to two different active Atlassian users, then refresh.',
  disabled: 'Live voting is unavailable. You can still rehearse a review.',
  unavailable: 'Review storage is temporarily unavailable. Refresh to retry.',
  waiting: 'Only your own receipt is visible until both decisions are recorded.',
  complete: 'Both decisions were recorded for this revision. Current readiness is unverified.',
};

function formatSummary(data: Analysis) {
  const { pair, join } = data.review;
  if (!pair || !join) return '';
  return [
    `LangASG review record · ${data.rootKey} · Current readiness is unverified. No deployment is authorized.`,
    `Revision ${data.revision}`,
    `Scanned ${data.scannedAt} · ${data.issues.length} visible issues (${data.mapping.id} · ${data.mapping.end})`,
    ...(data.reviewObservedAt ? [`Review read ${data.reviewObservedAt}`] : []),
    ...(data.reviewEvidence ? [`Review evidence ${data.reviewEvidence}`] : []),
    `Recorded outcome for this revision · ${outcome[join]} (Assignee · ${choiceName[pair[0]]}, Reporter · ${choiceName[pair[1]]})`,
    `Round deadline ${data.review.expiresAt}`,
    'These decisions apply only to the observed revision. Jira may have changed. Refresh before acting.',
  ].join('\n');
}

export function ReviewPanel({ data, onCast, withinDeadline }: {
  data: Analysis; onCast: (choice: Choice) => void; withinDeadline: () => boolean;
}) {
  const { sample, review } = data;
  const { role, state, own, count, pair, join } = review;
  const [selected, select] = useState<Choice | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const receipt = data.source === 'receipt';
  const eligible = !sample && data.source === 'scan' && data.plan.reviewOpen && state === 'waiting' && role && !own;
  const canVote = eligible && typeof data.confirmation === 'string' && Boolean(data.confirmation.trim());

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copySummary() {
    if (!withinDeadline()) return;
    const text = formatSummary(data);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return <section className="panel padded">
    <div className="row"><h2>{receipt ? 'Decision receipt' : 'Release review'}</h2>
      {count !== undefined && <span className="tag">{count} of 2 recorded</span>}</div>
    {receipt ?
      <p>Applies only to revision <strong>{data.revision.slice(0, 10)}</strong>. Jira may have changed since the scan.
        {' '}Current readiness is unverified. Refresh to check the release again.</p> :
      <p>The assignee checks delivery readiness. The reporter checks the requested outcome.</p>}
    {!sample && <p className="note"><AlertTriangle aria-hidden="true"/>
      <span><strong>Experimental voting.</strong> Two-person voting and data cleanup still need testing with live Jira accounts. Follow your usual release approval process.</span>
    </p>}
    <div className="inset">
      {sample ? <p>Example data only. Open Rehearse review to try both roles without saving decisions.</p> :
        <p>{explanation[state]}</p>}
      {state === 'waiting' && !role && <p>Only the Jira assignee and reporter can vote.</p>}
      {state === 'waiting' && own && <p><strong>Your decision was {choiceName[own.choice]}.</strong> Recorded {timestamp(own.at)}.</p>}
      {eligible && !canVote && <p>Voting could not be confirmed for this scan. Refresh before voting.</p>}
      {canVote && <div>
        <h3>Vote as {roleName[role]}</h3>
        <p className="small">{retention}</p>
        <div className="row vote-actions">
          {choices.map(choice => <button key={choice} onClick={() => { if (withinDeadline()) select(choice); }}>{choiceName[choice]}</button>)}
        </div>
      </div>}
      {state === 'complete' && pair && join && <>
        <h3 className="row">{join === 'BOTH_APPROVE' ? <CheckCheck/> : <AlertTriangle/>}Recorded · {outcome[join]}</h3>
        <p>Assignee · <strong>{choiceName[pair[0]]}</strong> &nbsp; Reporter · <strong>{choiceName[pair[1]]}</strong></p>
        <p>These decisions cannot certify current release readiness. LangASG made no changes in Jira.</p>
        <div className="row copy-row">
          <button type="button" onClick={copySummary}>
            {copied ? <><Check/>Copied summary</> : <><Copy/>Copy decision summary</>}
          </button>
          {copyError && <span className="small" role="alert">Clipboard access was blocked by the browser.</span>}
        </div>
      </>}
      {review.expiresAt && <p className="small">This round expires {timestamp(review.expiresAt)}.</p>}
    </div>
    {canVote && selected && <Dialog title={'Confirm ' + choiceName[selected]} close={() => select(null)}>
      <p>Record <strong>{choiceName[selected]}</strong> for {data.rootKey} as {roleName[role]}?
        {' '}This decision applies only to revision {data.revision.slice(0, 10)} and is final for this round.</p>
      <p>Confirm within five minutes of starting the scan or before the round expires, whichever comes first.</p>
      <p>{retention}</p>
      <p className="note"><LockKeyhole/>Both decisions become visible together. A different revision requires a new vote.</p>
      <div className="dialog-actions">
        <button onClick={() => select(null)}>Cancel</button>
        <button className="primary" onClick={() => { if (withinDeadline()) onCast(selected); }}>Confirm {choiceName[selected]}</button>
      </div>
    </Dialog>}
  </section>;
}
