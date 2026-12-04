/*
 * Watching a phone call through ElevenLabs' real-time monitoring: what's said, as it's
 * said, and when the call ends. One WebSocket per conversation, with the API key:
 *
 *   wss://api.elevenlabs.io/v1/convai/conversations/{conversation_id}/monitor
 *
 * The call-start webhook fires while the phone is still ringing, and the monitor only
 * works once the conversation has started, so it tries again every second for a while.
 * Monitoring must be on for the agent (`npm run setup-agents` turns it on). When it's
 * off, ElevenLabs closes the socket saying so, and the call on screen falls back to its
 * End call button.
 *
 * The event shapes are ElevenLabs' client events:
 *   { type: 'user_transcript', user_transcription_event: { user_transcript } }
 *   { type: 'agent_response',  agent_response_event:     { agent_response } }
 * ElevenLabs accepts the socket before it checks anything, then closes it with the reason
 * ("Monitoring is not enabled for this agent", say). When it's allowed, the first message
 * is { type: 'connected', error: null }, so a call counts as watched once that arrives.
 * The docs don't say how the end of a call reaches a monitor, so the socket closing after
 * that is taken as the end.
 */
import WebSocket from 'ws';

const BASE = 'wss://api.elevenlabs.io';

/** One spoken line from a monitoring event, or null for anything else. */
export function lineOf(msg) {
  if (msg && msg.type === 'user_transcript') {
    const text = msg.user_transcription_event && msg.user_transcription_event.user_transcript;
    return text ? { speaker: 'customer', text } : null;
  }
  if (msg && msg.type === 'agent_response') {
    const text = msg.agent_response_event && msg.agent_response_event.agent_response;
    return text ? { speaker: 'agent', text } : null;
  }
  return null;
}

/**
 * Starts watching one conversation. Returns { end(), stop() }:
 *   end():  asks ElevenLabs to hang up (the advisor pressed Reset or End call)
 *   stop(): stops watching, without hanging up
 * onOpen is called when the first event arrives. onEnd is called once, with 'ended' (the
 * call is over) or 'unavailable' (monitoring is off, or the call never became watchable).
 */
export function watchCall({ apiKey, conversationId, onOpen = () => {}, onLine = () => {}, onEnd = () => {}, log = () => {}, base = BASE, tries = 30, delayMs = 1000 }) {
  let ws = null;
  let watching = false;
  let over = false;
  let attempt = 0;
  let timer = null;

  const finish = (why) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    onEnd(why);
  };

  function connect() {
    attempt++;
    let failed = false;
    const socket = new WebSocket(`${base}/v1/convai/conversations/${encodeURIComponent(conversationId)}/monitor`, { headers: { 'xi-api-key': apiKey } });
    ws = socket;
    // Each attempt fails once, however many of error, unexpected-response and close fire.
    const fail = (why) => {
      if (failed || over) return;
      failed = true;
      socket.terminate();
      if (/not enabled/i.test(why)) {
        log(`Monitoring is off for this agent, so the call's lines won't show on screen. \`npm run setup-agents\` turns it on.`);
        finish('unavailable');
      } else if (attempt >= tries) {
        log(`Couldn't watch the call (${why}), so its lines won't show on screen.`);
        finish('unavailable');
      } else {
        timer = setTimeout(connect, delayMs);
      }
    };
    socket.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (over || !msg || msg.type === 'error') return;
      if (msg.type === 'connected' && msg.error) { fail(String(msg.error.message || msg.error)); return; }
      if (!watching) {
        watching = true;
        log('Watching the call');
        onOpen();
      }
      const line = lineOf(msg);
      if (line) onLine(line.speaker, line.text);
    });
    socket.on('unexpected-response', (req, res) => { res.resume(); fail(`HTTP ${res.statusCode}`); });
    socket.on('error', (err) => { if (!watching) fail(err.message); });
    socket.on('close', (code, reason) => {
      if (watching) { finish('ended'); return; }
      fail(String(reason || '') || `closed ${code}`);
    });
  }

  connect();
  return {
    end() {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ command_type: 'end_call' }));
    },
    stop() {
      over = true;
      clearTimeout(timer);
      if (ws) ws.terminate();
    },
  };
}
