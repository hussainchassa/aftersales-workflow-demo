/*
 * What `npm start` needs from ElevenLabs, over its REST API (xi-api-key header).
 *
 * The tunnel's address changes on every run, but ElevenLabs can't change an MCP
 * server's URL once it's made. So each server's URL lives in a workspace secret
 * (the API accepts { secret_id } as a URL), and each run only updates the secrets:
 *
 *   secret  aftersales_mcp_url_inbound   = https://<tunnel>/mcp/inbound
 *   server  Aftersales inbound           url: { secret_id }  ← never changes
 *
 * Everything is found by name on each run, and made if it's missing, so nothing goes
 * stale if something is deleted in the dashboard.
 */

export const ENDPOINTS = ['inbound', 'swap', 'approval'];

const serverName = (name) => `Aftersales ${name}`;
const urlSecretName = (name) => `aftersales_mcp_url_${name}`;
export const endpointUrl = (base, name) => `${base}/mcp/${name}`;
export const webhookUrl = (base) => `${base}/call-start`;

export class ElevenLabsError extends Error {
  constructor(status, method, path, body) {
    const detail = body?.detail?.message ?? body?.detail ?? body?.raw ?? body;
    let message = `ElevenLabs refused ${method} ${path.split('?')[0]} (${status}): ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
    if (status === 401 || status === 403) {
      message += '\nCheck ELEVENLABS_API_KEY in switchboard/.env, and that the key is allowed to use this part of the API.';
    }
    super(message);
    this.status = status;
  }
}

/** A small client. `fetch` can be swapped for a stand-in in tests. */
export function elevenLabs({ apiKey, base = 'https://api.elevenlabs.io', fetch = globalThis.fetch }) {
  async function call(method, path, body) {
    const headers = { 'xi-api-key': apiKey };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) throw new ElevenLabsError(res.status, method, path, data);
    return data;
  }
  return {
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    patch: (path, body) => call('PATCH', path, body),
    del: (path) => call('DELETE', path),
  };
}

export class SetupError extends Error {}

async function findSecret(api, name) {
  const { secrets = [] } = await api.get(`/v1/convai/secrets?search=${encodeURIComponent(name)}&include_dependencies=false&page_size=100`);
  return secrets.find((s) => s.name === name) ?? null;
}

/**
 * Finds, or makes, what ElevenLabs needs. Returns
 *   { authConnectionId, mcpSecretId, servers: { inbound: { id, urlSecretId }, ... } }
 * `base` is the tunnel's address, used as the value of any URL secret it makes.
 */
export async function ensureRemote(api, base, { env = process.env, log = () => {} } = {}) {
  // The Bearer auth connection made in the dashboard in step 1. It sends MCP_SECRET.
  let authConnectionId = env.ELEVENLABS_AUTH_CONNECTION_ID;
  if (!authConnectionId) {
    const { auth_connections = [] } = await api.get('/v1/workspace/auth-connections');
    const bearer = auth_connections.filter((c) => c.auth_type === 'bearer_auth');
    if (bearer.length === 0) {
      throw new SetupError('The workspace has no Bearer auth connection. Make one in the ElevenLabs dashboard that uses the MCP_Secret workspace secret, as in step 1.');
    }
    if (bearer.length > 1) {
      throw new SetupError(`The workspace has ${bearer.length} Bearer auth connections (${bearer.map((c) => `"${c.name}" ${c.id}`).join(', ')}). Put the right one's id in switchboard/.env as ELEVENLABS_AUTH_CONNECTION_ID.`);
    }
    authConnectionId = bearer[0].id;
    log(`Auth connection: "${bearer[0].name}"`);
  }

  // The same secret again, by itself, for the call-start webhook's header.
  const mcpSecretName = env.ELEVENLABS_MCP_SECRET_NAME || 'MCP_Secret';
  const mcpSecret = await findSecret(api, mcpSecretName);
  if (!mcpSecret) {
    throw new SetupError(`The workspace has no secret called "${mcpSecretName}". It should hold the same value as MCP_SECRET in switchboard/.env.`);
  }

  const { mcp_servers = [] } = await api.get('/v1/convai/mcp-servers');
  const servers = {};
  for (const name of ENDPOINTS) {
    let urlSecret = await findSecret(api, urlSecretName(name));
    if (!urlSecret) {
      urlSecret = await api.post('/v1/convai/secrets', { type: 'new', name: urlSecretName(name), value: endpointUrl(base, name) });
      log(`Made the secret ${urlSecretName(name)}`);
    }
    let server = mcp_servers.find((s) => s.config?.name === serverName(name));
    if (!server) {
      server = await api.post('/v1/convai/mcp-servers', {
        config: {
          name: serverName(name),
          description: `The aftersales prototype's ${name} call tools, through the switchboard.`,
          url: { secret_id: urlSecret.secret_id },
          transport: 'STREAMABLE_HTTP',
          approval_policy: 'auto_approve_all',
          auth_connection: { auth_connection_id: authConnectionId },
        },
      });
      log(`Made the MCP server "${serverName(name)}"`);
    }
    servers[name] = { id: server.id, urlSecretId: urlSecret.secret_id };
  }
  return { authConnectionId, mcpSecretId: mcpSecret.secret_id, servers };
}

/** Points the URL secrets and the call-start webhook at this run's tunnel. */
export async function pointAt(api, remote, base, { log = () => {} } = {}) {
  for (const [name, { urlSecretId }] of Object.entries(remote.servers)) {
    await api.patch(`/v1/convai/secrets/${urlSecretId}`, { type: 'update', name: urlSecretName(name), value: endpointUrl(base, name) });
  }
  await api.patch('/v1/convai/settings', {
    conversation_initiation_client_data_webhook: {
      url: webhookUrl(base),
      request_headers: { Authorization: { secret_id: remote.mcpSecretId } },
    },
  });
  log(`ElevenLabs now points at ${base}`);
}

/**
 * Asks ElevenLabs for each server's tools, which makes it call us through the tunnel.
 * A new tunnel address can take a few seconds to resolve, so it tries a few times.
 * Resolves with each endpoint's tool names: { inbound: ['find_customer', ...], ... }.
 */
export async function checkReach(api, remote, { tries = 6, delayMs = 5000, log = () => {} } = {}) {
  const reached = {};
  for (const [name, { id }] of Object.entries(remote.servers)) {
    for (let attempt = 1; ; attempt++) {
      const result = await api.get(`/v1/convai/mcp-servers/${id}/tools`).catch((err) => ({ success: false, error_message: err.message }));
      if (result.success) {
        reached[name] = (result.tools ?? []).map((t) => t.name);
        break;
      }
      if (attempt >= tries) {
        throw new SetupError(`ElevenLabs couldn't reach /mcp/${name} through the tunnel: ${result.error_message ?? 'no reason given'}`);
      }
      log(`ElevenLabs can't reach /mcp/${name} yet (${result.error_message ?? 'no reason given'}), trying again (${attempt} of ${tries - 1})`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return reached;
}
