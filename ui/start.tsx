import React, { useState } from 'react';
import { ArrowRight, ArrowUpRight, GitBranch, LockKeyhole, RotateCw, Search } from 'lucide-react';
import type { IssueOption, LinkOptions, Mapping } from '../src/contracts';
import { checkoutGraph } from '../src/planner';
import { Dialog } from './shared';

function CheckoutPreview() {
  const locations = [[4, 80], [168, 18], [168, 142], [332, 80]] as const;
  return <svg className="preview" viewBox="0 0 464 232" aria-hidden="true">
    <defs>
      <marker id="branch" markerUnits="userSpaceOnUse" markerWidth="7" markerHeight="8" refX="6" refY="4" orient="auto">
        <path d="M0 0L7 4L0 8Z" fill="#8191ff"/>
      </marker>
    </defs>
    {['M132 116C155 116 144 54 164 54', 'M132 116C155 116 144 178 164 178',
      'M296 54C317 54 309 116 328 116', 'M296 178C317 178 309 116 328 116'].map(d =>
      <path key={d} d={d} fill="none" stroke="#8191ff" strokeWidth="2" markerEnd="url(#branch)"/>)}
    {checkoutGraph().issues.map(({ key, summary }, i) => {
      const [x, y] = locations[i];
      return <g key={key} transform={`translate(${x} ${y})`}>
        <rect x="0" y="4" width="128" height="72" rx="10" fill="#1e2966" opacity="0.12"/>
        <rect width="128" height="72" rx="10" fill={i === 0 ? '#354ed4' : '#fff'} stroke={i === 0 ? '#354ed4' : '#d4dbf8'}/>
        <circle cx="18" cy="23" r="5" fill={i === 0 ? '#7effdb' : i === 3 ? '#885cd8' : '#8997b4'}/>
        <text x="30" y="28" fontWeight="680" fontSize="14" fill={i === 0 ? 'white' : '#3c4d70'}>{key}</text>
        <text x="13" y="51" fontSize="13.5" fontWeight="530" fill={i === 0 ? 'white' : '#0f2146'}>{summary}</text>
      </g>;
    })}
  </svg>;
}

export function Start({ issue, change, analyze, demo, error, suggestions = [], onPick, onRetry }: {
  issue: string; change: (value: string) => void; analyze: () => void; demo: () => void; error: string;
  suggestions?: IssueOption[]; onPick?: (key: string) => void; onRetry?: () => void;
}) {
  return <div className="start">
    <div className="intro">
      <h1>Plan your release</h1>
      <p>See which issues appeared actionable in a Jira scan, what they could unblock and who needs to review.</p>
      <form onSubmit={event => { event.preventDefault(); analyze(); }}>
        <label htmlFor="issue">Release issue key</label>
        <div className="search">
          <div className="field"><Search/>
            <input id="issue" type="text" value={issue} onChange={event => change(event.target.value)}
              autoComplete="off" spellCheck="false" placeholder="e.g. PAY-42 or search summary" required maxLength={148}/>
          </div>
          <button className="primary">Analyze<ArrowRight/></button>
        </div>
        {suggestions.length > 0 && <ul className="suggestions" role="listbox" aria-label="Matching Jira issues">
          {suggestions.map(item => <li key={item.key} role="option">
            <button type="button" className="suggestion" onClick={() => onPick?.(item.key)}>
              <strong>{item.key}</strong><span>{item.summary}</span>
            </button>
          </li>)}
        </ul>}
        {error && <p role="alert">{error}</p>}
        {error && onRetry && <div className="retry-bar">
          <button type="button" onClick={onRetry}><RotateCw/>Retry previous scan</button>
        </div>}
      </form>
      <p className="note"><LockKeyhole/>Only issues visible to you are included. Runs entirely on Atlassian Forge with zero Jira write permissions.</p>
    </div>
    <div className="example">
      <div className="eyebrow"><GitBranch/>Checkout example</div>
      <CheckoutPreview/>
      <button className="example-cta" onClick={demo}>Try the checkout example <ArrowUpRight/></button>
      <p className="small">Four sample issues · No Jira access needed</p>
    </div>
  </div>;
}

export function ConfirmLinks({ rootKey, options, submit, close, initialMapping }: {
  rootKey: string; options: Extract<LinkOptions, { ok: true }>; submit: (mapping: Mapping) => void;
  close: () => void; initialMapping?: Mapping;
}) {
  const defaultId = initialMapping && options.types.some(t => t.id === initialMapping.id)
    ? initialMapping.id : (options.suggestedId ?? '');
  const defaultEnd = initialMapping && initialMapping.id === defaultId
    ? initialMapping.end
    : (defaultId && defaultId === options.suggestedId ? options.suggestedEnd : undefined);
  const [id, pick] = useState(defaultId);
  const [end, setEnd] = useState<Mapping['end'] | undefined>(defaultEnd);
  const selected = options.types.find(type => type.id === id);
  return <Dialog title="Confirm link direction" close={close}>
    <p>Choose how to find blockers of {rootKey} and each issue beneath it.</p>
    <label>Link type
      <select value={id} onChange={e => {
        const nextId = e.target.value;
        pick(nextId);
        setEnd(nextId && nextId === options.suggestedId ? options.suggestedEnd : undefined);
      }}>
        <option value="">Choose a link type</option>
        {options.types.map(type =>
          <option key={type.id} value={type.id}>{type.name} (ID {type.id})</option>)}
      </select>
    </label>
    {selected && <fieldset>
      <legend>Which label means “is blocked by”?</legend>
      {(['inwardIssue', 'outwardIssue'] as const).map(direction =>
        <label key={direction} className="direction">
          <input type="radio" name="end" checked={end === direction} onChange={() => setEnd(direction)}/>
          <span>{rootKey} <strong>{direction === 'inwardIssue' ? selected.inward : selected.outward}</strong> another issue
            <small>{direction === 'inwardIssue' ? 'Inward' : 'Outward'} link</small>
          </span>
        </label>)}
    </fieldset>}
    <div className="dialog-actions">
      <button onClick={close}>Cancel</button>
      <button className="primary" disabled={!selected || !end} onClick={() => selected && end && submit({ ...selected, end })}>
        Analyze<ArrowRight/>
      </button>
    </div>
  </Dialog>;
}

export function Help({ close }: { close: () => void }) {
  return <Dialog title="How LangASG works" close={close}>
    <h3>Find the next task</h3>
    <p>Open LangASG from any Jira issue panel or analyze a release key here. An issue clears only when it and all its visible blockers are Done.</p>
    <h3>Explore without making changes</h3>
    <p>Click any actionable node in the graph or choose Assume Done to test one completion at a time. Inspect plan shows why identical pure checks can share results—formally verified with Lean 4 and Z3—while human reviews always stay separate.</p>
    <h3>Collect two independent reviews</h3>
    <p>The assignee and reporter vote on the same observed revision. Their choices stay private until both vote. A receipt records a decision. Even two matching approvals cannot establish current readiness. Check Jira before acting.</p>
    <p>Jira can change between reads or after the last read. Even matching scans can miss a change that was undone. Always follow your usual release checks.</p>
    <h3>Ask Rovo &amp; MCP</h3>
    <p>Use the LangASG Release Guide in Rovo or via Atlassian MCP to explore blockers, simulate completing a task or check recorded reviews. These tools read only what your Jira account can see. Compare the full revision and review evidence before using a result.</p>
  </Dialog>;
}
