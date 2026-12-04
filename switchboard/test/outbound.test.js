/*
 * Outgoing calls: placing one through ElevenLabs, following it to its end, and the tab
 * asking for one (place-call). ElevenLabs is played by stand-ins.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createSwitchboard } from '../server.js';
import { configFrom } from '../lib/config.js';
import { memoryLog } from '../lib/log.js';
import { dialer, e164, followCall, outcomeOf } from '../lib/outbound.js';

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
/** Waits for fn() to be true, for up to a second, so a busy machine doesn't fail a test. */
async function until(fn) {
  for (let i = 0; i < 100 && !fn(); i++) await wait(10);
}

describe('numbers and outcomes', () => {
  test('a number is dialled as +, country code, digits', () => {
    assert.equal(e164('+1 (303) 555-0123'), '+13035550123');
    assert.equal(e164('(407) 555-0190'), '+14075550190');
    assert.equal(e164('1 407 555 0190'), '+14075550190');
    assert.equal(e164('+44 20 7946 0000'), '+442079460000');
  });

  test("a call that's still going has no outcome yet", () => {
    assert.equal(outcomeOf(null, false), null);
    assert.equal(outcomeOf({ status: 'initiated' }, false), null);
    assert.equal(outcomeOf({ status: 'in-progress' }, true), null);
  });

  test('no answer, busy, voicemail and failed are all no-answer', () => {
    for (const result of ['no_answer', 'busy', 'voicemail', 'failed']) {
      assert.deepEqual(outcomeOf({ status: 'done', metadata: { phone_call: { call_result: result } } }, true), { reason: 'no-answer', result, sure: true });
    }
    assert.deepEqual(outcomeOf({ status: 'processing', metadata: { phone_call: { call_result: 'answered' } } }, false), { reason: 'ended', result: 'answered', sure: true });
  });

  test("with no result from ElevenLabs, whether anything was said decides, but it isn't sure", () => {
    assert.deepEqual(outcomeOf({ status: 'done', metadata: {} }, true), { reason: 'ended', result: null, sure: false });
    assert.deepEqual(outcomeOf({ status: 'failed' }, false), { reason: 'no-answer', result: null, sure: false });
  });
});

/** A stand-in for the ElevenLabs API: answers GETs from a table, records POSTs. */
function fakeApi({ agents = [{ name: 'NADA Aftersales Swap', agent_id: 'agent_swap' }], numbers = [{ phone_number_id: 'phnum_1' }], placed = { success: true, conversation_id: 'conv_out', callSid: 'CA1' } } = {}) {
  const api = {
    gets: [],
    posts: [],
    async get(p) {
      api.gets.push(p);
      if (p.startsWith('/v1/convai/agents?')) return { agents };
      if (p === '/v1/convai/phone-numbers') return numbers;
      throw new Error(`unexpected GET ${p}`);
    },
    async post(p, body) {
      api.posts.push([p, body]);
      return placed;
    },
  };
  return api;
}

describe('placing a call', () => {
  test('the swap agent dials from the only number, with the variables', async () => {
    const api = fakeApi();
    const dial = dialer({ api, env: {} });
    const r = await dial({ kind: 'swap', to: '(303) 555-0123', variables: { customer_title: 'Mr. Example', car: 'Honda Civic' } });
    assert.deepEqual(r, { conversationId: 'conv_out' });
    const [p, body] = api.posts[0];
    assert.equal(p, '/v1/convai/twilio/outbound-call');
    assert.deepEqual(body, {
      agent_id: 'agent_swap',
      agent_phone_number_id: 'phnum_1',
      to_number: '+13035550123',
      conversation_initiation_client_data: { dynamic_variables: { customer_title: 'Mr. Example', car: 'Honda Civic' } },
      telephony_call_config: { ringing_timeout_secs: 30 },
    });
  });

  test('the agent and number are looked up once', async () => {
    const api = fakeApi();
    const dial = dialer({ api, env: {} });
    await dial({ kind: 'swap', to: '+13035550123' });
    await dial({ kind: 'swap', to: '+13035550123' });
    assert.equal(api.gets.length, 2);
    assert.equal(api.posts.length, 2);
  });

  test('ELEVENLABS_PHONE_NUMBER_ID picks the number, which is needed when there are several', async () => {
    const several = fakeApi({ numbers: [{ phone_number_id: 'a' }, { phone_number_id: 'b' }] });
    await assert.rejects(dialer({ api: several, env: {} })({ kind: 'swap', to: '+13035550123' }), /ELEVENLABS_PHONE_NUMBER_ID/);
    await dialer({ api: several, env: { ELEVENLABS_PHONE_NUMBER_ID: 'b' } })({ kind: 'swap', to: '+13035550123' });
    assert.equal(several.posts[0][1].agent_phone_number_id, 'b');
  });

  test('a missing agent says to run setup-agents', async () => {
    await assert.rejects(dialer({ api: fakeApi({ agents: [] }), env: {} })({ kind: 'swap', to: '+13035550123' }), /setup-agents/);
  });

  test("ElevenLabs refusing the call says why, and a missing conversation id isn't an error", async () => {
    await assert.rejects(dialer({ api: fakeApi({ placed: { success: false, message: 'Number not verified' } }), env: {} })({ kind: 'swap', to: '+13035550123' }), /Number not verified/);
    const r = await dialer({ api: fakeApi({ placed: { success: true, conversation_id: null } }), env: {} })({ kind: 'swap', to: '+13035550123' });
    assert.deepEqual(r, { conversationId: null });
  });
});

/** Plays a conversation's states, one per check; the last repeats. */
function conversationApi(states) {
  let i = 0;
  return { checks: 0, async get() { this.checks++; return states[Math.min(i++, states.length - 1)]; } };
}

/** A stand-in monitor: records each start, and lets a test play its events. */
function monitors() {
  const list = [];
  const watchCall = (opts) => {
    const m = { ...opts, ended: 0, stopped: 0, end() { m.ended++; }, stop() { m.stopped++; } };
    list.push(m);
    return m;
  };
  return { list, watchCall };
}

const done = (call_result) => ({ status: 'done', metadata: { phone_call: { call_result } } });

describe('following a call', () => {
  test('its lines show, and an answered call ends as ended', async () => {
    const api = conversationApi([{ status: 'in-progress' }, { status: 'in-progress' }, done('answered')]);
    const { list, watchCall } = monitors();
    const lines = [];
    let ended = null;
    followCall({ api, apiKey: 'k', conversationId: 'conv_out', watchCall, everyMs: 5, onLine: (s, t) => lines.push([s, t]), onEnd: (o) => { ended = o; } });
    list[0].onOpen();
    list[0].onLine('agent', 'Hi, is this Mr. Example?');
    await until(() => ended);
    assert.deepEqual(lines, [['agent', 'Hi, is this Mr. Example?']]);
    assert.deepEqual(ended, { reason: 'ended', result: 'answered' });
    assert.equal(list[0].stopped, 1);
  });

  test('an unanswered call ends as no-answer, saying why', async () => {
    const api = conversationApi([{ status: 'initiated' }, done('busy')]);
    const { watchCall } = monitors();
    let ended = null;
    followCall({ api, apiKey: 'k', conversationId: 'c', watchCall, everyMs: 5, onEnd: (o) => { ended = o; } });
    await until(() => ended);
    assert.deepEqual(ended, { reason: 'no-answer', result: 'busy' });
  });

  test('a finished call with no result waits a few checks for one, then goes by what was said', async () => {
    const api = conversationApi([{ status: 'done', metadata: {} }]);
    const { watchCall } = monitors();
    let ended = null;
    followCall({ api, apiKey: 'k', conversationId: 'c', watchCall, everyMs: 5, unsureTries: 2, onEnd: (o) => { ended = o; } });
    await until(() => ended);
    assert.equal(api.checks, 3);
    assert.deepEqual(ended, { reason: 'no-answer', result: null });
  });

  test('a monitor that gives up while the phone rings is started again', async () => {
    const api = conversationApi([{ status: 'initiated' }]);
    const { list, watchCall } = monitors();
    const f = followCall({ api, apiKey: 'k', conversationId: 'c', watchCall, everyMs: 5 });
    list[0].onEnd('unavailable');
    await until(() => list.length >= 2);
    assert.ok(list.length >= 2);
    f.stop();
  });

  test('hanging up before the monitor connects waits for it', async () => {
    const api = conversationApi([{ status: 'initiated' }]);
    const { list, watchCall } = monitors();
    const f = followCall({ api, apiKey: 'k', conversationId: 'c', watchCall, everyMs: 5 });
    f.end();
    assert.equal(list[0].ended, 0);
    list[0].onOpen();
    assert.equal(list[0].ended, 1);
    f.end();
    assert.equal(list[0].ended, 2);
    f.stop();
  });
});

describe('the tab asks for a call', () => {
  const SECRET = 's'.repeat(40);
  const TAB_KEY = 'k'.repeat(30);
  const PEOPLE = { swap: { name: 'Mr. A. Example', title: 'Mr. Example', phone: '+1 303 555 0123', car: { plate: 'EX 123', make: 'Honda', model: 'Civic' } } };
  let board;
  let tab;
  let dials;
  let follows;
  let logged;

  before(async () => {
    logged = memoryLog();
    const dial = async (args) => { dials.push(args); return { conversationId: args.variables.customer_title === 'nobody' ? null : 'conv_out' }; };
    const follow = (opts) => {
      const f = { ...opts, ended: 0, stopped: 0, end() { f.ended++; }, stop() { f.stopped++; } };
      follows.push(f);
      return f;
    };
    board = createSwitchboard(configFrom({ MCP_SECRET: SECRET, TAB_KEY, ELEVENLABS_API_KEY: 'test-key' }, PEOPLE), { log: logged, dial, followCall: follow, api: {} });
    const port = await board.listen(0, '127.0.0.1');
    tab = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/tab?key=${TAB_KEY}`);
      ws.messages = [];
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        ws.messages.push(msg);
        if (msg.type === 'hello') resolve(ws);
      };
      ws.onerror = () => reject(new Error('refused'));
    });
  });

  after(() => { tab.close(); return board.close(); });

  beforeEach(() => {
    dials = [];
    follows = [];
    board.calls.swap = null;
  });

  let asks = 0;
  /** Sends a request as the tab does, and resolves with the switchboard's reply. */
  async function ask(method, params) {
    const id = `tab-${++asks}`;
    tab.send(JSON.stringify({ type: 'request', id, method, params }));
    for (let i = 0; i < 50; i++) {
      const r = tab.messages.find((m) => m.type === 'reply' && m.id === id);
      if (r) return r;
      await wait(10);
    }
    throw new Error('no reply');
  }

  test("place-call dials the role's number from people.json, and follows the call", async () => {
    const r = await ask('place-call', { kind: 'swap', role: 'swap', variables: { customer_title: 'Mr. Example', car: 'Honda Civic', extra: { not: 'kept' } } });
    assert.deepEqual(r.result, { conversationId: 'conv_out' });
    assert.deepEqual(dials, [{ kind: 'swap', to: '+1 303 555 0123', variables: { customer_title: 'Mr. Example', car: 'Honda Civic' } }]);
    assert.equal(board.calls.swap, 'conv_out');
    assert.equal(follows.length, 1);
    assert.equal(follows[0].conversationId, 'conv_out');
    assert.ok(!logged.lines.some((l) => l.includes('555')), 'no number in the log');
    follows[0].onEnd({ reason: 'ended', result: 'answered' });
  });

  test("its lines and how it ended reach the tab, and End call hangs it up", async () => {
    await ask('place-call', { kind: 'swap', role: 'swap', variables: { customer_title: 'Mr. Example' } });
    const f = follows[0];
    f.onLine('customer', 'Yes, speaking.');
    tab.send(JSON.stringify({ type: 'event', event: 'call-hung-up', data: { conversationId: 'conv_out' } }));
    await wait();
    assert.equal(f.ended, 1);
    f.onEnd({ reason: 'no-answer', result: 'voicemail' });
    await wait();
    const ev = (name) => tab.messages.filter((m) => m.type === 'event' && m.event === name).map((m) => m.data);
    assert.deepEqual(ev('call-line').at(-1), { conversationId: 'conv_out', speaker: 'customer', text: 'Yes, speaking.' });
    assert.deepEqual(ev('call-ended').at(-1), { conversationId: 'conv_out', reason: 'no-answer', result: 'voicemail' });
    assert.equal(board.calls.swap, null);
  });

  test("a second call waits for the first to finish", async () => {
    await ask('place-call', { kind: 'swap', role: 'swap', variables: {} });
    const r = await ask('place-call', { kind: 'swap', role: 'swap', variables: {} });
    assert.match(r.error.message, /hasn't finished/);
    assert.equal(dials.length, 1);
    follows[0].onEnd({ reason: 'ended', result: 'answered' });
  });

  test('with no conversation id, the call is placed but not followed', async () => {
    const r = await ask('place-call', { kind: 'swap', role: 'swap', variables: { customer_title: 'nobody' } });
    assert.deepEqual(r.result, { conversationId: null });
    assert.equal(follows.length, 0);
    assert.equal(board.calls.swap, null);
  });

  test('only the calls and people the switchboard knows', async () => {
    assert.match((await ask('place-call', { kind: 'inbound', role: 'swap' })).error.message, /doesn't place inbound calls/);
    assert.match((await ask('place-call', { kind: 'swap', role: 'caller' })).error.message, /no phone number for the caller/);
    assert.match((await ask('dial-anyone', { to: '+15555550100' })).error.message, /doesn't handle "dial-anyone"/);
    assert.equal(dials.length, 0);
  });
});
