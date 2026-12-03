/*
 * The switchboard's core: secrets, MCP replies, the tab relay, the static allowlist,
 * the settings check and log masking. Run with `npm test`.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSwitchboard } from '../server.js';
import { configFrom, peopleFrom, ConfigError } from '../lib/config.js';
import { maskPhones, memoryLog } from '../lib/log.js';
import { isServable } from '../lib/static.js';

const SECRET = 's'.repeat(40);
const TAB_KEY = 'k'.repeat(30);
const PEOPLE = { caller: { name: 'Mr. A. Example', title: 'Mr. Example', phone: '(407) 555-0190', car: { plate: 'ABC D12', make: 'Ford', model: 'Explorer' } } };

let board;
let base;
let logged;

before(async () => {
  logged = memoryLog();
  board = createSwitchboard(configFrom({ MCP_SECRET: SECRET, TAB_KEY }, PEOPLE), { log: logged, tabTimeoutMs: 200 });
  const port = await board.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
});

after(() => board.close());

/** One JSON-RPC request to an MCP endpoint, the way ElevenLabs sends it. */
function mcp(body, auth = `Bearer ${SECRET}`, path = '/mcp/test') {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (auth) headers.Authorization = auth;
  return fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
}

/** A stand-in prototype tab. Resolves once the switchboard has said hello. */
function connectTab(key = TAB_KEY) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/tab?key=${encodeURIComponent(key)}`);
    ws.messages = [];
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      ws.messages.push(msg);
      if (msg.type === 'hello') resolve(ws);
      if (msg.type === 'request' && ws.answer) ws.answer(msg);
    };
    ws.onerror = () => reject(new Error('refused'));
    ws.onclose = () => reject(new Error('closed'));
  });
}

const closed = (ws) => new Promise((resolve) => {
  if (ws.readyState === WebSocket.CLOSED) resolve();
  else ws.addEventListener('close', () => resolve(), { once: true });
});

describe('secrets', () => {
  test('an MCP request without the secret is refused', async () => {
    const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null);
    assert.equal(res.status, 401);
  });

  test('a wrong secret is refused', async () => {
    const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, `Bearer ${'x'.repeat(40)}`);
    assert.equal(res.status, 401);
  });

  test('the secret works with or without "Bearer "', async () => {
    for (const auth of [`Bearer ${SECRET}`, SECRET]) {
      const res = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, auth);
      assert.equal(res.status, 200);
    }
  });

  test('a tab with the wrong key is refused', async () => {
    await assert.rejects(connectTab('wrong-key'));
  });

  test('refusals are logged without the secret', () => {
    assert.ok(logged.lines.some((l) => l.includes('refused')));
    assert.ok(!logged.lines.some((l) => l.includes(SECRET) || l.includes('x'.repeat(40))));
  });
});

describe('MCP replies', () => {
  test('initialize, tools/list and tools/call all come back as plain JSON', async () => {
    const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    assert.match(init.headers.get('content-type'), /^application\/json/);
    assert.equal((await init.json()).result.serverInfo.name, 'aftersales-test');

    const list = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.match(list.headers.get('content-type'), /^application\/json/);
    assert.deepEqual((await list.json()).result.tools.map((t) => t.name), ['get_demo_date']);

    const call = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_demo_date', arguments: {} } });
    assert.match(call.headers.get('content-type'), /^application\/json/);
    assert.match((await call.json()).result.content[0].text, /November 4, 2026/);
  });

  test('each agent has its own endpoint, and each needs the secret', async () => {
    for (const name of ['inbound', 'swap', 'approval']) {
      const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }, undefined, `/mcp/${name}`);
      assert.equal((await init.json()).result.serverInfo.name, `aftersales-${name}`);
      assert.equal((await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, null, `/mcp/${name}`)).status, 401);
    }
  });

  test('a request for a stream gets 405', async () => {
    const res = await fetch(`${base}/mcp/test`, { headers: { Authorization: `Bearer ${SECRET}`, Accept: 'text/event-stream' } });
    assert.equal(res.status, 405);
  });
});

describe("the agents' tools", () => {
  const list = async (name) => (await (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, undefined, `/mcp/${name}`)).json()).result.tools;
  const call = async (name, tool, args = {}) => (await (await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } }, undefined, `/mcp/${name}`)).json()).result;

  test('each endpoint lists only its own tools', async () => {
    assert.deepEqual((await list('inbound')).map((t) => t.name), ['find_customer', 'add_customer', 'start_booking', 'find_slot', 'confirm_booking']);
    assert.deepEqual((await list('swap')).map((t) => t.name), ['get_swap_options', 'answer_swap']);
    assert.deepEqual((await list('approval')).map((t) => t.name), ['get_finding', 'find_return_slot', 'answer_finding']);
  });

  // The description is all the model reads, so each says when to call the tool, and each input what it looks like.
  test('every tool says when to call it, and every input what it is', async () => {
    const vague = [];
    for (const name of ['inbound', 'swap', 'approval']) {
      for (const t of await list(name)) {
        if (t.description.length < 60) vague.push(t.name);
        for (const [input, schema] of Object.entries(t.inputSchema.properties || {})) if (!schema.description) vague.push(`${t.name}.${input}`);
      }
    }
    assert.deepEqual(vague, []);
  });

  test("a call goes to the tab, with the conversation, and the tab's answer comes back as text", async () => {
    const ws = await connectTab();
    ws.answer = (msg) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, result: { found: true, name: 'Mr. A. Example' } }));
    const r = await call('inbound', 'find_customer');
    assert.deepEqual(JSON.parse(r.content[0].text), { found: true, name: 'Mr. A. Example' });
    assert.equal(r.isError, undefined);
    const sent = ws.messages.filter((m) => m.type === 'request').pop();
    assert.deepEqual(sent.params, { conversationId: null, name: 'find_customer', args: {} });

    board.calls.swap = 'conv-7';
    await call('swap', 'answer_swap', { option: 2 });
    assert.deepEqual(ws.messages.filter((m) => m.type === 'request').pop().params, { conversationId: 'conv-7', name: 'answer_swap', args: { option: 2 } });
    board.calls.swap = null;
    ws.close();
    await closed(ws);
  });

  test("the tab's refusal reaches the agent word for word", async () => {
    const ws = await connectTab();
    ws.answer = (msg) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, error: { message: 'Call find_customer first.' } }));
    const r = await call('inbound', 'find_slot', { accepted_extras: [] });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'Call find_customer first.');
    ws.close();
    await closed(ws);
  });

  test('with no tab, the agent is told to apologize and end the call', async () => {
    const r = await call('approval', 'get_finding');
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /call them back/);
  });

  test("the caller's details never reach the log", async () => {
    const ws = await connectTab();
    ws.answer = (msg) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, result: { added: true } }));
    await call('inbound', 'add_customer', { name: 'Jordan Lee', plate: 'NEW 123', make: 'Honda', model: 'Civic' });
    assert.ok(logged.lines.some((l) => l.includes('tools/call add_customer')));
    assert.ok(!logged.lines.some((l) => /Jordan|NEW 123/.test(l)));
    ws.close();
    await closed(ws);
  });
});

describe('the tab relay', () => {
  test('with no tab, a request fails straight away', async () => {
    const t0 = Date.now();
    await assert.rejects(board.tab.request('ping'), { code: 'no-tab' });
    assert.ok(Date.now() - t0 < 100);
  });

  test('the tab gets hello with the people, and requests reach it and come back', async () => {
    const ws = await connectTab();
    assert.deepEqual(ws.messages[0], { type: 'hello', people: PEOPLE });
    ws.answer = (msg) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, result: { echoed: msg.params } }));
    assert.deepEqual(await board.tab.request('echo', { a: 1 }), { echoed: { a: 1 } });
    ws.close();
    await closed(ws);
  });

  test("the tab's own errors come back as errors", async () => {
    const ws = await connectTab();
    ws.answer = (msg) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, error: { message: 'No such booking' } }));
    await assert.rejects(board.tab.request('book'), { code: 'tab-error', message: 'No such booking' });
    ws.close();
    await closed(ws);
  });

  test('a silent tab times out', async () => {
    const ws = await connectTab();
    await assert.rejects(board.tab.request('slow'), { code: 'timeout' });
    ws.close();
    await closed(ws);
  });

  test('a newer tab replaces the older one, and its waiting requests fail', async () => {
    const first = await connectTab();
    // Listen for the failure now: it happens while the second tab is still connecting.
    const waiting = assert.rejects(board.tab.request('slow', {}, { timeoutMs: 2000 }), { code: 'tab-gone' });
    const second = await connectTab();
    await waiting;
    await closed(first);
    assert.equal(board.tab.connected, true);
    second.close();
    await closed(second);
  });

  test('events from the tab reach the switchboard', async () => {
    const ws = await connectTab();
    const got = new Promise((resolve) => board.tab.once('event', (event, data) => resolve({ event, data })));
    ws.send(JSON.stringify({ type: 'event', event: 'advisor-approved', data: { id: 7 } }));
    assert.deepEqual(await got, { event: 'advisor-approved', data: { id: 7 } });
    ws.close();
    await closed(ws);
  });
});

describe('the prototype files', () => {
  test('the page, its CSS and JS, and the test page are served', async () => {
    for (const path of ['/', '/index.html', '/css/app.css', '/js/call.js', '/tests/scenarios.html']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200, path);
    }
    assert.match((await fetch(`${base}/js/call.js`)).headers.get('content-type'), /javascript/);
  });

  test('secrets, the repo and anything else are not', async () => {
    for (const path of ['/switchboard/.env', '/switchboard/people.json', '/.git/config', '/.gitignore', '/README.md', '/docs/superpowers/plans/2026-12-03-live-voice-agent-plan.md', '/js/../switchboard/.env', '/js/%2e%2e/switchboard/.env', '/js/..%2fswitchboard%2f.env']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 404, path);
    }
    assert.equal(isServable('/js/..\\switchboard\\.env'), false);
  });
});

describe('settings', () => {
  test('a missing secret stops the switchboard, naming the setting', () => {
    assert.throws(() => configFrom({ TAB_KEY }), (err) => err instanceof ConfigError && /MCP_SECRET/.test(err.message) && !/TAB_KEY/.test(err.message));
    assert.throws(() => configFrom({ MCP_SECRET: 'short', TAB_KEY }), /MCP_SECRET/);
  });

  test('people.json is checked field by field', () => {
    assert.throws(() => peopleFrom({ caller: { name: 'A', title: 'B', phone: '1', car: { plate: 'P', make: 'M' } } }), /caller.*car\.model/);
    assert.equal(peopleFrom({}), null);
    assert.deepEqual(Object.keys(peopleFrom(PEOPLE)), ['caller']);
  });
});

describe('logs', () => {
  test('phone numbers keep only their last four digits', () => {
    assert.equal(maskPhones('Call from +14075550123 ended'), 'Call from •••0123 ended');
    assert.equal(maskPhones('Dialing (407) 555-0191 now'), 'Dialing •••0191 now');
    assert.equal(maskPhones('Dialing +1 (407) 555-0191'), 'Dialing •••0191');
    assert.equal(maskPhones('Booked 2026-11-06 at 9:30'), 'Booked 2026-11-06 at 9:30');
  });
});
