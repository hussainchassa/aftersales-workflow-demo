/*
 * The call-start webhook (POST /call-start). When a phone call reaches an agent,
 * ElevenLabs asks it, before the agent says a word, for the values that fill in the
 * agent's first message and prompt:
 *
 *   ElevenLabs → us   { caller_id, called_number, agent_id, call_sid, conversation_id }
 *   us → ElevenLabs   { type: 'conversation_initiation_client_data', dynamic_variables }
 *
 * The call rings on screen while we answer, and the tab looks the number up. Its answer
 * decides how the agent opens:
 *
 *   on file      "Am I speaking with Mr. Patel?"
 *   not on file  "How can I help?"
 *   no screen    an apology and a callback (no tab, the tab is busy, or it didn't answer)
 *
 * The agent's first message carries {{opening_question}} and its prompt {{call_note}}
 * (switchboard/agents/inbound.md), so it needs both, every time. ElevenLabs only calls the
 * webhook for agents with "fetch initiation data" on (`npm run setup-agents` turns it on
 * for the inbound agent), so the agent_id isn't checked here.
 *
 * The call's lines come later, from the monitor (lib/monitor.js), which onCall starts.
 */
import { matchesSecret, secretForm } from './auth.js';

/** How long the tab has to ring. ElevenLabs is waiting to answer the phone meanwhile. */
const RING_TIMEOUT_MS = 2000;

/** The webhook body is small; anything bigger isn't ElevenLabs. */
const MAX_BODY = 64 * 1024;

const ALWAYS = 'Call find_customer first, as always.';

/**
 * What the agent says first, and what it's told about this call, from the tab's answer to
 * call-ringing: { accepted: true, caller } or { accepted: false, reason }.
 */
export function openingFor(answer) {
  if (!answer || !answer.accepted) {
    return {
      opening_question: "I'm sorry, I can't book anything just now, so the service team will call you back today.",
      call_note: "The booking system isn't available for this call, so you can't look anyone up or book anything. Don't use any tool except end_call. When the caller has answered, tell them the service team will call them back today, say goodbye, and end the call with end_call.",
    };
  }
  // call_them is the title as it's said, when people.json spells it out ("Mr. Ex-AM-pull").
  const them = answer.caller && (answer.caller.call_them || answer.caller.title);
  if (them) {
    return {
      opening_question: `Am I speaking with ${them}?`,
      call_note: `The number calling is on file, and your first message asked whether you're speaking with ${them}. If they say yes, don't ask who they are again. ${ALWAYS}`,
    };
  }
  return {
    opening_question: 'How can I help?',
    call_note: `The number calling isn't on file. ${ALWAYS}`,
  };
}

/** Why the call couldn't go on screen, for the log. */
const WHY = {
  'no-tab': 'the prototype tab isn\'t connected',
  timeout: 'the tab didn\'t answer in time',
  'tab-gone': 'the tab went away',
  'tab-error': 'the tab reported an error',
  busy: 'another call is on screen',
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * The handler. onCall(conversationId) runs once the call is on screen: the switchboard
 * records it as the inbound agent's call and starts watching it.
 */
export function callStartEndpoint({ secret, tab, onCall = () => {}, log = () => {}, ringTimeoutMs = RING_TIMEOUT_MS }) {
  return async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    if (!matchesSecret(req.headers.authorization, secret)) {
      log(`Call start refused: the secret was wrong or missing (${secretForm(req.headers.authorization)})`);
      return send(res, 401, { error: 'Unauthorized' });
    }
    let body;
    try { body = await readJson(req); } catch { return send(res, 400, { error: 'Expected a JSON body' }); }
    const conversationId = typeof body.conversation_id === 'string' ? body.conversation_id : '';
    if (!conversationId) return send(res, 400, { error: 'conversation_id is missing' });

    let answer;
    try {
      answer = await tab.request('call-ringing', {
        conversationId, direction: 'inbound', number: String(body.caller_id || ''), via: 'phone', endable: true,
      }, { timeoutMs: ringTimeoutMs });
    } catch (err) {
      answer = { accepted: false, reason: err.code || 'tab-error' };
    }

    // Names and numbers stay out of the log: the volunteer's call is never recorded.
    if (answer && answer.accepted) {
      log(`Phone call ringing on screen: ${answer.caller ? 'the number is on file' : 'a number not on file'}`);
      onCall(conversationId);
    } else {
      log(`Phone call can't go on screen (${WHY[answer && answer.reason] || 'no reason given'}), so the agent will apologize and end it`);
    }
    send(res, 200, { type: 'conversation_initiation_client_data', dynamic_variables: openingFor(answer) });
  };
}
