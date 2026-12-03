/*
 * Stands in for cloudflared in the tunnel tests. It prints what cloudflared prints for
 * a quick tunnel, in the way named by its first argument:
 *   ready   the address in a box, then a registered connection, then keeps running
 *   split   the same, with the address split across two writes
 *   dies    an error, then exits
 *   silent  nothing, and keeps running
 */
const mode = process.argv[2];
const say = (text) => process.stderr.write(text);
const keepRunning = () => setInterval(() => {}, 1000);

if (mode === 'ready' || mode === 'split') {
  say('2026-12-03T16:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...\n');
  say('2026-12-03T16:00:01Z INF +--------------------------------------------------------------------------------------------+\n');
  if (mode === 'split') {
    say('2026-12-03T16:00:01Z INF |  https://brave-otter-');
    setTimeout(() => say('lamp-river.trycloudflare.com                                       |\n'), 20);
  } else {
    say('2026-12-03T16:00:01Z INF |  https://brave-otter-lamp-river.trycloudflare.com                                       |\n');
  }
  setTimeout(() => say('2026-12-03T16:00:03Z INF Registered tunnel connection connIndex=0 location=mia01 protocol=quic\n'), 60);
  keepRunning();
} else if (mode === 'dies') {
  say('2026-12-03T16:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...\n');
  say('quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed\n');
  setTimeout(() => process.exit(1), 20);
} else {
  keepRunning();
}
