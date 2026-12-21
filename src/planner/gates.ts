// Gate equality is extensional. Compare the whole function on the bounded
// domain, never just the answer observed on today's Jira snapshot.
export type Gate = 'allClear' | 'noOpen' | 'anyClear';

export function evaluateGate(gate: Gate, inputs: readonly boolean[]): boolean {
  switch (gate) {
    case 'allClear': return inputs.every(value => value);
    case 'noOpen': return !inputs.some(value => !value);
    case 'anyClear': return inputs.some(value => value);
    default: throw new Error('Unsupported gate');
  }
}

export function truthTable(gate: Gate, arity: number): string {
  if (!Number.isInteger(arity) || arity < 0 || arity > 8) {
    throw new Error('Gate arity must be between zero and eight');
  }
  let table = '';
  for (let row = 0; row < (1 << arity); row++) {
    const inputs = Array.from({ length: arity }, (_, i) => Boolean(row & (1 << (arity - 1 - i))));
    table += evaluateGate(gate, inputs) ? '1' : '0';
  }
  return table;
}
