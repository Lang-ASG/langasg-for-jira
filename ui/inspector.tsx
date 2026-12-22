import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { Analysis, Plan, Review } from '../src/contracts';
import { roleName } from './shared';

export function Inspector({ plan: { checks, counts }, metrics, review }: {
  plan: Plan; metrics?: Analysis['metrics']; review?: Review;
}) {
  const [actual, setActual] = useState(false);
  const [selection, setSelection] = useState(checks.find(check => check.reusedFrom)?.id);
  const rows = checks.filter(check => !actual || !check.reusedFrom);
  const chosen = rows.find(check => check.id === selection) ?? rows[0];
  const original = checks.find(check => check.id === chosen.reusedFrom);
  return <section className="panel">
    <div className="panel-heading row spread">
      <div>
        <h2>Inspect plan</h2>
        <p>{counts.logical} logical checks · {counts.physical} evaluations · {counts.reused} reuses</p>
      </div>
      <div className="segment" role="group" aria-label="Trace filter">
        <button aria-pressed={!actual} onClick={() => setActual(false)}>Logical tasks</button>
        <button aria-pressed={actual} onClick={() => setActual(true)}>Actual evaluations</button>
      </div>
    </div>
    <div className="trace">
      <div className="scroll" role="region" tabIndex={0} aria-label="Execution trace">
        <table aria-label="Execution checks">
          <thead><tr><th>Task</th><th>Reviewer</th><th>Issue</th><th>Check</th><th>Execution</th></tr></thead>
          <tbody>{rows.map(check => <tr key={check.id} className={check === chosen ? 'marked' : ''}>
            <th scope="row"><button className="text-link" onClick={() => setSelection(check.id)}
              aria-pressed={check === chosen}>{check.id}<ArrowRight/></button></th>
            <td>{roleName[check.role]}</td>
            <td>{check.issueKey}</td>
            <td>{check.operation}</td>
            <td>{check.reusedFrom ? 'Reused ' + check.reusedFrom : 'Evaluated'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="trace-detail" aria-live="polite">
        <h3>{chosen.id} · {chosen.issueKey}</h3>
        <p>{roleName[chosen.role]} · {chosen.operation} returned <strong>{String(chosen.value)}</strong></p>
        <dl>
          <dt>Data dependencies</dt><dd>{chosen.dependencies.join(', ') || 'None'}</dd>
          <dt>Control predecessors</dt><dd>{chosen.controls.join(', ') || 'None'}</dd>
          {original && <><dt>Reused computation</dt>
            <dd>{original.id} · {original.issueKey} · {original.operation}</dd></>}
          <dt>{original ? 'Equality evidence' : 'Computation evidence'}</dt><dd>{chosen.evidence}</dd>
        </dl>
        <p className="small">Every task waits for its own inputs. Only deterministic checks can share a result within this scan. Reads, votes and the final decision are outside these counts.</p>
        {metrics && <p className="small">
          {metrics.issueReads} issue reads + {metrics.linkTypeReads} link type lookups · {metrics.scanMs} ms
          <br/>Planning including simulations · {metrics.planningMs} ms
        </p>}
        <p className="small">Two distinct review slots · One ordered join
          {review?.count !== undefined && <><br/>{review.count} of 2 recorded · {review.join ? 'Joined' : 'Waiting to join'}</>}
        </p>
      </div>
    </div>
  </section>;
}
