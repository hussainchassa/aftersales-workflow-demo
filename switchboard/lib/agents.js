/*
 * `npm run setup-agents`: makes each agent in ElevenLabs from its file in agents/, or
 * updates it. The file owns a few fields (agentPatch lists them); everything else, such
 * as the voice and the LLM, is left as it was set in the dashboard.
 *
 * An agent file is markdown, with three fenced blocks under these headings:
 *   ## First message    the agent's first words
 *   ## System prompt    its prompt
 *   ## Settings         JSON: { name, mcp_server, dynamic_variable_placeholders,
 *                              fetch_initiation_data?, voicemail_detection?, voice_from? }
 *
 * fetch_initiation_data: a phone call asks the switchboard's /call-start who's calling
 *                        (the inbound agent). Off unless true.
 * voicemail_detection:   the agent hangs up, without a message, on reaching voicemail (an
 *                        agent that phones people). Off unless true.
 * voice_from:            a new agent starts with this agent's voice and LLM, so every call
 *                        sounds like the same person. Only when it's made: after that, the
 *                        voice is the dashboard's.
 */
import { SetupError } from './elevenlabs.js';

/** The fenced block under a "## heading", or null. */
function blockUnder(text, heading) {
  const at = text.search(new RegExp(`^## ${heading}\\s*$`, 'm'));
  if (at < 0) return null;
  const m = /^```[a-z]*\n([\s\S]*?)\n```\s*$/m.exec(text.slice(at));
  return m ? m[1] : null;
}

/** An agent file's contents. Throws SetupError naming what's missing. */
export function readAgentFile(text, file = 'the agent file') {
  const t = text.replace(/\r\n/g, '\n');
  const firstMessage = blockUnder(t, 'First message');
  const prompt = blockUnder(t, 'System prompt');
  const settingsText = blockUnder(t, 'Settings');
  const missing = [['First message', firstMessage], ['System prompt', prompt], ['Settings', settingsText]].filter(([, v]) => !v).map(([h]) => h);
  if (missing.length) throw new SetupError(`${file} needs a fenced block under ${missing.map((h) => `"## ${h}"`).join(' and ')}.`);
  let settings;
  try { settings = JSON.parse(settingsText); } catch (err) { throw new SetupError(`${file}: the Settings block isn't valid JSON (${err.message}).`); }
  if (!settings.name || !settings.mcp_server) throw new SetupError(`${file}: Settings needs "name" and "mcp_server".`);

  // Every {{variable}} used needs a placeholder, or the dashboard's test call fails to start.
  const placeholders = settings.dynamic_variable_placeholders || {};
  const used = [...new Set([...`${firstMessage}\n${prompt}`.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => m[1]))].filter((v) => !v.startsWith('system__'));
  const unset = used.filter((v) => !(v in placeholders));
  if (unset.length) throw new SetupError(`${file}: give ${unset.map((v) => `{{${v}}}`).join(', ')} a placeholder in Settings.`);

  return {
    name: settings.name,
    mcpServer: settings.mcp_server,
    firstMessage,
    prompt: prompt.trim(),
    placeholders,
    used,
    fetchInitiationData: settings.fetch_initiation_data === true,
    voicemailDetection: settings.voicemail_detection === true,
    voiceFrom: settings.voice_from || null,
  };
}

const END_CALL = { name: 'end_call', description: '', params: { system_tool_type: 'end_call' } };
// No voicemail_message: on voicemail the agent hangs up, leaving nothing.
const VOICEMAIL = { name: 'voicemail_detection', description: '', params: { system_tool_type: 'voicemail_detection' } };

/**
 * The fields an agent file owns, as a PATCH body. `current` is the agent as it is (from
 * GET), or null for a new one: an End call or voicemail tool set up in the dashboard is
 * kept as it is.
 */
export function agentPatch(spec, mcpServerId, current = null) {
  const builtIn = current?.conversation_config?.agent?.prompt?.built_in_tools ?? {};
  const tools = { end_call: builtIn.end_call || END_CALL };
  if (spec.voicemailDetection) tools.voicemail_detection = builtIn.voicemail_detection || VOICEMAIL;
  return {
    name: spec.name,
    conversation_config: {
      agent: {
        first_message: spec.firstMessage,
        prompt: {
          prompt: spec.prompt,
          mcp_server_ids: [mcpServerId],
          built_in_tools: tools,
        },
        dynamic_variables: { dynamic_variable_placeholders: spec.placeholders },
      },
      conversation: { monitoring_enabled: true },
    },
    platform_settings: {
      overrides: { enable_conversation_initiation_client_data_from_webhook: spec.fetchInitiationData },
      privacy: { record_voice: false },
    },
  };
}

/** The fields agentPatch sets, read from an agent, so a run can say what it changes. */
export function ownedFields(agent) {
  const c = agent?.conversation_config ?? {};
  const a = c.agent ?? {};
  const p = a.prompt ?? {};
  const ps = agent?.platform_settings ?? {};
  return {
    name: agent?.name,
    first_message: a.first_message,
    prompt: p.prompt,
    mcp_server_ids: p.mcp_server_ids,
    end_call: !!p.built_in_tools?.end_call,
    voicemail_detection: !!p.built_in_tools?.voicemail_detection,
    dynamic_variable_placeholders: a.dynamic_variables?.dynamic_variable_placeholders,
    monitoring_enabled: c.conversation?.monitoring_enabled,
    fetch_initiation_data: !!ps.overrides?.enable_conversation_initiation_client_data_from_webhook,
    record_voice: ps.privacy?.record_voice,
  };
}

/** The fields a setup run must not touch, to check it didn't. */
export function keptFields(agent) {
  const c = agent?.conversation_config ?? {};
  const p = c.agent?.prompt ?? {};
  const others = Object.entries(p.built_in_tools ?? {}).filter(([k, v]) => v && k !== 'end_call' && k !== 'voicemail_detection').map(([k]) => k).sort();
  return {
    voice_id: c.tts?.voice_id,
    tts_model: c.tts?.model_id,
    language: c.agent?.language,
    llm: p.llm,
    temperature: p.temperature,
    tool_ids: p.tool_ids,
    knowledge_base: (p.knowledge_base ?? []).map((k) => k.id),
    other_system_tools: others,
    retention_days: agent?.platform_settings?.privacy?.retention_days,
  };
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Which of two field sets differ: [[field, before, after], ...]. */
export function changes(before, after) {
  return Object.keys({ ...before, ...after }).filter((k) => !same(before[k], after[k])).map((k) => [k, before[k], after[k]]);
}

/** A field's value, short enough for one line. */
export function shown(value) {
  if (value === undefined || value === null) return 'unset';
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  const one = s.replace(/\s+/g, ' ');
  return one.length > 70 ? `${one.slice(0, 67)}…` : one;
}

export async function findAgent(api, name) {
  const { agents = [] } = await api.get(`/v1/convai/agents?search=${encodeURIComponent(name)}&page_size=100`);
  const exact = agents.filter((a) => a.name === name);
  if (exact.length > 1) throw new SetupError(`ElevenLabs has ${exact.length} agents called "${name}" (${exact.map((a) => a.agent_id).join(', ')}). Rename or delete the extra ones.`);
  return exact[0] ?? null;
}

/**
 * For a new agent: the voice, voice model, LLM and language of the agent called `name`,
 * put into body. Says so if there's no such agent; the new one then has ElevenLabs' default.
 */
async function copyVoice(api, name, body, log) {
  const from = await findAgent(api, name);
  if (!from) { log(`There's no "${name}" agent to copy the voice from, so pick one in the dashboard.`); return; }
  const c = (await api.get(`/v1/convai/agents/${from.agent_id}`)).conversation_config ?? {};
  const cc = body.conversation_config;
  if (c.tts?.voice_id) cc.tts = { voice_id: c.tts.voice_id, ...(c.tts.model_id ? { model_id: c.tts.model_id } : {}) };
  if (c.agent?.prompt?.llm) cc.agent.prompt.llm = c.agent.prompt.llm;
  if (c.agent?.language) cc.agent.language = c.agent.language;
}

async function findMcpServer(api, name) {
  const { mcp_servers = [] } = await api.get('/v1/convai/mcp-servers');
  const server = mcp_servers.find((s) => s.config?.name === name);
  if (!server) throw new SetupError(`ElevenLabs has no MCP server called "${name}". Run \`npm start\` once: it makes them.`);
  return server.id;
}

/**
 * Makes or updates one agent. With check, changes nothing and says what it would do.
 * Resolves with { agentId, created, changed: [[field, before, after]], drift }.
 * drift lists fields the file doesn't own that changed anyway: it should be empty.
 */
export async function setupAgent(api, spec, { check = false, log = () => {} } = {}) {
  const mcpServerId = await findMcpServer(api, spec.mcpServer);
  const found = await findAgent(api, spec.name);

  if (!found) {
    const body = agentPatch(spec, mcpServerId);
    const changed = changes({}, ownedFields(body));
    const voice = spec.voiceFrom ? `, with the voice of "${spec.voiceFrom}"` : '';
    if (check) {
      log(`"${spec.name}" doesn't exist yet. Without --check, it would be made${voice}.`);
      return { agentId: null, created: false, changed, drift: [] };
    }
    if (spec.voiceFrom) await copyVoice(api, spec.voiceFrom, body, log);
    const { agent_id: agentId } = await api.post('/v1/convai/agents/create', body);
    log(`Made "${spec.name}" (${agentId})${body.conversation_config.tts ? voice : '. Pick its voice in the dashboard'}.`);
    return { agentId, created: true, changed, drift: [] };
  }

  const agentId = found.agent_id;
  const before = await api.get(`/v1/convai/agents/${agentId}`);
  const body = agentPatch(spec, mcpServerId, before);
  const changed = changes(ownedFields(before), ownedFields(body));
  if (check || changed.length === 0) {
    log(changed.length ? `"${spec.name}" (${agentId}) would change:` : `"${spec.name}" (${agentId}) is up to date.`);
    return { agentId, created: false, changed, drift: [] };
  }

  await api.patch(`/v1/convai/agents/${agentId}`, body);
  const after = await api.get(`/v1/convai/agents/${agentId}`);
  const drift = changes(keptFields(before), keptFields(after));
  const missed = changes(ownedFields(body), ownedFields(after));
  if (missed.length) throw new SetupError(`ElevenLabs didn't take every change to "${spec.name}": ${missed.map(([k]) => k).join(', ')}. Check the agent in the dashboard.`);
  log(`Updated "${spec.name}" (${agentId}):`);
  return { agentId, created: false, changed, drift };
}
