// Test-only MCP stdio adapter. Run via node --import tsx tests/mcp-local.ts.
// Use the actual manifest and Forge GET handlers, with a synthetic installation,
// signed-in caller and Jira REST responses. No network listener or credentials.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { mock } from 'node:test';
import api, { type RequestInit, type Route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { parse } from 'yaml';
import * as agent from '../src/agent';
import { assignee } from './jira-fixture';
import { scenario } from './mcp-scenarios';
import { loadSnapshot } from './workflow-fixture';

// A workflow turn may start from the coordinator's private snapshot. There
// is deliberately no MCP argument or RPC method for switching the principal.
const state = process.argv[2] === '--snapshot' ? loadSnapshot(JSON.parse(readFileSync(process.argv[3], 'utf8'))) : undefined;
const fixture = state ?? scenario(process.argv[2] ?? 'checkout');
const context = { principal: { accountId: state?.viewer ?? assignee.viewer } };
Object.defineProperty(globalThis, '__forge_runtime__', {
  value: { appContext: { installationId: assignee.installation }, lambdaContext: {} },
});
mock.method(kvs, 'get', async (key: string) => {
  const entry = await (await fixture).store.get(key);
  return entry && { value: entry.value, createdAt: entry.createdAt, expireTime: new Date(entry.expiresAt).toISOString() };
});
mock.method(api, 'asUser', () => ({
  requestJira: async (route: Route, options: RequestInit) => {
    const { reader } = await fixture;
    const url = new URL(route.value, 'https://fixture.invalid');
    const signal = options.signal ?? new AbortController().signal;
    if ((options.method ?? 'GET') !== 'GET' || options.body) throw new Error('Expected GET');
    if (url.pathname === '/rest/api/3/issueLinkType') return Response.json(await reader.linkTypes(signal));
    if (url.pathname === '/rest/api/3/issue/picker') {
      return Response.json(await reader.searchIssues(url.searchParams.get('query') ?? '', signal));
    }
    const key = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/.exec(url.pathname)?.[1];
    if (key) return Response.json(await reader.issue(key, signal));
    throw new Error('Unexpected Jira request');
  },
}));

type Input = { type: string; description: string; required: boolean };
type Action = { key: string; actionVerb: string; function: string; description: string; inputs: Record<string, Input> };
const { modules } = parse(readFileSync(join(__dirname, '..', 'manifest.yml'), 'utf8'));
const handlers = new Map<string, (typeof agent)[keyof typeof agent]>();
const tools = modules['rovo:mcp'][0].tools.map((name: string) => {
  const action: Action = modules.action.find((item: Action) => item.key === name);
  const fn = modules.function.find((item: { key: string }) => item.key === action.function);
  const key = fn.handler.slice('agent.'.length) as keyof typeof agent;
  if (action.actionVerb !== 'GET' || !fn.handler.startsWith('agent.') || !Object.hasOwn(agent, key)) {
    throw new Error('Expected a read-only agent handler for ' + name);
  }
  handlers.set(name, agent[key]);
  const inputs = Object.entries(action.inputs);
  const properties = Object.fromEntries(inputs.map(([k, { type, description }]) => [k, { type, description }]));
  const required = inputs.filter(([, spec]) => spec.required).map(([k]) => k);
  return {
    name, description: action.description, annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
});

// Minimal line-delimited JSON-RPC for this local fixture, never a Forge entrypoint.
async function serve() {
  process.env.LANGASG_CONFIRMATION_SECRET = 'test-only-'.repeat(4);
  process.env.LANGASG_LIVE_VOTING = String((await fixture).voting);
  const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
  let initialized = false;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let id: string | number | null = null;
    const send = (body: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
    try {
      const message = JSON.parse(line);
      const { method, params } = message;
      if (message.id === undefined) continue;
      id = message.id;
      if (method === 'initialize') {
        initialized = true;
        send({ result: {
          protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} }, serverInfo: { name: 'langasg-fixture', version: '1.0.0' },
        } });
      } else if (method === 'ping') send({ result: {} });
      else if (!initialized) send({ error: { code: -32600, message: 'Initialize first' } });
      else if (method === 'tools/list') send({ result: { tools } });
      else if (method === 'tools/call') {
        const handler = handlers.get(params?.name);
        if (!handler) {
          send({ error: { code: -32602, message: 'Unknown fixture tool' } });
          continue;
        }
        const answer = await handler(params.arguments ?? {}, context);
        send({ result: { content: [{ type: 'text', text: JSON.stringify(answer) }], isError: !answer.ok } });
      } else send({ error: { code: -32601, message: 'Unknown method' } });
    } catch (error) {
      send({ error: { code: error instanceof SyntaxError ? -32700 : -32603, message: 'Fixture request failed' } });
    }
  }
}

void serve();
