/*
 * The switchboard: sits between ElevenLabs and the prototype tab.
 *
 *   /mcp/inbound   the MCP endpoints, one per agent, each with only its own tools
 *   /mcp/swap      (lib/tools.js). Every tool call is relayed to the tab, which runs it
 *   /mcp/approval  on the call on screen and answers with what the agent should hear.
 *   /mcp/test      the tunnel test's endpoint, with only get_demo_date
 *   /tab           the prototype tab's live connection (a WebSocket, needs the tab key)
 *   everything     the prototype's own files (an allowlist: the page, its CSS and JS,
 *   else           and the test page)
 *
 * Step 7 adds /call-start.
 *
 * `npm run serve` runs it on this laptop only. `npm start` (start.js) runs it with a
 * tunnel and points ElevenLabs at it. createSwitchboard() is exported so the tests can
 * start one on a spare port.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { readSettingsOrExit } from './lib/config.js';
import { log as consoleLog } from './lib/log.js';
import { mcpEndpoint, registerTestTools } from './lib/mcp.js';
import { serveStatic } from './lib/static.js';
import { TabLink } from './lib/tab.js';
import { registerRelayTools } from './lib/tools.js';

// The slowest tool fills in the booking form, about 3 seconds. Past this, the agent apologizes.
const TOOL_TIMEOUT_MS = 10000;

export function createSwitchboard(config, { log = consoleLog, tabTimeoutMs, toolTimeoutMs = TOOL_TIMEOUT_MS } = {}) {
  const tab = new TabLink({ key: config.tabKey, people: config.people, timeoutMs: tabTimeoutMs, log });

  // The conversation each agent is on, so a late tool call from a call that's over can't
  // change the next one. ElevenLabs doesn't say which conversation a tool call is from, so
  // step 7 records it when the call starts. With none (the MCP Inspector, say), the tab
  // uses the call on screen.
  const calls = { inbound: null, swap: null, approval: null };
  const relay = (name) => (tool, args) => tab.request('tool', { conversationId: calls[name], name: tool, args }, { timeoutMs: toolTimeoutMs });

  const endpoint = (name, register) => mcpEndpoint({ name, secret: config.mcpSecret, register, log });
  const agent = (name) => endpoint(name, (server) => registerRelayTools(server, name, relay(name), log));
  const endpoints = {
    '/mcp/test': endpoint('test', registerTestTools),
    '/mcp/inbound': agent('inbound'),
    '/mcp/swap': agent('swap'),
    '/mcp/approval': agent('approval'),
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
