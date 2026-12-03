/*
 * `npm start`: the switchboard, reachable by ElevenLabs.
 *
 *   1. starts the switchboard on this laptop
 *   2. starts a Cloudflare quick tunnel to it, and waits until its new address works
 *   3. finds (or, the first time, makes) the MCP servers and secrets in ElevenLabs
 *   4. points them, and the call-start webhook, at the new address
 *   5. asks ElevenLabs for each server's tools, which proves it can reach us
 *   6. prints the link that opens the prototype in live mode
 *
 * Ctrl-C stops the tunnel and the switchboard. `npm run serve` does step 1 alone.
 */
import { readSettingsOrExit } from './lib/config.js';
import { checkReach, elevenLabs, ensureRemote, pointAt } from './lib/elevenlabs.js';
import { log } from './lib/log.js';
import { openTunnel, waitForDns, waitForPublic } from './lib/tunnel.js';
import { liveLink, startLocal } from './server.js';

const config = readSettingsOrExit();
const apiKey = process.env.ELEVENLABS_API_KEY;
if (!apiKey) {
  console.error('ELEVENLABS_API_KEY is missing from switchboard/.env, so ElevenLabs can\'t be told where the switchboard is.');
  console.error('To run the prototype without ElevenLabs, use `npm run serve`.');
  process.exit(1);
}

const { board, port } = await startLocal(config);
let tunnel = null;

async function stop(code) {
  tunnel?.stop();
  await board.close();
  process.exit(code);
}
process.on('SIGINT', () => stop(0));

try {
  log('Starting the tunnel…');
  tunnel = await openTunnel({
    port,
    log,
    onExit: (code) => log(`The tunnel stopped (exit ${code}). ElevenLabs can't reach the switchboard; restart npm start.`),
  });
  // Before anyone else looks the new name up, and before ElevenLabs hears of it, so no
  // one caches "no such name" (see lib/tunnel.js).
  await waitForDns(new URL(tunnel.url).hostname, { log });
  await waitForPublic(`${tunnel.url}/`, { log });
  const api = elevenLabs({ apiKey });
  const remote = await ensureRemote(api, tunnel.url, { log });
  await pointAt(api, remote, tunnel.url, { log });
  const reached = await checkReach(api, remote, { log });
  for (const [name, tools] of Object.entries(reached)) log(`ElevenLabs reaches /mcp/${name}: ${tools.join(', ') || 'no tools'}`);
  console.log(liveLink(port, config.tabKey));
} catch (err) {
  console.error(`\n${err.message}\n`);
  await stop(1);
}
