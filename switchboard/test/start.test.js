/*
 * `npm start`'s parts, without the internet: the tunnel with a stand-in cloudflared,
 * and the ElevenLabs calls against a stand-in API.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTunnel, startTunnel, waitForDns, waitForPublic } from '../lib/tunnel.js';
import { checkReach, elevenLabs, ensureRemote, pointAt, SetupError } from '../lib/elevenlabs.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-cloudflared.js');
const fakeTunnel = (mode, more = {}) => startTunnel({ port: 8787, command: process.execPath, args: [FAKE, mode], ...more });

describe('the tunnel', () => {
  test('waits for the address and a registered connection', async () => {
    const tunnel = await fakeTunnel('ready');
    assert.equal(tunnel.url, 'https://brave-otter-lamp-river.trycloudflare.com');
    tunnel.stop();
  });

  test('reads an address split across two writes', async () => {
    const tunnel = await fakeTunnel('split');
    assert.equal(tunnel.url, 'https://brave-otter-lamp-river.trycloudflare.com');
    tunnel.stop();
  });

  test("if cloudflared exits first, the error shows what it said", async () => {
    await assert.rejects(fakeTunnel('dies'), /stopped \(exit 1\)[\s\S]*status 429/);
  });

  test('a busy Cloudflare (429) is tried again, then given up on', async () => {
    const said = [];
    await assert.rejects(
      openTunnel({ port: 8787, command: process.execPath, args: [FAKE, 'dies'], log: (l) => said.push(l) }, { tries: 3, waitMs: 1 }),
      /status 429/,
    );
    assert.equal(said.filter((l) => /Trying again/.test(l)).length, 2);
  });

  test('other failures are not tried again', async () => {
    const said = [];
    await assert.rejects(openTunnel({ port: 8787, command: 'no-such-cloudflared', log: (l) => said.push(l) }, { waitMs: 1 }), /isn't installed/);
    assert.equal(said.length, 0);
  });

  test('gives up after the time limit', async () => {
    await assert.rejects(fakeTunnel('silent', { timeoutMs: 300 }), /wasn't ready after 0.3 seconds/);
  });

  test('says plainly when cloudflared is missing', async () => {
    await assert.rejects(startTunnel({ port: 8787, command: 'no-such-cloudflared' }), /isn't installed/);
  });

  test('waits until the public address works several times in a row', async () => {
    // Not found, found, a Cloudflare error, then found three times.
    const replies = ['ENOTFOUND', 200, 530, 200, 200, 200];
    let asked = 0;
    const fetch = async () => {
      const r = replies[asked++];
      if (r === 'ENOTFOUND') throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      return new Response('', { status: r });
    };
    await waitForPublic('https://x.trycloudflare.com/', { fetch, everyMs: 1 });
    assert.equal(asked, 6);
  });

  test("waits for the name in Cloudflare's DNS, and skips that if it can't ask", async () => {
    let asked = 0;
    const notYet = { resolve4: async () => { if (++asked < 3) throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); return ['104.16.0.1']; } };
    assert.equal(await waitForDns('x.trycloudflare.com', { resolver: notYet, everyMs: 1 }), true);
    assert.equal(asked, 3);

    const blocked = { resolve4: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } };
    const said = [];
    assert.equal(await waitForDns('x.trycloudflare.com', { resolver: blocked, log: (l) => said.push(l) }), false);
    assert.match(said[0], /skipping/);

    const never = { resolve4: async () => { throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); } };
    await assert.rejects(waitForDns('x.trycloudflare.com', { resolver: never, everyMs: 5, timeoutMs: 30 }), /wasn't in DNS/);
  });

  test('and gives up with the last thing it saw', async () => {
    const fetch = async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
    await assert.rejects(waitForPublic('https://x.trycloudflare.com/', { fetch, everyMs: 5, timeoutMs: 50 }), /didn't start working.*ENOTFOUND/);
  });

  test('reports a tunnel that stops later, but not one that was stopped', async () => {
    let exited = null;
    const tunnel = await fakeTunnel('ready', { onExit: (code) => { exited = code; } });
    tunnel.stop();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(exited, null);
  });
});

/** A stand-in for the ElevenLabs API: just enough state to answer npm start's calls. */
function fakeElevenLabs({ bearer = [{ id: 'auth_1', name: 'Switchboard', auth_type: 'bearer_auth' }], reachableAfter = 0 } = {}) {
  const state = {
    secrets: [{ type: 'stored', secret_id: 'sec_mcp', name: 'MCP_Secret' }],
    values: {},
    servers: [],
    settings: null,
    calls: [],
    toolCalls: 0,
  };
  let next = 1;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  const fetch = async (url, { method, headers, body }) => {
    const { pathname, searchParams } = new URL(url);
    const data = body ? JSON.parse(body) : undefined;
    state.calls.push({ method, path: pathname, data });
    if (headers['xi-api-key'] !== 'test-key') return reply(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });

    if (method === 'GET' && pathname === '/v1/workspace/auth-connections') return reply(200, { auth_connections: [...bearer, { id: 'oauth_1', name: 'Other', auth_type: 'oauth2' }] });
    if (method === 'GET' && pathname === '/v1/convai/secrets') {
      const search = searchParams.get('search') ?? '';
      return reply(200, { secrets: state.secrets.filter((s) => s.name.startsWith(search)) });
    }
    if (method === 'POST' && pathname === '/v1/convai/secrets') {
      const secret = { type: 'stored', secret_id: `sec_${next++}`, name: data.name };
      state.secrets.push(secret);
      state.values[secret.secret_id] = data.value;
      return reply(200, secret);
    }
    const secretPatch = /^\/v1\/convai\/secrets\/(\w+)$/.exec(pathname);
    if (method === 'PATCH' && secretPatch) {
      state.values[secretPatch[1]] = data.value;
      return reply(200, { type: 'stored', secret_id: secretPatch[1], name: data.name });
    }
    if (method === 'GET' && pathname === '/v1/convai/mcp-servers') return reply(200, { mcp_servers: state.servers });
    if (method === 'POST' && pathname === '/v1/convai/mcp-servers') {
      const server = { id: `mcp_${next++}`, config: data.config };
      state.servers.push(server);
      return reply(200, server);
    }
    if (method === 'GET' && /^\/v1\/convai\/mcp-servers\/\w+\/tools$/.test(pathname)) {
      state.toolCalls++;
      if (state.toolCalls <= reachableAfter) return reply(200, { success: false, tools: [], error_message: 'Name or service not known' });
      return reply(200, { success: true, tools: [{ name: 'get_demo_date', inputSchema: {} }] });
    }
    if (method === 'PATCH' && pathname === '/v1/convai/settings') {
      state.settings = data;
      return reply(200, data);
    }
    return reply(404, { detail: 'Not Found' });
  };
  return { api: elevenLabs({ apiKey: 'test-key', fetch }), state, fetch };
}

const BASE = 'https://brave-otter-lamp-river.trycloudflare.com';

describe('ElevenLabs', () => {
  test('the first run makes a URL secret and an MCP server for each agent', async () => {
    const { api, state } = fakeElevenLabs();
    const remote = await ensureRemote(api, BASE, { env: {} });

    assert.deepEqual(Object.keys(remote.servers), ['inbound', 'swap', 'approval']);
    assert.equal(remote.authConnectionId, 'auth_1');
    assert.equal(remote.mcpSecretId, 'sec_mcp');
    assert.equal(state.servers.length, 3);

    const inbound = state.servers.find((s) => s.config.name === 'Aftersales inbound');
    assert.deepEqual(inbound.config.url, { secret_id: remote.servers.inbound.urlSecretId });
    assert.equal(inbound.config.transport, 'STREAMABLE_HTTP');
    assert.equal(inbound.config.approval_policy, 'auto_approve_all');
    assert.deepEqual(inbound.config.auth_connection, { auth_connection_id: 'auth_1' });
    assert.equal(state.values[remote.servers.inbound.urlSecretId], `${BASE}/mcp/inbound`);
  });

  test('later runs find them by name and make nothing new', async () => {
    const { api, state } = fakeElevenLabs();
    const first = await ensureRemote(api, BASE, { env: {} });
    const made = state.calls.filter((c) => c.method === 'POST').length;
    const second = await ensureRemote(api, 'https://other.trycloudflare.com', { env: {} });
    assert.deepEqual(second, first);
    assert.equal(state.calls.filter((c) => c.method === 'POST').length, made);
  });

  test('each run points the URL secrets and the webhook at the new address', async () => {
    const { api, state } = fakeElevenLabs();
    const remote = await ensureRemote(api, BASE, { env: {} });
    const next = 'https://quiet-fox-hill-sea.trycloudflare.com';
    await pointAt(api, remote, next);

    for (const name of ['inbound', 'swap', 'approval']) {
      assert.equal(state.values[remote.servers[name].urlSecretId], `${next}/mcp/${name}`);
    }
    assert.deepEqual(state.settings, {
      conversation_initiation_client_data_webhook: {
        url: `${next}/call-start`,
        request_headers: { Authorization: { secret_id: 'sec_mcp' } },
      },
    });
    // The MCP servers themselves are never changed.
    assert.equal(state.calls.filter((c) => c.path.startsWith('/v1/convai/mcp-servers/') && c.method === 'PATCH').length, 0);
  });

  test('no Bearer auth connection, or several, is explained', async () => {
    await assert.rejects(ensureRemote(fakeElevenLabs({ bearer: [] }).api, BASE, { env: {} }), (err) => err instanceof SetupError && /no Bearer auth connection/.test(err.message));
    const two = [{ id: 'auth_1', name: 'One', auth_type: 'bearer_auth' }, { id: 'auth_2', name: 'Two', auth_type: 'bearer_auth' }];
    await assert.rejects(ensureRemote(fakeElevenLabs({ bearer: two }).api, BASE, { env: {} }), /2 Bearer auth connections.*"One" auth_1.*ELEVENLABS_AUTH_CONNECTION_ID/);
    const remote = await ensureRemote(fakeElevenLabs({ bearer: two }).api, BASE, { env: { ELEVENLABS_AUTH_CONNECTION_ID: 'auth_2' } });
    assert.equal(remote.authConnectionId, 'auth_2');
  });

  test('a missing MCP_Secret workspace secret is explained', async () => {
    const { api, state } = fakeElevenLabs();
    state.secrets = [];
    await assert.rejects(ensureRemote(api, BASE, { env: {} }), /no secret called "MCP_Secret"/);
  });

  test('a refused key says which setting to check, and never shows the key', async () => {
    const { fetch } = fakeElevenLabs();
    const api = elevenLabs({ apiKey: 'wrong-key-value', fetch });
    await assert.rejects(ensureRemote(api, BASE, { env: {} }), (err) => /\(401\): Invalid API key/.test(err.message) && /ELEVENLABS_API_KEY/.test(err.message) && !err.message.includes('wrong-key-value'));
  });

  test('checking reach tries again while the new address settles', async () => {
    const { api } = fakeElevenLabs({ reachableAfter: 2 });
    const remote = await ensureRemote(api, BASE, { env: {} });
    const said = [];
    const reached = await checkReach(api, remote, { delayMs: 1, log: (line) => said.push(line) });
    assert.deepEqual(reached, { inbound: ['get_demo_date'], swap: ['get_demo_date'], approval: ['get_demo_date'] });
    assert.equal(said.length, 2);
  });

  test('and gives up with the reason ElevenLabs gave', async () => {
    const { api } = fakeElevenLabs({ reachableAfter: 99 });
    const remote = await ensureRemote(api, BASE, { env: {} });
    await assert.rejects(checkReach(api, remote, { tries: 2, delayMs: 1 }), /couldn't reach \/mcp\/inbound.*Name or service not known/);
  });
});
