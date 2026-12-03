/*
 * A Cloudflare quick tunnel: a public https address for this laptop, with no account.
 * cloudflared prints the address (https://<words>.trycloudflare.com) and then, a few
 * seconds later, a line saying it has registered a connection. Only after that does the
 * address work, so startTunnel waits for both.
 *
 * Each run gets a new address, which is why `npm start` tells ElevenLabs every time.
 */
import { spawn } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';

const ADDRESS = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const READY = /Registered tunnel connection/i;

/** Where cloudflared is: $CLOUDFLARED, then the Windows installer's folder, then PATH. */
export function findCloudflared(env = process.env) {
  if (env.CLOUDFLARED) return env.CLOUDFLARED;
  const windows = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
  if (process.platform === 'win32' && existsSync(windows)) return windows;
  return 'cloudflared';
}

/**
 * Starts a tunnel to localhost:port. Resolves with { url, stop } once it's usable.
 * If it stops later, onExit is called. `command` and `args` let the tests stand in
 * for cloudflared.
 */
export function startTunnel({ port, command = findCloudflared(), args, timeoutMs = 45000, log = () => {}, onExit = () => {} }) {
  const child = spawn(command, args ?? ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stopping = false;
  const stop = () => {
    stopping = true;
    if (child.exitCode === null) child.kill();
  };

  return new Promise((resolve, reject) => {
    let url = null;
    let ready = false;
    const recent = [];
    const fail = (message) => {
      clearTimeout(timer);
      stop();
      reject(new Error(`${message}\nLast lines from cloudflared:\n  ${recent.join('\n  ') || '(none)'}`));
    };
    const timer = setTimeout(() => fail(`The tunnel wasn't ready after ${timeoutMs / 1000} seconds.`), timeoutMs);

    const line = (text) => {
      recent.push(text.trim());
      if (recent.length > 8) recent.shift();
      url ??= ADDRESS.exec(text)?.[0] ?? null;
      if (!ready && url && READY.test(text)) {
        ready = true;
        clearTimeout(timer);
        log(`Tunnel ready at ${url}`);
        resolve({ url, stop });
      }
    };
    // Output arrives in chunks that can split a line, so keep the unfinished end.
    for (const stream of [child.stdout, child.stderr]) {
      let partial = '';
      stream.on('data', (chunk) => {
        const lines = (partial + chunk).split(/\r?\n/);
        partial = lines.pop();
        lines.filter(Boolean).forEach(line);
      });
    }
    child.on('error', (err) => fail(err.code === 'ENOENT' ? `cloudflared isn't installed, or isn't at ${command}. Set CLOUDFLARED in .env to its path.` : err.message));
    child.on('exit', (code) => {
      if (!ready) return fail(`cloudflared stopped (exit ${code}) before the tunnel was ready.`);
      if (!stopping) onExit(code);
    });
  });
}

/*
 * A new trycloudflare.com name takes a few seconds to exist in DNS. Anyone who looks
 * it up before then gets "no such name", and their DNS resolver remembers that answer
 * for 60 seconds (trycloudflare.com's SOA says so). ElevenLabs looks names up from
 * many workers, so telling it the address too early left some of them unable to reach
 * us for half a minute. This laptop's own DNS did the same to the check below.
 *
 * So: first ask Cloudflare's own DNS, which knows its names first and which nothing
 * else relies on, until the name exists. Then check the address works from here.
 * Only then tell ElevenLabs.
 */

/**
 * Waits until Cloudflare's DNS (1.1.1.1) knows `host`. Resolves true, or false if this
 * network won't let us ask it (then the check below just takes longer).
 */
export async function waitForDns(host, { resolver, everyMs = 1000, timeoutMs = 30000, log = () => {} } = {}) {
  if (!resolver) {
    resolver = new Resolver({ timeout: 2000, tries: 1 });
    resolver.setServers(['1.1.1.1', '1.0.0.1']);
  }
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      await resolver.resolve4(host);
      log('The tunnel\'s name is in DNS');
      return true;
    } catch (err) {
      if (err.code !== 'ENOTFOUND' && err.code !== 'ENODATA') {
        log(`Couldn't ask Cloudflare's DNS (${err.code}), so skipping that check`);
        return false;
      }
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`The tunnel's name wasn't in DNS after ${timeoutMs / 1000} seconds.`);
}

/** Waits until the public address works from here, several times in a row. */
export async function waitForPublic(url, { okInARow = 3, everyMs = 1000, timeoutMs = 90000, fetch = globalThis.fetch, log = () => {} } = {}) {
  const until = Date.now() + timeoutMs;
  let streak = 0;
  let last = 'no reply yet';
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
      await res.arrayBuffer();
      if (res.ok) streak++;
      else { streak = 0; last = `status ${res.status}`; }
    } catch (err) {
      streak = 0;
      last = err.cause?.code ?? err.message;
    }
    if (streak >= okInARow) {
      log(`The tunnel works from here (${okInARow} in a row)`);
      return;
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`The tunnel address didn't start working within ${timeoutMs / 1000} seconds (last: ${last}).`);
}

/**
 * startTunnel, trying again when Cloudflare is rate-limiting new quick tunnels
 * ("status 429"), which it sometimes does for a minute or so.
 */
export async function openTunnel(options, { tries = 4, waitMs = 20000 } = {}) {
  const log = options.log ?? (() => {});
  for (let attempt = 1; ; attempt++) {
    try {
      return await startTunnel(options);
    } catch (err) {
      if (!/status 429/.test(err.message) || attempt >= tries) throw err;
      log(`Cloudflare is busy making quick tunnels (429). Trying again in ${waitMs / 1000} seconds (${attempt} of ${tries - 1})…`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
