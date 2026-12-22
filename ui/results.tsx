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
import { outcome, reviewTimeLeft, Ticket, TicketList, timestamp, type ScanClock } from './shared';

const tabs = [
  ['Dependencies', GitFork], ['Inspect plan', ListChecks], ['Review', UsersRound], ['Rehearse review', FlaskConical],
] as const;
type Tab = (typeof tabs)[number][0];

// Drop the entire review, including any open confirmation dialog, when
// the observation reaches its deadline. Check again at the point of use.
function useReviewExpiry(data: Analysis, started: ScanClock) {
  const [expired, setExpired] = useState(() => !(reviewTimeLeft(data, started) > 0));
  useEffect(() => {
    if (expired) return;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      const left = reviewTimeLeft(data, started);
      if (!(left > 0)) setExpired(true);
      else if (Number.isFinite(left)) timer = window.setTimeout(check, Math.ceil(left));
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('focus', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('focus', check);
    };
  }, [data, started, expired]);
  function withinDeadline() {
    if (!expired && reviewTimeLeft(data, started) > 0) return true;
    setExpired(true);
    return false;
  }
  return { expired, withinDeadline };
}

function ReviewPrompt({ data }: { data: Analysis }) {
  const { state, join } = data.review;
  if (state === 'complete' && join) return <>
    {outcome[join]} on revision {data.revision.slice(0, 10)}. Current readiness is unverified.
  </>;
  if (state === 'reviewersNeeded') return <>Set two distinct, active Jira reviewers in Assignee and Reporter.</>;
  if (state === 'unavailable') return <>Review storage is temporarily unavailable. Refresh to retry.</>;
  if (state === 'disabled') return <>Live voting is off. Current readiness is unverified.</>;
  return <>This scan found no open blockers. {data.review.count ?? 0} of 2 decisions recorded.</>;
}

export function Results({ data, notice, started, refresh, vote, onChangeMapping, panelMode, onOpenFull }: {
  data: Analysis; notice: string; started: ScanClock; refresh: () => void; vote: (choice: Choice) => void;
  onChangeMapping?: () => void; panelMode?: boolean; onOpenFull?: () => void;
}) {
  const { plan: baseline, sample, rootKey, mapping } = data;
  const receipt = data.source === 'receipt';
  const { expired, withinDeadline } = useReviewExpiry(data, started);
  const [tab, setTab] = useState<Tab>('Dependencies');
  const [selected, select] = useState(baseline.actionable[0]);
  const [why, showWhy] = useState(false);
  const [assumed, setAssumed] = useState(false);
  const [rovoReady, setRovoReady] = useState(false);
  const [rovoError, setRovoError] = useState('');

  useEffect(() => {
    if (sample || receipt) return;
    let active = true;
    import('@forge/bridge')
      .then(({ rovo }) => rovo.isEnabled())
      .then(enabled => { if (active) setRovoReady(Boolean(enabled)); })
      .catch(() => { if (active) setRovoReady(false); });
    return () => { active = false; };
  }, [sample, receipt]);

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
    const simulate = forecast && selected;
    const question = simulate
      ? `What does finishing ${selected} unlock for ${rootKey}?`
      : `Which blockers and review decisions did you observe for ${rootKey}?`;
    const inputs = {
      releaseKey: rootKey, linkTypeId: mapping.id, blockedByEnd: mapping.end, expectedRevision: data.revision,
      ...(data.reviewEvidence && { expectedReviewEvidence: data.reviewEvidence }),
      ...(simulate && { assumeDone: selected }),
    };
    const prompt = question + ' Call ' + (simulate ? 'explain-release' : 'check-review-status') +
      ' afresh with ' + JSON.stringify(inputs) + '. Compare full revisions and review evidence and stop on mismatch. ' +
      'Never reuse a prior status or infer current readiness.';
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
    if (root.category === 'done') return <>The release was Done at scan time. Voting was closed.</>;
    if (!forecast) return expired ? 'Review details expired. Refresh to check again.' :
      <ReviewPrompt data={data}/>;
    if (assumed) return <>
      With <Ticket issueKey={selected} sample={sample}/> Done, {forecast.newlyActionable.length ?
        <><TicketList keys={forecast.newlyActionable} sample={sample}/> {forecast.newlyActionable.length === 1 ? 'becomes' : 'become'} actionable.</> :
        'no new work becomes actionable.'} {forecast.reviewOpen ? 'The review gate would open.' : 'The review gate would stay closed.'}
    </>;
    if (parallel) return <><TicketList keys={baseline.actionable} sample={sample}/> were actionable in parallel at scan time.</>;
    return <>Finish <Ticket issueKey={selected} sample={sample}/>{forecast.newlyActionable.length > 0 &&
      <> to unblock <TicketList keys={forecast.newlyActionable} sample={sample}/></>}{forecast.reviewOpen && ' to open the review gate'}.</>;
  }

  const header = <>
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
      <span><Eye/>{sample ? 'Sample data' : 'Visible at scan time'}</span>
      <span><Link2/>{mapping.name} · {direction}
        {!sample && !receipt && onChangeMapping && <button type="button" className="meta-link" onClick={onChangeMapping}>Change</button>}
      </span>
      <span title={data.scannedAt}><Clock3/>Scanned {timestamp(data.scannedAt)}</span>
      {data.reviewObservedAt && ['waiting', 'complete'].includes(data.review.state) &&
        <span title={data.reviewObservedAt}><Clock3/>Review read {timestamp(data.reviewObservedAt)}</span>}
      {!sample && <span title={data.revision}>Revision {data.revision.slice(0, 10)}</span>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {rovoError && <p role="alert">{rovoError}</p>}
  </>;

  const review = expired ?
    <p className="notice" role="status">Review details expired. Refresh before reviewing.</p> :
    <ReviewPanel data={data} onCast={vote} withinDeadline={withinDeadline}/>;
  // The final Jira read precedes the vote write. A cast response can show
  // recorded decisions, but it cannot power the planner or a recommendation.
  if (receipt) return <>{header}{review}</>;

  return <>
    {header}
    <section className={'recommendation ' + (assumed ? 'hypothetical' : '')} aria-label="Recommendation">
      <div className="row spread">
        <div className="action-copy" aria-live="polite">
          <div className="eyebrow"><Waypoints/>{assumed ? 'Hypothetical' :
            blocked ? 'Review unavailable' : forecast ? selected === baseline.actionable[0] ? 'Next action' : 'Available work' : 'Observed review'}</div>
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
            {item.assumeDone} · {item.newlyActionable.length} newly actionable{item.reviewOpen && ' · Would open review'}
          </option>)}
        </select>
      </label>}
      {why && <p className="why">All visible prerequisites of {selected} were clear in this scan. The highlighted paths reach{' '}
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
    {tab === 'Review' && !assumed && review}
    <p className="footnote">{sample ? 'Example only. Run a live Jira scan to collect decisions.' :
      'Jira may hide links or change between reads. This scan cannot certify current release readiness. Check Jira before acting.'}</p>
  </>;
}
