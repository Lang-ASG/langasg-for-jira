import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CircleHelp, LoaderCircle, Plus, RefreshCw } from 'lucide-react';
import type { Analysis, CastResult, Choice, IssueOption, IssueSearch, LinkOptions, Mapping, Result } from '../src/contracts';
import { join } from '../src/planner';
import { sample } from '../src/sample';
import { ConfirmLinks, Help, Start } from './start';
import { Results } from './results';
import { reviewTimeLeft, startClock, type ScanClock } from './shared';
import '@fontsource-variable/inter';
import './styles.css';

const statusText: Record<CastResult['status'], string> = {
  saved: 'Decision saved.',
  alreadyRecorded: 'That decision was already recorded.',
  conflict: 'Your first decision is final. A different choice was rejected.',
  stale: 'The release or round changed. Refresh before voting.',
  forbidden: 'You are not eligible to vote on this release.',
  incomplete: 'The vote could not be verified. Refresh to check your receipt before retrying.',
  disabled: 'Live voting is unavailable.',
};
const networkError = 'Could not reach Forge. Open LangASG in Jira, check permissions and retry.';
const keyPattern = /^[A-Z][A-Z0-9_]{0,127}-[1-9][0-9]{0,18}$/;

function unwrap<T>(response: T | { body: T }): T {
  return response && typeof response === 'object' && 'body' in response ? response.body : response;
}

// Check the whole observation before passing it to any surface, including the
// graph, review tab, clipboard and Rovo. No partial pair is a review outcome.
function matchesRequest(data: Analysis, rootKey: string, mapping: Mapping) {
  if (data.sample || data.rootKey !== rootKey || data.mapping.id !== mapping.id || data.mapping.end !== mapping.end ||
      !/^[a-f0-9]{64}$/.test(data.revision) || !Number.isFinite(Date.parse(data.scannedAt)) ||
      (data.reviewEvidence !== undefined && !/^[a-f0-9]{64}$/.test(data.reviewEvidence))) return false;
  const { state, count, pair, join: outcome, roundId, expiresAt } = data.review;
  if (state !== 'complete') return !pair && !outcome && count !== 2;
  return data.plan.reviewOpen && count === 2 && !!roundId && !!expiresAt &&
    Date.parse(expiresAt) > Date.parse(data.scannedAt) && Array.isArray(pair) && pair.length === 2 &&
    pair.every(choice => choice === 'APPROVE' || choice === 'HOLD') && join(...pair) === outcome;
}

function changes(before: Analysis, after: Analysis) {
  if (before.sample) return 'Checkout example reloaded. No inputs changed.';
  const entries: string[] = [];
  const old = new Map(before.issues.map(item => [item.id, item]));
  for (const item of after.issues) {
    const earlier = old.get(item.id);
    old.delete(item.id);
    if (!earlier) {
      entries.push(item.key + ' added.');
      continue;
    }
    const changed: string[] = [];
    if (item.key !== earlier.key) changed.push('key');
    if (item.summary !== earlier.summary) changed.push('summary');
    if (item.statusId !== earlier.statusId || item.category !== earlier.category || item.status !== earlier.status) changed.push('status');
    if (item.updated !== earlier.updated) changed.push('update time');
    if ([...item.blockers].sort().join() !== [...earlier.blockers].sort().join()) changed.push('blockers');
    if (changed.length) entries.push(item.key + ' changed ' + changed.join(', ') + '.');
  }
  // A removed issue may no longer be visible to this caller.
  if (old.size) entries.push(old.size + ' issue(s) left the visible scan.');
  if (before.revision !== after.revision) {
    if (!entries.length) entries.push('The review evidence changed.');
    entries.push('New revision. Decisions from the previous revision do not count.');
  } else {
    const prev = before.review, next = after.review;
    if (prev.roundId !== next.roundId) entries.push('The observed review round changed.');
    if (before.reviewEvidence !== after.reviewEvidence ||
        prev.state !== next.state || prev.count !== next.count || prev.join !== next.join ||
        prev.expiresAt !== next.expiresAt || prev.role !== next.role || prev.own?.choice !== next.own?.choice ||
        prev.own?.at !== next.own?.at || prev.pair?.[0] !== next.pair?.[0] || prev.pair?.[1] !== next.pair?.[1]) {
      entries.push('The observed review details changed.');
    }
  }
  return entries.join(' ') || 'The observations matched. Jira may have changed between reads.';
}

function App() {
  const [issue, setIssue] = useState('');
  const [help, setHelp] = useState(false);
  const [links, setLinks] = useState<Extract<LinkOptions, { ok: true }>>();
  const [linkTarget, setLinkTarget] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [observation, setObservation] = useState<{ data: Analysis; started: ScanClock; id: number }>();
  const result = observation?.data;
  const [notice, setNotice] = useState('');
  const [voteError, setVoteError] = useState('');
  const [panelMode, setPanelMode] = useState(false);
  const [suggestions, setSuggestions] = useState<IssueOption[]>([]);
  const [lastScan, setLastScan] = useState<{ rootKey: string; mapping: Mapping }>();
  // Only the latest request may publish a result, a failure or a busy-state
  // change. A host context can arrive while a manual analysis is in flight.
  const currentRequest = useRef(0);
  const pendingStandard = useRef('');
  const mounted = useRef(true);
  const isCurrent = (id: number) => mounted.current && currentRequest.current === id;

  function beginRequest() {
    pendingStandard.current = '';
    setObservation(undefined);
    setLinks(undefined);
    setSuggestions([]);
    setError('');
    setNotice('');
    setVoteError('');
    return ++currentRequest.current;
  }

  useEffect(() => {
    mounted.current = true;
    // Enable Jira light/dark theme sync and detect jira:issuePanel context automatically.
    import('@forge/bridge').then(async ({ view }) => {
      try {
        await view.theme.enable();
      } catch { /* offline or host does not expose theme bridge */ }
      try {
        const context = await view.getContext() as {
          moduleKey?: string;
          extension?: { issue?: { key?: string } };
        } | undefined;
        const issueKey = context?.extension?.issue?.key?.trim().toUpperCase();
        if (!mounted.current || !issueKey || !keyPattern.test(issueKey)) return;
        // Never replace typed input, another issue, a custom link selection,
        // a demo or a pending vote with a delayed host default.
        if (currentRequest.current !== 0 && pendingStandard.current !== issueKey) return;
        setPanelMode(true);
        setIssue(issueKey);
        await getLinks(issueKey, true);
      } catch { /* offline or global page without issue context */ }
    }).catch(() => {});
    return () => { mounted.current = false; currentRequest.current++; };
  }, []);

  useEffect(() => {
    const id = currentRequest.current;
    const query = issue.trim();
    if (result || busy || links || error || voteError || panelMode || query.length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { invoke } = await import('@forge/bridge');
        const response = unwrap(await invoke<IssueSearch>('searchIssues', { query }));
        if (!cancelled && isCurrent(id)) setSuggestions(response.ok ? response.issues : []);
      } catch {
        if (!cancelled && isCurrent(id)) setSuggestions([]);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [issue, result, busy, links, error, voteError, panelMode]);

  async function getLinks(targetKey?: string, autoSelectStandard = false) {
    const key = (targetKey ?? issue).trim().toUpperCase();
    if (!keyPattern.test(key)) {
      setError('Enter a valid Jira issue key, such as PAY-42.');
      return;
    }
    const id = beginRequest();
    setIssue(key);
    setBusy('Checking Jira link types…');
    try {
      const { invoke } = await import('@forge/bridge');
      if (!isCurrent(id)) return;
      const response = unwrap(await invoke<LinkOptions>('listLinkTypes'));
      if (!isCurrent(id)) return;
      if (!response.ok) {
        setError(response.message);
      } else if (!response.types.length) {
        setError('No link types found. Ask your Jira admin to enable issue linking.');
      } else if (autoSelectStandard && response.suggestedId && response.suggestedEnd) {
        const standard = response.types.find(type => type.id === response.suggestedId);
        if (standard) {
          await scan({ ...standard, end: response.suggestedEnd }, undefined, key);
          return;
        }
        setLinkTarget(key);
        setLinks(response);
      } else {
        setLinkTarget(key);
        setLinks(response);
      }
    } catch {
      if (isCurrent(id)) setError(networkError);
    } finally {
      if (isCurrent(id)) setBusy('');
    }
  }

  async function scan(mapping: Mapping, choice?: Choice, explicitKey?: string) {
    // Remove old observations while fetching. An incomplete or denied rescan
    // must never fall back to the last successful graph or ballot pair.
    const prior = result;
    const rootKey = explicitKey ?? prior?.rootKey ?? (linkTarget || issue);
    const id = beginRequest();
    if (!choice && !prior && links?.suggestedId === mapping.id && links.suggestedEnd === mapping.end) {
      pendingStandard.current = rootKey;
    }
    const started = startClock();
    setLastScan({ rootKey, mapping });
    setBusy(choice ? 'Verifying your decision…' : 'Reading visible Jira issues…');
    try {
      const { invoke } = await import('@forge/bridge');
      if (!isCurrent(id)) return;
      if (choice) {
        // The cast already used its scan budget. Only an explicit refresh can
        // produce a new plan, even when the write acknowledgement was lost.
        if (!observation || !prior || prior.sample || prior.source !== 'scan' ||
            !prior.confirmation || !(reviewTimeLeft(prior, observation.started) > 0)) {
          setVoteError(statusText.stale);
          return;
        }
        const { revision, review: { roundId } } = prior;
        const { status, analysis } = unwrap(await invoke<CastResult>('cast', {
          rootKey, mapping, revision, choice, confirmation: prior.confirmation, ...(roundId ? { roundId } : {}),
        }));
        if (!isCurrent(id)) return;
        if (status !== 'saved' && status !== 'alreadyRecorded' && status !== 'conflict') {
          setVoteError(statusText[status] ?? statusText.incomplete);
        } else if (!analysis?.ok || analysis.source !== 'receipt' || analysis.revision !== revision ||
                   !matchesRequest(analysis, rootKey, mapping) ||
                   (roundId && analysis.review.roundId && analysis.review.roundId !== roundId)) {
          setVoteError(statusText.incomplete);
        } else {
          setObservation({ data: analysis, started, id });
          setNotice(statusText[status]);
        }
        return;
      }
      const response = unwrap(await invoke<Result>('analyze', { rootKey, mapping }));
      if (!isCurrent(id)) return;
      if (!response.ok) {
        setError(response.message);
      } else if (response.source !== 'scan' || !matchesRequest(response, rootKey, mapping)) {
        setError('Could not verify the Jira scan and review. Retry the scan.');
      } else {
        setObservation({ data: response, started, id });
        if (prior) setNotice(changes(prior, response));
      }
    } catch {
      if (!isCurrent(id)) return;
      if (choice) setVoteError(statusText.incomplete);
      else setError(networkError);
    } finally {
      if (isCurrent(id)) {
        pendingStandard.current = '';
        setBusy('');
      }
    }
  }

  async function openFullPlanner() {
    try {
      const { router } = await import('@forge/bridge');
      await router.open({ target: 'module', moduleKey: 'langasg-release-planner' });
    } catch { /* ignore outside Forge */ }
  }

  function demo() {
    const fresh = sample();
    const id = beginRequest();
    setLastScan(undefined);
    setNotice(result ? changes(result, fresh) : '');
    setObservation({ data: fresh, started: startClock(), id });
  }

  const canRetry = Boolean(lastScan && lastScan.rootKey === issue.trim().toUpperCase());

  return <div className={panelMode ? 'panel-mode' : ''}>
    <header>
      <div className="wrap row spread">
        <div className="row identity">
          <svg className="logo" viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
            <rect width="36" height="36" rx="10" fill="#344dcc"/>
            <path d="M7 18L18 8L29 18L18 28Z" fill="none" stroke="#fff" strokeWidth="2.4"/>
            <circle cx="18" cy="8" r="3.6" fill="white"/>
            <circle cx="18" cy="28" r="3.6" fill="white"/>
            <circle cx="7" cy="18" r="3.6" fill="#76ffdc"/>
            <circle cx="29" cy="18" r="3.6" fill="white"/>
          </svg>
          <strong>LangASG</strong><span>Release planner</span>
        </div>
        <div className="row">
          <button className="quiet" onClick={() => setHelp(true)}><CircleHelp/>How it works</button>
          {(result || voteError) && !panelMode && <button onClick={() => {
            beginRequest(); setIssue(''); setLastScan(undefined);
          }}><Plus/>New analysis</button>}
        </div>
      </div>
    </header>
    <main className="wrap">
      {busy ? <div className="row pending" role="status"><LoaderCircle/>{busy}</div> :
        voteError && lastScan ? <section className="panel padded">
          <div className="row spread">
            <h1>Review of {lastScan.rootKey}</h1>
            <button onClick={() => scan(lastScan.mapping, undefined, lastScan.rootKey)}><RefreshCw/>Refresh</button>
          </div>
          <p role="alert">{voteError}</p>
        </section> : observation && result ? <>
          <Results key={observation.id} data={result} notice={notice} started={observation.started}
            panelMode={panelMode} onOpenFull={openFullPlanner}
            onChangeMapping={result.sample ? undefined : () => getLinks(result.rootKey, false)}
            refresh={() => result.sample ? demo() : scan(result.mapping)} vote={choice => scan(result.mapping, choice)}/>
        </> :
          <Start issue={issue}
            change={key => { currentRequest.current++; setIssue(key); setError(''); }}
            analyze={() => getLinks()}
            demo={demo}
            error={error}
            suggestions={suggestions}
            onPick={key => getLinks(key)}
            onRetry={canRetry && lastScan ? () => scan(lastScan.mapping, undefined, lastScan.rootKey) : undefined}/>}
    </main>
    {links && <ConfirmLinks rootKey={linkTarget || issue} options={links}
      initialMapping={lastScan?.rootKey === linkTarget ? lastScan.mapping : undefined}
      close={() => setLinks(undefined)} submit={mapping => scan(mapping, undefined, linkTarget || issue)}/>}
    {help && <Help close={() => setHelp(false)}/>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
