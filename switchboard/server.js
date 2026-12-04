/*
 * The switchboard: sits between ElevenLabs and the prototype tab.
 *
 *   /mcp/inbound   the MCP endpoints, one per agent, each with only its own tools
 *   /mcp/swap      (lib/tools.js). Every tool call is relayed to the tab, which runs it
 *   /mcp/approval  on the call on screen and answers with what the agent should hear.
 *   /mcp/test      the tunnel test's endpoint, with only get_demo_date
 *   /call-start    ElevenLabs' call-start webhook: a phone call rings on screen, and the
 *                  agent learns who's calling (lib/callstart.js). The call is then
 *                  watched (lib/monitor.js), so its lines and its end show on screen.
 *   /tab           the prototype tab's live connection (a WebSocket, needs the tab key)
 *   everything     the prototype's own files (an allowlist: the page, its CSS and JS,
 *   else           and the test page)
 *
 * The tab asks for outgoing calls (place-call): the swap call, when the advisor approves a
 * swap, and the brake approval call to a volunteer. The switchboard places them through
 * ElevenLabs and follows them (lib/outbound.js). The swap call only rings a number from
 * people.json. The volunteer's number comes from the tab, so only US and Canadian numbers
 * are dialled, it's never logged or kept, and their conversation is deleted from
 * ElevenLabs once the call is over.
 *
 * `npm run serve` runs it on this laptop only. `npm start` (start.js) runs it with a
 * tunnel and points ElevenLabs at it. createSwitchboard() is exported so the tests can
 * start one on a spare port.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { callStartEndpoint } from './lib/callstart.js';
import { readSettingsOrExit } from './lib/config.js';
import { elevenLabs } from './lib/elevenlabs.js';
import { log as consoleLog, maskPhones } from './lib/log.js';
import { mcpEndpoint, registerTestTools } from './lib/mcp.js';
import { watchCall as realWatchCall } from './lib/monitor.js';
import { dialer, followCall as realFollowCall, forget as realForget, northAmerican } from './lib/outbound.js';
import { serveStatic } from './lib/static.js';
import { TabLink } from './lib/tab.js';
import { registerRelayTools } from './lib/tools.js';

// The slowest tool fills in the booking form, about 3 seconds. Past this, the agent apologizes.
const TOOL_TIMEOUT_MS = 10000;

// The calls the switchboard places, each with its agent in agents/<kind>.md, and who each
// may ring: a person in people.json, by role, or the volunteer typed in at the booth.
const OUTGOING = { swap: 'people', approval: 'volunteer' };

/** The tab's dynamic variables for a call: short strings, under plain names. */
function cleanVariables(variables) {
  const out = {};
  for (const [k, v] of Object.entries(variables || {})) {
    if (/^[a-z][a-z0-9_]{0,40}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) out[k] = String(v).slice(0, 200);
  }
  return out;
}

/**
 * watchCall, dial, followCall and forget can be swapped for stand-ins in tests;
 * ringTimeoutMs is how long the tab has to put a phone call on screen.
 */
export function createSwitchboard(config, {
  log = consoleLog, tabTimeoutMs, toolTimeoutMs = TOOL_TIMEOUT_MS, ringTimeoutMs, watchCall = realWatchCall,
  api = config.elevenLabsKey ? elevenLabs({ apiKey: config.elevenLabsKey }) : null,
  dial = api ? dialer({ api }) : null,
  followCall = realFollowCall,
  forget = realForget,
} = {}) {
  const tab = new TabLink({ key: config.tabKey, people: config.people, timeoutMs: tabTimeoutMs, log });

  // The conversation each agent is on, so a late tool call from a call that's over can't
  // change the next one. ElevenLabs doesn't say which conversation a tool call is from, so
  // it's recorded when the call starts. With none (the ElevenLabs dashboard, or the MCP
  // Inspector), the tab uses the call on screen.
  const calls = { inbound: null, swap: null, approval: null };

  // The calls being watched, by conversation. Each shows its lines on screen, and its end.
  const watching = new Map();
  function watch(name, conversationId) {
    calls[name] = conversationId;
    const answered = () => tab.notify('call-answered', { conversationId });
    if (!config.elevenLabsKey) {
      log("No ELEVENLABS_API_KEY, so the call can't be watched: its lines won't show, and End call ends it on screen");
      answered();
      return;
    }
    watching.set(conversationId, watchCall({
      apiKey: config.elevenLabsKey,
      conversationId,
      log,
      onOpen: answered,
      // Never logged: the call is the volunteer's.
      onLine: (speaker, text) => tab.notify('call-line', { conversationId, speaker, text }),
      onEnd: (why) => {
        watching.delete(conversationId);
        if (why === 'ended') {
          tab.notify('call-ended', { conversationId });
          if (calls[name] === conversationId) calls[name] = null;
          log('The phone call ended');
        } else {
          // Not watched, but the agent has still picked up. End call on screen ends it.
          answered();
        }
      },
    }));
  }

  // A volunteer's conversation is deleted from ElevenLabs once their call is over. Resolves
  // when it's gone, or ElevenLabs wouldn't delete it (the log says to do it by hand).
  const forgetting = new Set();
  async function forgetCall(conversationId) {
    forgetting.add(conversationId);
    try {
      const gone = await forget({ api, conversationId, log });
      log(gone ? "Deleted the volunteer's conversation from ElevenLabs" : `Couldn't delete the volunteer's conversation (${conversationId}). Delete it in the ElevenLabs dashboard, under Conversations.`);
    } catch (err) {
      log(`Couldn't delete the volunteer's conversation (${conversationId}): ${maskPhones(err.message)}`);
    } finally {
      forgetting.delete(conversationId);
    }
  }

  // An outgoing call: its lines show as they're said, and its end says whether anyone
  // answered. Voicemail, busy and no answer all end as 'no-answer'. private: the volunteer's,
  // so its conversation is deleted afterwards.
  function follow(name, conversationId, { private: isPrivate = false } = {}) {
    calls[name] = conversationId;
    watching.set(conversationId, followCall({
      api,
      apiKey: config.elevenLabsKey,
      conversationId,
      watchCall,
      log,
      // Never logged: the call is the volunteer's.
      onLine: (speaker, text) => tab.notify('call-line', { conversationId, speaker, text }),
      onEnd: ({ reason, result }) => {
        watching.delete(conversationId);
        if (calls[name] === conversationId) calls[name] = null;
        tab.notify('call-ended', { conversationId, reason, result });
        log(reason === 'no-answer' ? `The ${name} call wasn't answered (${result || 'no result from ElevenLabs'})` : `The ${name} call ended`);
        if (isPrivate) forgetCall(conversationId);
      },
    }));
  }

  /** The number a call may ring: the role's in people.json, or the volunteer's, if it's US or Canadian. */
  function numberFor(kind, role, to) {
    if (OUTGOING[kind] === 'volunteer') {
      const number = northAmerican(to);
      if (!number) throw new Error('Only a US or Canadian mobile number can be called.');
      return number;
    }
    const person = config.people && Object.hasOwn(config.people, role) ? config.people[role] : null;
    if (!person?.phone) throw new Error(`people.json has no phone number for the ${role} person.`);
    return person.phone;
  }

  // The tab asks for a call: { kind, role?, to?, variables } → { conversationId }, which can
  // be null. The swap call rings a role from people.json; the approval call rings `to`, the
  // volunteer's number, which is used to dial and then dropped.
  tab.onRequest('place-call', async ({ kind, role, to, variables }) => {
    if (!Object.hasOwn(OUTGOING, kind)) throw new Error(`The switchboard doesn't place ${kind} calls.`);
    if (!dial) throw new Error('Calls need ELEVENLABS_API_KEY in switchboard/.env.');
    const volunteer = OUTGOING[kind] === 'volunteer';
    const number = numberFor(kind, role, to);
    if (calls[kind] && watching.has(calls[kind])) throw new Error("The last call hasn't finished yet. Try again in a moment.");
    let conversationId;
    try {
      ({ conversationId } = await dial({ kind, to: number, variables: cleanVariables(variables) }));
    } catch (err) {
      // ElevenLabs' refusal can repeat the number. The tab shows this on the projector.
      throw new Error(maskPhones(err.message));
    }
    log(volunteer ? `Calling the volunteer for the ${kind} call` : `Calling the ${role} person for the ${kind} call`);
    if (conversationId) follow(kind, conversationId, { private: volunteer });
    else {
      log("ElevenLabs didn't say which conversation the call is, so its lines won't show. End call ends it on screen.");
      if (volunteer) log("Delete the volunteer's conversation by hand afterwards, in the ElevenLabs dashboard under Conversations.");
    }
    return { conversationId };
  });

  // The advisor pressed Reset during the call, or End call: hang up the phone too.
  tab.on('event', (event, data = {}) => {
    const hangUp = (event === 'call-reset' && data.wasOn) || event === 'call-hung-up';
    const w = hangUp && watching.get(data.conversationId);
    if (w) {
      log('Hanging up the phone call, from the screen');
      w.end();
    }
  });
  const relay = (name) => (tool, args) => tab.request('tool', { conversationId: calls[name], name: tool, args }, { timeoutMs: toolTimeoutMs });

  const endpoint = (name, register) => mcpEndpoint({ name, secret: config.mcpSecret, register, log });
  const agent = (name) => endpoint(name, (server) => registerRelayTools(server, name, relay(name), log));
  const endpoints = {
    '/mcp/test': endpoint('test', registerTestTools),
    '/mcp/inbound': agent('inbound'),
    '/mcp/swap': agent('swap'),
    '/mcp/approval': agent('approval'),
    '/call-start': callStartEndpoint({ secret: config.mcpSecret, tab, log, ringTimeoutMs, onCall: (id) => watch('inbound', id) }),
  };

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const endpoint = endpoints[pathname];
    if (endpoint) return endpoint(req, res);
    return serveStatic(req, res);
  });

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/tab') tab.handleUpgrade(req, socket, head);
    else socket.destroy();
  });

  return {
    server,
    tab,
    calls,
    /** Starts listening. Resolves with the port, which tests pass as 0 to get a spare one. */
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
      });
    },
    close() {
      if (forgetting.size) log(`Stopped before deleting the volunteer's conversation (${[...forgetting].join(', ')}). Delete it in the ElevenLabs dashboard, under Conversations.`);
      for (const w of watching.values()) w.stop();
      watching.clear();
      tab.close();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** Starts the switchboard on this laptop. Shared by `npm run serve` and `npm start`. */
export async function startLocal(config) {
  const board = createSwitchboard(config);
  const port = await board.listen();
  consoleLog(`Switchboard on http://localhost:${port}`);
  consoleLog(config.people ? `Real people loaded: ${Object.keys(config.people).join(', ')}` : 'No people.json, so the invented customers stay');
  return { board, port };
}

/** The link that opens the prototype in live mode. */
export function liveLink(port, tabKey) {
  // The key goes after # so it never reaches a server log or a Referer header.
  return `\nOpen the prototype in live mode:\n  http://localhost:${port}/#key=${tabKey}\n`;
}

async function main() {
  const config = readSettingsOrExit();
  const { board, port } = await startLocal(config);
  console.log(liveLink(port, config.tabKey));
  process.on('SIGINT', async () => { await board.close(); process.exit(0); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
