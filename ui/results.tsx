import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, CircleHelp, Clock3, Eye, FlaskConical, GitFork, Link2,
  ListChecks, RefreshCw, RotateCcw, Sparkles, UsersRound, Waypoints,
} from 'lucide-react';
import type { Analysis, Choice } from '../src/contracts';
import { plan } from '../src/planner';
import { affected, Dependencies } from './dependencies';
import { Inspector } from './inspector';
import { Rehearsal, ReviewPanel } from './review';
import { outcome, Ticket, TicketList, timestamp } from './shared';

const tabs = [
  ['Dependencies', GitFork], ['Inspect plan', ListChecks], ['Review', UsersRound], ['Rehearse review', FlaskConical],
] as const;
type Tab = (typeof tabs)[number][0];

// The server enforces the deadline independently. Drop the old round from a
// long-lived tab even if the user has not refreshed or wakes from sleep.
function useRoundExpired({ scannedAt, review: { expiresAt } }: Analysis) {
  const remaining = expiresAt ? Date.parse(expiresAt) - Date.parse(scannedAt) : Infinity;
  const [expired, setExpired] = useState(remaining <= 0);
  useEffect(() => {
    if (!Number.isFinite(remaining)) return;
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    const deadlineLocal = Date.now() + remaining;
    const check = () => {
      if (Date.now() >= deadlineLocal) setExpired(true);
    };
    const timer = window.setTimeout(check, remaining);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [remaining]);
  return expired;
}

function ReviewPrompt({ data }: { data: Analysis }) {
  if (data.review.join) return <>{outcome[data.review.join]}. {data.review.join === 'BOTH_APPROVE' ?
    'Release recommended.' : 'Resolve the hold in Jira, update the release and refresh.'}</>;
  if (data.review.state === 'reviewersNeeded') return <>Set two distinct, active Jira reviewers in Assignee and Reporter.</>;
  if (data.review.state === 'unavailable') return <>All blockers are clear. Review storage is temporarily unavailable — refresh to retry.</>;
  if (data.review.state === 'disabled') return <>All blockers are clear. Live voting is off.</>;
  return <>All blockers are clear. {data.review.count ?? 0} of 2 decisions recorded.</>;
}

export function Results({ data, notice, refresh, vote, afterVote, onChangeMapping, panelMode, onOpenFull }: {
  data: Analysis; notice: string; refresh: () => void; vote: (choice: Choice) => void; afterVote: boolean;
  onChangeMapping?: () => void; panelMode?: boolean; onOpenFull?: () => void;
}) {
  const { plan: baseline, sample, rootKey, mapping } = data;
  const expired = useRoundExpired(data);
  const [tab, setTab] = useState<Tab>(afterVote ? 'Review' : 'Dependencies');
  const [selected, select] = useState(baseline.actionable[0]);
  const [why, showWhy] = useState(false);
  const [assumed, setAssumed] = useState(false);
  const [rovoReady, setRovoReady] = useState(false);
  const [rovoError, setRovoError] = useState('');

  useEffect(() => {
    if (sample) return;
    let active = true;
    import('@forge/bridge')
      .then(({ rovo }) => rovo.isEnabled())
      .then(enabled => { if (active) setRovoReady(Boolean(enabled)); })
      .catch(() => { if (active) setRovoReady(false); });
    return () => { active = false; };
  }, [sample]);

  const forecast = baseline.whatIf.find(item => item.assumeDone === selected);
  const current = useMemo(() => {
    if (!assumed) return data;
    const issues = data.issues.map(issue => issue.key === selected ?
      { ...issue, status: 'Done', category: 'done', statusId: 'hypothetical' } : issue);
    const hypothetical = plan({ rootKey, issues }, {
      installation: 'local', viewer: 'local', scenario: 'assumeDone/' + selected,
    });
    return { ...data, issues, plan: hypothetical };
  }, [data, rootKey, selected, assumed]);
  const root = current.issues.find(issue => issue.key === rootKey)!;
  const focused = why && selected ? affected(data, selected) : new Set<string>();
  const blocked = !root.blockers.length || root.category === 'done';
  const parallel = baseline.actionable.length > 1 && !baseline.whatIf[0].newlyActionable.length;
  const direction = mapping.end === 'inwardIssue' ? mapping.inward : mapping.outward;

  async function askRovo() {
    const prompt = forecast && selected
      ? `What does finishing ${selected} unlock for ${rootKey}?`
      : `What is the current blocker and review status for ${rootKey}?`;
    try {
      const { rovo } = await import('@forge/bridge');
      await rovo.open({
        type: 'forge',
        agentKey: 'langasg-release-guide',
        agentName: 'LangASG Release Guide',
        prompt,
      });
      setRovoError('');
    } catch {
      setRovoError('Could not open Rovo Chat from this view.');
    }
  }

  function nextAction() {
    if (!root.blockers.length) return <>No visible blockers. Verify the link type and direction before reviewing.</>;
    if (root.category === 'done') return <>This release is already Done. Voting is closed.</>;
    if (!forecast) return expired ? 'The review round expired. Refresh to check the latest round.' : <ReviewPrompt data={data}/>;
    if (assumed) return <>
      With <Ticket issueKey={selected} sample={sample}/> Done, {forecast.newlyActionable.length ?
        <><TicketList keys={forecast.newlyActionable} sample={sample}/> {forecast.newlyActionable.length === 1 ? 'becomes' : 'become'} actionable.</> :
        'no new work becomes actionable.'} {forecast.reviewOpen ? 'The review gate opens.' : 'The review gate stays closed.'}
    </>;
    if (parallel) return <><TicketList keys={baseline.actionable} sample={sample}/> can proceed in parallel.</>;
    return <>Finish <Ticket issueKey={selected} sample={sample}/>{forecast.newlyActionable.length > 0 &&
      <> to unblock <TicketList keys={forecast.newlyActionable} sample={sample}/></>}{forecast.reviewOpen && ' to open the review gate'}.</>;
  }

  return <>
    <div className="row spread heading">
      <div className="row">
        <h1><Ticket issueKey={rootKey} sample={sample}/> <span>{root.summary}</span></h1>
        {sample && <span className="tag">Example</span>}
      </div>
      <div className="row">
        {panelMode && onOpenFull && <button type="button" className="quiet" onClick={onOpenFull}>
          Open full planner<ArrowUpRight/></button>}
        <button onClick={refresh}><RefreshCw/>Refresh</button>
      </div>
    </div>
    <div className="row meta">
      <span><Eye/>{sample ? 'Sample data' : 'Visible to you'}</span>
      <span><Link2/>{mapping.name} · {direction}
        {!sample && onChangeMapping && <button type="button" className="meta-link" onClick={onChangeMapping}>Change</button>}
      </span>
      <span><Clock3/>Scanned {timestamp(data.scannedAt)}</span>
      {!sample && <span title={data.revision}>Revision {data.revision.slice(0, 10)}</span>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {rovoError && <p role="alert">{rovoError}</p>}

    <section className={'recommendation ' + (assumed ? 'hypothetical' : '')} aria-label="Recommendation">
      <div className="row spread">
        <div className="action-copy" aria-live="polite">
          <div className="eyebrow"><Waypoints/>{assumed ? 'Hypothetical' :
            blocked ? 'Review unavailable' : forecast ? selected === baseline.actionable[0] ? 'Next action' : 'Available work' : 'Release review'}</div>
          <h2>{nextAction()}</h2>
        </div>
        {assumed ? <button onClick={() => { setAssumed(false); showWhy(false); setTab('Dependencies'); }}>
          <RotateCcw/>Reset</button> : !blocked && forecast ? <div className="row">
          {rovoReady && <button type="button" className="rovo-btn" onClick={askRovo}><Sparkles/>Ask Rovo</button>}
          <button className="quiet" aria-pressed={why} onClick={() => { showWhy(!why); setTab('Dependencies'); }}>
            <CircleHelp/>Why this task?</button>
          <button className="primary" onClick={() => { setAssumed(true); showWhy(false); setTab('Dependencies'); }}>
            Assume Done <ArrowRight/></button>
        </div> : <div className="row">
          {rovoReady && !blocked && <button type="button" className="rovo-btn" onClick={askRovo}><Sparkles/>Ask Rovo</button>}
          {!blocked && tab !== 'Review' && <button onClick={() => setTab('Review')}>View review<ArrowRight/></button>}
        </div>}
      </div>
      {!blocked && !assumed && baseline.actionable.length > 1 && <label className="row selector">Explore an actionable issue
        <select value={selected} onChange={event => select(event.target.value)}>
          {baseline.whatIf.map(item => <option key={item.assumeDone} value={item.assumeDone}>
            {item.assumeDone} · {item.newlyActionable.length} newly actionable{item.reviewOpen && ' · Opens review'}
          </option>)}
        </select>
      </label>}
      {why && <p className="why">All prerequisites of {selected} are clear. The highlighted paths reach{' '}
        <TicketList keys={[...focused].filter(key => key !== selected)} sample={sample}/>.
        {' '}Only newly actionable issues count toward the ranking. Ties use issue key order.</p>}
    </section>

    <nav className="row tabs" aria-label="Plan views">
      {tabs.map(([label, Icon]) => <button key={label} aria-pressed={tab === label} disabled={assumed && label === 'Review'}
        onClick={() => { setTab(label); if (label !== 'Dependencies') showWhy(false); }}>
        <Icon/>{label}</button>)}
    </nav>
    {tab === 'Dependencies' && <Dependencies data={current} focused={focused} selected={selected}
      assumed={assumed} onSelect={key => { select(key); setAssumed(false); }}/>}
    {tab === 'Inspect plan' && <Inspector plan={current.plan} metrics={assumed ? undefined : data.metrics}
      review={assumed || expired ? undefined : data.review}/>}
    {tab === 'Rehearse review' && <Rehearsal/>}
    {tab === 'Review' && !assumed && (expired ?
      <p className="notice" role="status">The previous round expired. Refresh before reviewing.</p> :
      <ReviewPanel data={data} onCast={vote}/>)}
    <p className="footnote">{sample ? 'Example only. Run a live Jira scan to collect decisions.' :
      'Jira may hide links you cannot access. Refresh to check for changes before acting.'}</p>
  </>;
}
