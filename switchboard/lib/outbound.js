/*
 * Outgoing calls. The advisor approves a swap, the tab asks for the call (place-call),
 * and ElevenLabs dials through the Twilio number:
 *
 *   POST /v1/convai/twilio/outbound-call
 *     { agent_id, agent_phone_number_id, to_number,
 *       conversation_initiation_client_data: { dynamic_variables },
 *       telephony_call_config: { ringing_timeout_secs } }
 *   → { success, message, conversation_id, callSid }   (conversation_id can be null)
 *
 * Then the call is followed two ways:
 *   - the monitor (lib/monitor.js) shows its lines as they're said, as for an incoming call
 *   - the conversation itself (GET /v1/convai/conversations/{id}) is checked every couple
 *     of seconds, for its end and how it went. metadata.phone_call.call_result is one of
 *     answered, voicemail, busy, no_answer or failed.
 *
 * Nobody picking up, a busy line and voicemail all end as "No answer": nothing changes, and
 * the advisor can try again. The agents hang up on voicemail without a message.
 *
 * A volunteer's call (the brake approval) dials a number typed in at the booth, so only US
 * and Canadian numbers are accepted (northAmerican). Once it's over, its conversation is
 * deleted from ElevenLabs (forget): their name, number and words don't outlast the demo.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { findAgent, readAgentFile } from './agents.js';
import { HOME } from './config.js';

/** How long the phone rings before Twilio gives up. Long enough to find a phone in a pocket. */
const RING_SECS = 30;

/** NANP area codes outside the US and Canada (the Caribbean and Bermuda), and premium-rate 900. */
const NOT_US_OR_CANADA = new Set(['242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784', '809', '829', '849', '868', '869', '876', '900']);

/**
 * A US or Canadian number as +1 and ten digits, or null for anything else. The area code
 * and the exchange can't start with 0 or 1.
 */
export function northAmerican(number) {
  let digits = String(number || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits) || NOT_US_OR_CANADA.has(digits.slice(0, 3))) return null;
  return `+1${digits}`;
}

/** call_result values that mean no person took the call. */
const NOT_ANSWERED = new Set(['no_answer', 'busy', 'voicemail', 'failed']);

/** A number as Twilio wants it: +, country code, digits. A bare 10-digit number is US. */
export function e164(number) {
  const text = String(number || '').trim();
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

/**
 * How a conversation went, or null while it's still going. `heard` is whether any line
 * was said. sure is false when ElevenLabs hasn't said yet how the call ended.
 */
export function outcomeOf(conversation, heard) {
  const status = conversation && conversation.status;
  if (!status || status === 'initiated' || status === 'in-progress') return null;
  const result = conversation.metadata?.phone_call?.call_result ?? null;
  if (NOT_ANSWERED.has(result)) return { reason: 'no-answer', result, sure: true };
  if (result === 'answered') return { reason: 'ended', result, sure: true };
  return { reason: heard ? 'ended' : 'no-answer', result: null, sure: false };
}

/**
 * Places calls, finding the agent for each kind of call by its name in agents/<kind>.md,
 * and the Twilio number: ELEVENLABS_PHONE_NUMBER_ID, or the only one imported.
 */
export function dialer({ api, env = process.env, dir = path.join(HOME, 'agents'), ringSecs = RING_SECS }) {
  const agents = {};
  let numberId = env.ELEVENLABS_PHONE_NUMBER_ID || null;

  async function agentFor(kind) {
    if (agents[kind]) return agents[kind];
    const spec = readAgentFile(readFileSync(path.join(dir, `${kind}.md`), 'utf8'), `agents/${kind}.md`);
    const found = await findAgent(api, spec.name);
    if (!found) throw new Error(`There's no "${spec.name}" agent in ElevenLabs yet. Run \`npm run setup-agents\`.`);
    agents[kind] = found.agent_id;
    return found.agent_id;
  }

  async function phoneNumber() {
    if (numberId) return numberId;
    const list = [].concat(await api.get('/v1/convai/phone-numbers'));
    if (list.length === 0) throw new Error('No phone number is imported into ElevenLabs, so no call can be placed.');
    if (list.length > 1) throw new Error(`ElevenLabs has ${list.length} phone numbers. Put the one to call from in switchboard/.env as ELEVENLABS_PHONE_NUMBER_ID.`);
    numberId = list[0].phone_number_id;
    return numberId;
  }

  /** Dials. Resolves with { conversationId }, which can be null. */
  return async function dial({ kind, to, variables = {} }) {
    const body = {
      agent_id: await agentFor(kind),
      agent_phone_number_id: await phoneNumber(),
      to_number: e164(to),
      conversation_initiation_client_data: { dynamic_variables: variables },
      telephony_call_config: { ringing_timeout_secs: ringSecs },
    };
    const res = await api.post('/v1/convai/twilio/outbound-call', body);
    if (!res.success) throw new Error(`ElevenLabs couldn't place the call: ${res.message || 'no reason given'}`);
    return { conversationId: res.conversation_id || null };
  };
}

/**
 * Follows an outgoing call until it's over. Returns { end(), stop() }, like watchCall.
 * onEnd({ reason: 'ended' | 'no-answer', result }) is called once.
 *
 * While the phone rings there may be nothing to watch yet, so a monitor that gives up or
 * closes early is started again (up to restarts times) while the call is still going. A
 * hang-up asked for before the monitor is connected is sent as soon as it is.
 */
export function followCall({ api, apiKey, conversationId, watchCall, onLine = () => {}, onEnd = () => {}, log = () => {}, everyMs = 2000, maxMs = 20 * 60 * 1000, unsureTries = 3, restarts = 10 }) {
  let heard = false;
  let over = false;
  let timer = null;
  let unsure = 0;
  let monitor = null;
  let monitoring = false;
  let connected = false;
  let hangUp = false;
  let started = 0;
  const since = Date.now();

  function startMonitor() {
    started++;
    monitoring = true;
    connected = false;
    const m = watchCall({
      apiKey,
      conversationId,
      log,
      // An outgoing call is answered on screen by its first line, not by the monitor
      // connecting: the monitor can connect while the phone is still ringing.
      onOpen: () => {
        connected = true;
        if (hangUp) m.end();
      },
      onLine: (speaker, text) => { heard = true; onLine(speaker, text); },
      // The monitor closing is a hint the call is over. The conversation says for sure.
      onEnd: () => {
        if (monitor !== m) return;
        monitoring = false;
        connected = false;
        if (!over) { clearTimeout(timer); check(); }
      },
    });
    monitor = m;
  }

  function finish(outcome) {
    if (over) return;
    over = true;
    clearTimeout(timer);
    if (monitor) monitor.stop();
    onEnd({ reason: outcome.reason, result: outcome.result });
  }

  async function check() {
    if (over) return;
    let conversation = null;
    try {
      conversation = await api.get(`/v1/convai/conversations/${encodeURIComponent(conversationId)}`);
    } catch (err) {
      log(`Couldn't check the call (${err.message.split('\n')[0]}), trying again`);
    }
    if (over) return;
    const outcome = outcomeOf(conversation, heard);
    if (outcome && (outcome.sure || ++unsure > unsureTries)) { finish(outcome); return; }
    if (Date.now() - since > maxMs) { finish({ reason: heard ? 'ended' : 'no-answer', result: null }); return; }
    if (!outcome && !monitoring && started <= restarts) startMonitor();
    clearTimeout(timer);
    timer = setTimeout(check, everyMs);
  }

  startMonitor();
  timer = setTimeout(check, everyMs);
  return {
    /** Hangs up: now if the monitor is connected, or as soon as it is. */
    end() {
      hangUp = true;
      if (connected) monitor.end();
    },
    stop() {
      over = true;
      clearTimeout(timer);
      if (monitor) monitor.stop();
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const firstLine = (err) => String(err.message).split('\n')[0];

/**
 * Deletes a conversation from ElevenLabs, and checks it's gone. Resolves with true once
 * a check finds nothing there. It waits for ElevenLabs to finish with the conversation
 * first, so nothing writes it again afterwards; past half the tries, it deletes anyway.
 */
export async function forget({ api, conversationId, log = () => {}, tries = 20, delayMs = 3000 }) {
  const p = `/v1/convai/conversations/${encodeURIComponent(conversationId)}`;
  for (let i = 1; i <= tries; i++) {
    let conversation = null;
    try {
      conversation = await api.get(p);
    } catch (err) {
      if (err.status === 404) return true;
      log(`Couldn't check the conversation to delete (${firstLine(err)}), trying again`);
    }
    const finished = conversation && !['initiated', 'in-progress', 'processing'].includes(conversation.status);
    if (conversation && (finished || i > tries / 2)) {
      try {
        await api.del(p);
      } catch (err) {
        if (err.status !== 404) log(`ElevenLabs didn't delete the conversation (${firstLine(err)}), trying again`);
      }
    }
    if (i < tries) await sleep(delayMs);
  }
  return false;
}
