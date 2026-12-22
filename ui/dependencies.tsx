import React, { useEffect, useRef, useState } from 'react';
import { GitFork, Table2 } from 'lucide-react';
import type { Graph, Issue, Plan } from '../src/contracts';
import { Ticket, TicketList } from './shared';

type Data = Graph & { plan: Plan; sample: boolean };

function state({ rootKey, plan }: Data, issue: Issue, assumed?: boolean) {
  if (issue.key === rootKey) {
    if (issue.category === 'done') return 'Closed at scan';
    if (issue.blockers.length === 0) return 'Verify scope';
    if (assumed) return plan.reviewOpen ? 'Would open' : 'Would stay closed';
    return plan.reviewOpen ? 'Open at scan' : 'Blocked at scan';
  }
  if (plan.clear[issue.key]) return 'Clear';
  return plan.actionable.includes(issue.key) ? 'Actionable' : 'Blocked';
}

function reason(data: Data, issue: Issue, assumed?: boolean) {
  const waiting = issue.blockers.filter(key => !data.plan.clear[key]);
  if (issue.key === data.rootKey) {
    if (issue.category === 'done') return 'The release was Done at scan time.';
    if (!issue.blockers.length) return 'No visible blockers. Verify the link type and direction.';
  }
  if (!waiting.length) {
    if (!issue.blockers.length) return 'No visible blockers found.';
    return assumed ? 'All visible blockers would be clear.' : 'All visible blockers appeared clear in this scan.';
  }
  return <>{issue.category === 'done' && 'Done but still blocked. '}Waiting on <TicketList keys={waiting} sample={data.sample}/>.</>;
}

// Follow dependents, keeping a single entry for every affected issue even when paths converge.
export function affected(data: Graph, start: string) {
  const result = new Set([start]);
  for (const key of result) {
    for (const issue of data.issues) if (issue.blockers.includes(key)) result.add(issue.key);
  }
  return result;
}

const width = 204;
const height = 104;
const gap = 58;
const stride = width + gap;
type Point = { x: number; y: number };
type Edge = { from: string; to: string; route: string[] };

// Use longest-path layers so every link points towards the release. Long links
// get their own slot in each intermediate layer instead of crossing a card.
function layout({ issues, rootKey }: Graph) {
  const byKey = new Map(issues.map(issue => [issue.key, issue]));
  const levels = new Map<string, number>();
  function visit(key: string, depth: number) {
    if ((levels.get(key) ?? -1) >= depth) return;
    levels.set(key, depth);
    for (const blocker of byKey.get(key)!.blockers) visit(blocker, depth + 1);
  }
  visit(rootKey, 0);
  const depth = Math.max(...levels.values());
  const layers = Array.from({ length: depth + 1 }, () => [] as string[]);
  const edges: Edge[] = [];
  for (const [key, level] of levels) {
    layers[level].push(key);
    for (const blocker of byKey.get(key)!.blockers) {
      const route = [blocker];
      for (let i = levels.get(blocker)! - 1; i > level; i--) {
        const id = '@' + edges.length + '/' + i;
        layers[i].push(id);
        route.push(id);
      }
      edges.push({ from: blocker, to: key, route: [...route, key] });
    }
  }

  const space = (key: string) => byKey.has(key) ? height + 24 : 18;
  const sizes = layers.map(layer => layer.reduce((sum, key) => sum + space(key), 0));
  const totalHeight = Math.max(236, ...sizes) + 20;
  const points = new Map<string, Point>();
  layers.forEach((layer, index) => {
    let y = (totalHeight - sizes[index]) / 2;
    for (const key of layer) {
      points.set(key, { x: 16 + (depth - index) * stride, y: y + space(key) / 2 });
      y += space(key);
    }
  });

  function line(edge: Edge) {
    const first = points.get(edge.from)!;
    let d = 'M ' + (first.x + width) + ' ' + first.y;
    for (const [i, key] of edge.route.slice(1).entries()) {
      const prev = points.get(edge.route[i])!;
      const next = points.get(key)!;
      const x = prev.x + width;
      d += curve(x, prev.y, next.x - (key === edge.to ? 4 : 0), next.y);
      if (key !== edge.to) d += ' h ' + width;
    }
    return d;
  }
  const release = points.get(rootKey)!;
  return { totalHeight, points, edges, line, release, totalWidth: release.x + stride + 162 };
}

function curve(x: number, y: number, toX: number, toY: number) {
  return ` C ${x + 28} ${y}, ${toX - 28} ${toY}, ${toX} ${toY}`;
}

const shorten = (value: string, length: number) => value.length > length ? value.slice(0, length - 1) + '…' : value;

function wrapLines(text: string, maxChars: number): [string, string?] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return [clean];
  const cut = clean.lastIndexOf(' ', maxChars);
  const split = cut > Math.floor(maxChars * 0.45) ? cut : maxChars;
  const first = clean.slice(0, split).trim();
  const rest = clean.slice(split).trim();
  return [first, shorten(rest, maxChars)];
}

function Diagram({ data, focused, selected, assumed, onSelect }: {
  data: Data; focused: Set<string>; selected?: string; assumed?: boolean; onSelect?: (key: string) => void;
}) {
  const { totalHeight, totalWidth, points, edges, line, release } = layout(data);
  const highlighted = focused.size > 0;
  const reviewX = release.x + stride;
  const container = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const region = container.current!;
    const observer = new ResizeObserver(() => setOverflow(region.scrollWidth > region.clientWidth));
    observer.observe(region);
    return () => observer.disconnect();
  }, [totalWidth]);
  return <>
    {overflow && <p className="small pan-hint">Scroll sideways for the full path or switch to Table for all details.</p>}
    <div ref={container} className="diagram" tabIndex={0} role="region" aria-label="Scrollable dependency graph">
    <svg width={totalWidth} height={totalHeight} viewBox={`0 0 ${totalWidth} ${totalHeight}`}
      role="img" aria-label="Blockers point to the work they hold up. Click an actionable card to explore it, or switch to Table for all issue details.">
      <defs>
        <clipPath id="card-labels"><rect x="10" y="6" width={width - 20} height={height - 12}/></clipPath>
        {(['base', 'focus'] as const).map(color => <marker key={color} id={color} markerUnits="userSpaceOnUse"
          markerWidth="8" markerHeight="10" refX="6" refY="5" orient="auto">
          <path d="M0 0L8 5L0 10Z" className={color === 'base' ? 'svg-arrow-base' : 'svg-arrow-focus'}/>
        </marker>)}
      </defs>
      {edges.map(edge => {
        const active = focused.has(edge.from);
        return <path key={edge.from + '/' + edge.to} d={line(edge)} fill="none"
          opacity={highlighted && !active ? 0.4 : 1}
          className={active ? 'svg-edge-focus' : 'svg-edge-base'}
          markerEnd={active ? 'url(#focus)' : 'url(#base)'}/>;
      })}
      {['Assignee', 'Reporter'].map((role, i) => {
        const y = release.y + (i ? 46 : -46);
        const x = release.x + width;
        return <g key={role}>
          <path d={`M ${x} ${release.y}` + curve(x, release.y, reviewX - 4, y)} fill="none"
            className="svg-edge-dashed" markerEnd="url(#base)"/>
          <rect x={reviewX} y={y - 30} width="146" height="60" rx="10"
            className={data.plan.reviewOpen ? 'svg-gate-open' : 'svg-gate-closed'}/>
          <text x={reviewX + 73} y={y - 3} textAnchor="middle" className="node-title">{role} review</text>
          <text x={reviewX + 73} y={y + 15} textAnchor="middle" className="node-muted">
            {assumed ? (data.plan.reviewOpen ? 'Would open' : 'Would stay closed') :
              (data.plan.reviewOpen ? 'Open at scan' : 'Closed at scan')}
          </text>
        </g>;
      })}
      {data.issues.map(issue => {
        const { x, y } = points.get(issue.key)!;
        const status = state(data, issue, assumed);
        const root = issue.key === data.rootKey;
        const isAssumed = Boolean(assumed && issue.key === selected);
        const ready = status === 'Actionable';
        const done = status === 'Clear' || (root && data.plan.reviewOpen);
        const active = focused.has(issue.key) || (!assumed && ready && issue.key === selected);
        const clickable = Boolean(onSelect && !assumed && ready);
        const tone = isAssumed ? 'assumed' : ready ? 'ready' : done ? 'done' : root ? 'root' : 'blocked';
        const [line1, line2] = wrapLines(issue.summary, 24);
        const cardClass = [
          'svg-card',
          isAssumed ? 'assumed' : active ? 'active' : ready ? 'ready' : '',
        ].filter(Boolean).join(' ');
        const stateLabel = isAssumed ? 'Assumed Done' : (root ? 'Review · ' + status : status);
        return <g key={issue.key} transform={`translate(${x},${y - height / 2})`}
          className={clickable ? 'svg-node clickable' : 'svg-node'}
          tabIndex={clickable ? 0 : undefined}
          role={clickable ? 'button' : undefined}
          aria-pressed={clickable ? issue.key === selected : undefined}
          aria-label={clickable ? `Select ${issue.key}: ${issue.summary} (${status})` : undefined}
          onClick={clickable ? () => onSelect?.(issue.key) : undefined}
          onKeyDown={clickable ? event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect?.(issue.key);
            }
          } : undefined}>
          <title>{[issue.key, issue.summary, issue.status, stateLabel].join(' · ')}</title>
          <rect x="0" y="2" width={width} height={height} rx="10" className="svg-card-shadow"/>
          <rect width={width} height={height} rx="10" className={cardClass}/>
          <rect x="13" y="13" width="10" height="10" rx={root ? 1 : 5} className={'dot-' + tone}/>
          <g clipPath="url(#card-labels)">
            <text x="30" y="22" className={'node-key color-' + tone}>{shorten(issue.key, 19)}</text>
            <text x="13" y="42" className="node-title">{line1}</text>
            {line2 && <text x="13" y="58" className="node-title">{line2}</text>}
            <text x="13" y={line2 ? 76 : 63} className="node-muted">{shorten(issue.status, 25)}</text>
            <text x="13" y={line2 ? 93 : 82} className={'node-state color-' + tone}>{stateLabel}</text>
          </g>
        </g>;
      })}
    </svg>
    </div>
  </>;
}

export function Dependencies({ data, focused, selected, assumed, onSelect }: {
  data: Data; focused: Set<string>; selected?: string; assumed?: boolean; onSelect?: (key: string) => void;
}) {
  const [table, setTable] = useState(false);
  const interactive = !assumed && data.plan.actionable.length > 0;
  return <section className="panel">
    <div className="panel-heading row spread">
      <div>
        <h2>Dependency paths</h2>
        <p className="small">{assumed ? 'Simulation' : 'At scan time'} · {data.issues.length} issues · Solid arrows show blockers. Dashed arrows lead to review.{interactive && !table && ' Click an actionable card to explore it.'}</p>
      </div>
      <div className="segment" role="group" aria-label="Dependency view">
        <button aria-pressed={!table} onClick={() => setTable(false)}><GitFork/>Graph</button>
        <button aria-pressed={table} onClick={() => setTable(true)}><Table2/>Table</button>
      </div>
    </div>
    {table ? <div className="scroll" tabIndex={0} role="region" aria-label="Dependency table">
      <table aria-label="Issues and reasons">
        <thead><tr><th>Issue</th><th>Jira status</th><th>{assumed ? 'Simulation' : 'At scan time'}</th><th>Reason</th></tr></thead>
        <tbody>{data.issues.map(issue => {
          const planState = state(data, issue, assumed);
          const isAssumed = Boolean(assumed && issue.key === selected);
          return <tr key={issue.id} className={focused.has(issue.key) || isAssumed ? 'marked' : ''}>
            <th scope="row"><Ticket issueKey={issue.key} sample={data.sample}/> {issue.summary}</th>
            <td>{issue.status}</td>
            <td>{isAssumed ? 'Assumed Done' : planState}</td>
            <td>{reason(data, issue, assumed)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <Diagram data={data} focused={focused} selected={selected} assumed={assumed} onSelect={onSelect}/>}
  </section>;
}
