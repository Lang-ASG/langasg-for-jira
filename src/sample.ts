import type { Analysis, Mapping } from './contracts';
import { checkoutGraph, plan } from './planner';

export function sample(): Analysis {
  const graph = checkoutGraph();
  const mapping: Mapping = {
    id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks', end: 'inwardIssue',
  };
  return {
    ok: true, sample: true, ...graph, mapping, revision: 'checkout-example',
    scannedAt: new Date().toISOString(), review: { state: 'disabled' },
    plan: plan(graph, { installation: 'sample', viewer: 'sample', scenario: 'checkout' }),
  };
}
