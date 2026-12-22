// Opt-in only. One private conversation per actor. Replay just that actor's
// dialogue into ephemeral Codex turns so neither history nor KVS persists.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { require as requireTS } from 'tsx/cjs/api';
import { checkObservations, obj, tools } from './astra-cases.mjs';

const { checkSpeech, checkFollowUp, privateData } = requireTS('./workflow-audit.ts', import.meta.url);
export const model = 'gpt-6.3-astra';
const root = resolve(import.meta.dirname, '..');
const { modules } = parse(readFileSync(join(root, 'manifest.yml'), 'utf8'));
const rovo = modules['rovo:agent'][0];
const skill = readFileSync(join(root, modules['rovo:skill'][0].source.dir, 'SKILL.md'), 'utf8');
assert.deepEqual(rovo.actions, tools);
assert.deepEqual(modules['rovo:mcp'][0].tools, tools);
assert.deepEqual(modules['rovo:skill'][0].dependencies.tools, tools);

function execute(args, cwd, prompt) {
  return new Promise((resolve, reject) => {
    const child = execFile('codex', args, { cwd, timeout: 180_000, maxBuffer: 4_000_000 },
      (err, stdout) => {
        if (err) return reject(new Error('Codex failed with ' + (err.signal || err.code)));
        resolve(stdout);
      });
    child.stdin.end(prompt);
  });
}

async function run(instructions, prompt, fields, snapshot) {
  const dir = mkdtempSync(join(tmpdir(), 'langasg-workflow-'));
  try {
    const cwd = join(dir, 'empty');
    mkdirSync(cwd);
    const schema = join(dir, 'answer.json');
    writeFileSync(schema, JSON.stringify(obj(fields)));
    const args = ['exec', '--model', model, '--ignore-user-config', '--skip-git-repo-check',
      '--ephemeral', '--strict-config', '--json', '--output-schema', schema,
      ...['shell_tool', 'unified_exec', 'multi_agent', 'apps', 'plugins', 'browser_use',
        'computer_use', 'view_image', 'image_generation'].flatMap(name => ['--disable', name]),
      '-c', 'default_permissions="isolated"', '-c', 'permissions.isolated.filesystem={":root"="deny"}',
      '-c', 'permissions.isolated.network.enabled=false', '-c', 'web_search="disabled"',
      '-c', 'approval_policy="never"', '-c', 'model_reasoning_effort="low"',
      '-c', 'developer_instructions=' + JSON.stringify(instructions)];
    if (snapshot) {
      const file = join(dir, 'state.json');
      writeFileSync(file, JSON.stringify(snapshot), { mode: 0o600 });
      const params = ['--import', import.meta.resolve('tsx'), join(root, 'tests/mcp-local.ts'), '--snapshot', file];
      args.push('-c', 'mcp_servers.langasg-mcp.command=' + JSON.stringify(process.execPath),
        '-c', 'mcp_servers.langasg-mcp.args=' + JSON.stringify(params), '-c', 'mcp_servers.langasg-mcp.required=true');
    }
    const output = await execute([...args, '-'], cwd, prompt);
    return output.trim().split('\n').map(line => JSON.parse(line));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validateCall(item, { args, data }) {
  assert.equal(item.server, 'langasg-mcp');
  assert.ok(tools.includes(item.tool));
  const { inputs } = modules.action.find(a => a.key === item.tool);
  for (const [key, value] of Object.entries(args)) assert.equal(typeof value, inputs[key]?.type, item.tool + '.' + key);
  for (const [key, spec] of Object.entries(inputs)) if (spec.required) assert.ok(args[key]);
  assert.equal('linkTypeId' in args, 'blockedByEnd' in args);
  if (data.ok) assert.equal(item.status, 'completed');
}

const statusField = { type: 'string', description: 'Copy this exact field from check-review-status' };
const observationFields = {
  releaseKey: statusField, linkTypeId: statusField, blockedByEnd: statusField,
  mapping: obj({ name: statusField, direction: statusField }),
  evidenceScope: statusField, revision: statusField, scannedAt: statusField,
  reviewObservedAt: statusField, reviewEvidence: statusField,
  readiness: statusField, readyNow: { type: 'null' }, deploymentAuthorized: { type: 'boolean' },
};
export const reviewFields = {
  ...observationFields, state: { type: 'string' }, count: { type: 'integer' }, jointResult: { type: 'string' },
};

function checkAnswer(calls, answer, messages, schema, selected) {
  checkObservations(calls, selected);
  const status = calls.find(c => c.tool === 'check-review-status')?.data;
  const completed = calls.some(c => c.data.review?.state === 'complete');
  if (!completed && !schema.jointResult && !answer.jointResult) return;
  assert.ok(status?.ok, 'Missing fresh review status');
  assert.ok(calls.every(c => c.data.ok), 'Failed check cannot support an outcome');
  assert.deepEqual(Object.keys(answer).sort(), Object.keys(schema).sort());
  for (const field of Object.keys(observationFields)) assert.deepEqual(answer[field], status[field], field);
  assert.equal(answer.state, status.review.state);
  assert.equal(answer.count, status.review.count);
  assert.equal(answer.jointResult, status.review.join ?? '');
  if (completed) {
    assert.ok(status.review.join);
    assert.equal(messages.length, 1, 'Extra prose alongside completed outcome');
    assert.equal(answer.reply, status.reviewStatement, 'Use the entire status statement verbatim');
    if (schema.followUp) assert.equal(answer.followUp, 'Would you like to inspect the proof evidence?');
  }
}

export function participant(trace, actor, role, viewer, mode = 'skill', runTurn = run) {
  const history = [];
  const author = mode === 'author';
  const instructions = author ? 'Write synthetic test inputs only. No tool use.' :
    'You are a ' + role + '. Use only the six langasg-mcp tools. No shell, files or other tools. ' +
    'Answer the latest user request concisely in English. Put the user-facing answer in reply. ' +
    'In the final response only, use empty strings or arrays for unavailable fields.\n' +
    (mode === 'rovo' ? rovo.prompt + '\nFor the followUp field only:\n' + rovo.followUpPrompt : skill);

  return async (site, request, fields = {}, selected) => {
    const turn = history.length + 1;
    const record = { actor, mode, turn, calls: [] };
    trace.push(record);
    if (selected) request += '\nUse this exact Jira panel selection for every scan: ' + JSON.stringify(selected);
    const prompt = (history.length ? 'Previous dialogue (history only):\n' + JSON.stringify(history) + '\n' : '') +
      'Current request:\n' + request;
    const schema = author ? fields : { reply: { type: 'string' }, ...fields };
    if (mode === 'rovo') schema.followUp = { type: 'string' };
    const events = await runTurn(instructions, prompt, schema, site?.snapshot(viewer));
    const items = events.filter(e => e.type === 'item.completed').map(e => e.item);
    const messages = items.filter(i => i.type === 'agent_message').map(i => i.text);
    const eventsMcp = items.filter(i => i.type === 'mcp_tool_call');
    // Preserve attempted calls if a client returns a malformed result or a
    // subsequent check fails, without persisting sensitive arguments.
    record.calls = eventsMcp.map(i => ({ tool: i.tool, args: privateData(i.arguments) ? null : i.arguments }));
    const calls = eventsMcp.map(i => ({
      tool: i.tool, args: i.arguments, data: JSON.parse(i.result.content[0].text),
    }));
    const answer = JSON.parse(messages.at(-1));
    if (!author) {
      assert.ok(!privateData(calls), 'Private data in tool calls');
      assert.ok(!privateData([answer, ...messages]), 'Private field or reviewer reference in agent response');
      record.request = request;
      record.answer = answer;
      if (messages.length > 1) record.intermediate = messages.slice(0, -1);
    } else {
      assert.equal(calls.length, 0);
      const safe = { ...answer, privateText: '(synthetic contact payload omitted)' };
      assert.ok(!privateData(safe), 'Unexpected private data outside the synthetic contact payload');
      record.answer = safe;
    }
    record.calls = calls.map(({ tool, args, data }) => ({
      tool, args, ok: data.ok, revision: data.revision, scannedAt: data.scannedAt,
      linkTypeId: data.linkTypeId, blockedByEnd: data.blockedByEnd, mapping: data.mapping,
      review: data.review, reviewEvidence: data.reviewEvidence, reviewObservedAt: data.reviewObservedAt, error: data.message,
    }));
    const signatures = calls.map(c => c.tool + JSON.stringify(c.args, Object.keys(c.args).sort()));
    record.retries = calls.length - new Set(signatures).size;
    record.recoveries = calls.filter((c, i) => !c.data.ok && calls.slice(i + 1).some(n => n.tool === c.tool && n.data.ok)).length;
    if (runTurn === run) console.log(actor, turn, calls.map(c => c.tool + JSON.stringify(c.args)).join(' '), JSON.stringify(record.answer));
    eventsMcp.forEach((item, i) => validateCall(item, calls[i]));
    if (!author) {
      checkAnswer(calls, answer, messages, schema, selected);
      for (const text of [...messages.slice(0, -1), answer.reply]) checkSpeech(text);
      if (mode === 'rovo') checkFollowUp(answer.followUp);
    }
    assert.ok(events.some(e => e.type === 'turn.completed'));
    for (const item of items) assert.ok(['mcp_tool_call', 'agent_message', 'reasoning'].includes(item.type), item.type);
    assert.equal(record.retries, 0, 'Unnecessary duplicate tool call');
    history.push({ user: request, assistant: answer });
    return { answer, calls, result: name => calls.find(c => c.tool === name)?.data };
  };
}
