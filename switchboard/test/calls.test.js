/*
 * Phone calls: the call-start webhook, watching a call, and hanging up from the screen.
 * ElevenLabs is played by stand-ins: a fake watcher for the switchboard's tests, and a
 * local WebSocket server for the monitor's.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { createSwitchboard } from '../server.js';
import { configFrom } from '../lib/config.js';
import { openingFor } from '../lib/callstart.js';
import { memoryLog } from '../lib/log.js';
import { lineOf, watchCall } from '../lib/monitor.js';

const SECRET = 's'.repeat(40);
const TAB_KEY = 'k'.repeat(30);
const NUMBER = '+14075550190';

let board;
let base;
let logged;
let watches;
let tab;

/** Records each call the switchboard watches, and lets a test play ElevenLabs' side. */
function fakeWatch(opts) {
  const w = { ...opts, ended: 0, stopped: 0, end() { w.ended++; }, stop() { w.stopped++; } };
  watches.push(w);
  return w;
}

before(async () => {
  logged = memoryLog();
  board = createSwitchboard(configFrom({ MCP_SECRET: SECRET, TAB_KEY, ELEVENLABS_API_KEY: 'test-key' }), { log: logged, tabTimeoutMs: 200, ringTimeoutMs: 200, watchCall: fakeWatch });
  base = `http://127.0.0.1:${await board.listen(0, '127.0.0.1')}`;
});

after(() => board.close());

beforeEach(() => {
  watches = [];
  board.calls.inbound = null;
});

/** The webhook request, the way ElevenLabs sends it. */
function callStart(body = {}, auth = `Bearer ${SECRET}`) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = auth;
  return fetch(`${base}/call-start`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ caller_id: NUMBER, called_number: '+14075550100', agent_id: 'agent_1', call_sid: 'CA1', conversation_id: 'conv_1', ...body }),
  });
}

/** A stand-in prototype tab that answers call-ringing with `answer`. */
function connectTab(answer) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/tab?key=${TAB_KEY}`);
    ws.messages = [];
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      ws.messages.push(msg);
      if (msg.type === 'hello') resolve(ws);
      if (msg.type === 'request' && ws.answer) ws.answer(msg);
    };
    ws.answer = answer;
    ws.onerror = () => reject(new Error('refused'));
  });
}

const reply = (ws, msg, result) => ws.send(JSON.stringify({ type: 'reply', id: msg.id, result }));
const events = (ws, name) => ws.messages.filter((m) => m.type === 'event' && m.event === name).map((m) => m.data);
const settle = () => new Promise((r) => setTimeout(r, 50));

describe('the call-start webhook', () => {
  after(() => tab && tab.close());

  test('it needs the secret, and a POST', async () => {
    assert.equal((await callStart({}, null)).status, 401);
    assert.equal((await callStart({}, `Bearer ${'x'.repeat(40)}`)).status, 401);
    assert.equal((await fetch(`${base}/call-start`, { headers: { Authorization: `Bearer ${SECRET}` } })).status, 405);
  });

  test('a body without a conversation is refused', async () => {
    assert.equal((await callStart({ conversation_id: '' })).status, 400);
    const bad = await fetch(`${base}/call-start`, { method: 'POST', headers: { Authorization: `Bearer ${SECRET}` }, body: 'not json' });
    assert.equal(bad.status, 400);
  });

  test('with no tab, the agent apologizes and ends the call', async () => {
    const res = await callStart();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 'conversation_initiation_client_data');
    assert.match(body.dynamic_variables.opening_question, /call you back/);
    assert.match(body.dynamic_variables.call_note, /end_call/);
    assert.equal(board.calls.inbound, null);
    assert.equal(watches.length, 0);
  });

  test('a number on file rings on screen, is greeted by name, and is watched', async () => {
    tab = await connectTab((msg) => reply(tab, msg, { accepted: true, caller: { name: 'Mr. A. Example', title: 'Mr. Example', car: null } }));
    const body = await (await callStart()).json();
    const ring = tab.messages.find((m) => m.type === 'request' && m.method === 'call-ringing');
    assert.deepEqual(ring.params, { conversationId: 'conv_1', direction: 'inbound', number: NUMBER, via: 'phone', endable: true });
    assert.equal(body.dynamic_variables.opening_question, 'Am I speaking with Mr. Example?');
    assert.match(body.dynamic_variables.call_note, /don't ask who they are again/);
    assert.equal(board.calls.inbound, 'conv_1');
    assert.equal(watches.length, 1);
    assert.equal(watches[0].conversationId, 'conv_1');
    assert.equal(watches[0].apiKey, 'test-key');
  });

  test('a number not on file is asked how to help', async () => {
    tab.answer = (msg) => reply(tab, msg, { accepted: true, caller: null });
    const body = await (await callStart({ conversation_id: 'conv_2' })).json();
    assert.equal(body.dynamic_variables.opening_question, 'How can I help?');
    assert.match(body.dynamic_variables.call_note, /isn't on file/);
    assert.equal(board.calls.inbound, 'conv_2');
  });

  test("a busy screen, or a tab that doesn't answer, gets the apology", async () => {
    board.calls.inbound = 'conv_on_screen';
    tab.answer = (msg) => reply(tab, msg, { accepted: false, reason: 'busy' });
    let body = await (await callStart({ conversation_id: 'conv_3' })).json();
    assert.match(body.dynamic_variables.opening_question, /call you back/);
    // The call on screen keeps its tools.
    assert.equal(board.calls.inbound, 'conv_on_screen');

    tab.answer = () => {};
    body = await (await callStart({ conversation_id: 'conv_4' })).json();
    assert.match(body.dynamic_variables.opening_question, /call you back/);
    assert.equal(watches.length, 0);
  });

  test('the log has no names or numbers', () => {
    const text = logged.lines.join('\n');
    assert.ok(!/Example|0190|\+1407/.test(text), text);
    assert.ok(logged.lines.some((l) => l.includes('the number is on file')));
    assert.ok(logged.lines.some((l) => l.includes('another call is on screen')));
  });
});

describe('watching a phone call', () => {
  let w;
  before(async () => {
    tab = await connectTab((msg) => reply(tab, msg, { accepted: true, caller: null }));
  });
  after(() => tab.close());

  beforeEach(async () => {
    await callStart({ conversation_id: 'conv_w' });
    w = watches[0];
  });

  test("the call's lines and its end reach the tab", async () => {
    w.onOpen();
    w.onLine('agent', 'Thanks for calling.');
    w.onLine('customer', 'I need brakes.');
    w.onEnd('ended');
    await settle();
    assert.deepEqual(events(tab, 'call-answered').at(-1), { conversationId: 'conv_w' });
    assert.deepEqual(events(tab, 'call-line').slice(-2), [
      { conversationId: 'conv_w', speaker: 'agent', text: 'Thanks for calling.' },
      { conversationId: 'conv_w', speaker: 'customer', text: 'I need brakes.' },
    ]);
    assert.deepEqual(events(tab, 'call-ended').at(-1), { conversationId: 'conv_w' });
    assert.equal(board.calls.inbound, null);
    assert.ok(!logged.lines.some((l) => l.includes('brakes')), 'lines are never logged');
  });

  test("a call that can't be watched is still answered on screen", async () => {
    const before = events(tab, 'call-answered').length;
    w.onEnd('unavailable');
    await settle();
    assert.equal(events(tab, 'call-answered').length, before + 1);
    assert.equal(board.calls.inbound, 'conv_w');
  });

  test('End call or Reset on screen hangs up the phone', async () => {
    tab.send(JSON.stringify({ type: 'event', event: 'call-hung-up', data: { conversationId: 'conv_w' } }));
    await settle();
    assert.equal(w.ended, 1);
    tab.send(JSON.stringify({ type: 'event', event: 'call-reset', data: { conversationId: 'conv_w', wasOn: true } }));
    await settle();
    assert.equal(w.ended, 2);
    // A Reset after the call ended, or of another call, hangs nothing up.
    tab.send(JSON.stringify({ type: 'event', event: 'call-reset', data: { conversationId: 'conv_w', wasOn: false } }));
    tab.send(JSON.stringify({ type: 'event', event: 'call-hung-up', data: { conversationId: 'dashboard-1' } }));
    await settle();
    assert.equal(w.ended, 2);
    w.onEnd('ended');
  });
});

describe('what the agent hears first', () => {
  test('the openings', () => {
    assert.equal(openingFor({ accepted: true, caller: { title: 'Ms. Hughes' } }).opening_question, 'Am I speaking with Ms. Hughes?');
    // A title spelled the way it's said.
    assert.equal(openingFor({ accepted: true, caller: { title: 'Mr. Smyth', call_them: 'Mr. Smythe-rhymes-with-blithe' } }).opening_question, 'Am I speaking with Mr. Smythe-rhymes-with-blithe?');
    assert.equal(openingFor({ accepted: true, caller: null }).opening_question, 'How can I help?');
    for (const answer of [null, { accepted: false, reason: 'busy' }]) {
      const o = openingFor(answer);
      assert.match(o.call_note, /Don't use any tool except end_call/);
    }
  });
});

describe('the monitor', () => {
  let wss;
  let monitorBase;
  let onConnect;
  let headers;

  before(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => wss.once('listening', r));
    monitorBase = `ws://127.0.0.1:${wss.address().port}`;
    wss.on('connection', (ws, req) => {
      headers = req.headers;
      ws.path = req.url;
      ws.got = [];
      ws.on('message', (m) => ws.got.push(JSON.parse(m)));
      onConnect(ws);
    });
  });
  after(() => new Promise((r) => wss.close(r)));

  /** Watches a call against the stand-in. Resolves with how it ended, and what it saw. */
  function watch(opts = {}) {
    const seen = { opened: 0, lines: [], log: [] };
    let handle;
    const done = new Promise((resolve) => {
      handle = watchCall({
        apiKey: 'key-1', conversationId: 'conv_m', base: monitorBase, tries: 3, delayMs: 20,
        log: (l) => seen.log.push(l),
        onOpen: () => seen.opened++,
        onLine: (speaker, text) => seen.lines.push([speaker, text]),
        onEnd: (why) => resolve(why),
        ...opts,
      });
    });
    return { done, seen, handle: () => handle };
  }

  const send = (ws, msg) => ws.send(JSON.stringify(msg));

  test("lines are read from ElevenLabs' events", () => {
    assert.deepEqual(lineOf({ type: 'user_transcript', user_transcription_event: { user_transcript: 'Hi' } }), { speaker: 'customer', text: 'Hi' });
    assert.deepEqual(lineOf({ type: 'agent_response', agent_response_event: { agent_response: 'Hello' } }), { speaker: 'agent', text: 'Hello' });
    assert.equal(lineOf({ type: 'ping' }), null);
    assert.equal(lineOf({ type: 'user_transcript', user_transcription_event: {} }), null);
  });

  test('a call is watched until its socket closes', async () => {
    onConnect = (ws) => {
      send(ws, { type: 'agent_response', agent_response_event: { agent_response: 'Thanks for calling.' } });
      send(ws, { type: 'user_transcript', user_transcription_event: { user_transcript: 'Brakes, please.' } });
      setTimeout(() => ws.close(1000), 30);
    };
    const { done, seen } = watch();
    assert.equal(await done, 'ended');
    assert.equal(seen.opened, 1);
    assert.deepEqual(seen.lines, [['agent', 'Thanks for calling.'], ['customer', 'Brakes, please.']]);
    assert.equal(headers['xi-api-key'], 'key-1');
  });

  test('monitoring turned off: accepted, closed with the reason, and not tried again', async () => {
    let tries = 0;
    onConnect = (ws) => { tries++; ws.close(1008, 'Monitoring is not enabled for this agent'); };
    const { done, seen } = watch();
    assert.equal(await done, 'unavailable');
    assert.equal(tries, 1);
    assert.equal(seen.opened, 0);
    assert.ok(seen.log.some((l) => l.includes('setup-agents')));
  });

  test("a call that hasn't started yet is tried again until it has", async () => {
    let tries = 0;
    onConnect = (ws) => {
      if (++tries < 3) { ws.close(1008, 'Conversation not found'); return; }
      send(ws, { type: 'agent_response', agent_response_event: { agent_response: 'Hello' } });
      setTimeout(() => ws.close(1000), 20);
    };
    const { done, seen } = watch();
    assert.equal(await done, 'ended');
    assert.equal(tries, 3);
    assert.equal(seen.opened, 1);
  });

  test('a connected message is watching; one with an error is not', async () => {
    onConnect = (ws) => { send(ws, { type: 'connected', error: null }); setTimeout(() => ws.close(1000), 20); };
    let w = watch();
    assert.equal(await w.done, 'ended');
    assert.equal(w.seen.opened, 1);
    onConnect = (ws) => send(ws, { type: 'connected', error: 'Monitoring is not enabled for this agent' });
    w = watch();
    assert.equal(await w.done, 'unavailable');
    assert.equal(w.seen.opened, 0);
  });

  test('it gives up after its tries', async () => {
    onConnect = (ws) => ws.close(1008, 'Access denied to this conversation');
    const { done, seen } = watch();
    assert.equal(await done, 'unavailable');
    assert.ok(seen.log.some((l) => l.includes('Access denied')));
  });

  test('end() asks ElevenLabs to hang up', async () => {
    let server;
    onConnect = (ws) => { server = ws; send(ws, { type: 'agent_response', agent_response_event: { agent_response: 'Hello' } }); };
    const w = watch();
    while (!w.seen.opened) await settle();
    w.handle().end();
    await settle();
    assert.deepEqual(server.got, [{ command_type: 'end_call' }]);
    server.close(1000);
    assert.equal(await w.done, 'ended');
  });

  test('stop() stops watching without hanging up, and without an end', async () => {
    let server;
    let ended = false;
    onConnect = (ws) => { server = ws; send(ws, { type: 'agent_response', agent_response_event: { agent_response: 'Hello' } }); };
    const w = watch({ onEnd: () => { ended = true; } });
    while (!w.seen.opened) await settle();
    w.handle().stop();
    await settle();
    assert.deepEqual(server.got, []);
    assert.equal(ended, false);
  });
});
