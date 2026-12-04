/*
 * `npm run setup-agents`: reading the agent files, and making or updating the agents
 * against a stand-in for the ElevenLabs API.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { agentPatch, readAgentFile, setupAgent } from '../lib/agents.js';
import { HOME } from '../lib/config.js';
import { SetupError } from '../lib/elevenlabs.js';

const FILE = `# An agent

Notes.

## First message

\`\`\`
Hello. {{opening_question}}
\`\`\`

## System prompt

\`\`\`
# Who you are
You are a test.

# This call
{{call_note}} The caller is {{system__caller_id}}.
\`\`\`

## Settings

\`\`\`json
{ "name": "Test agent", "mcp_server": "Aftersales inbound", "fetch_initiation_data": true,
  "dynamic_variable_placeholders": { "opening_question": "How can I help?", "call_note": "A test." } }
\`\`\`
`;

describe('agent files', () => {
  test('the three blocks are read', () => {
    const spec = readAgentFile(FILE);
    assert.equal(spec.name, 'Test agent');
    assert.equal(spec.mcpServer, 'Aftersales inbound');
    assert.equal(spec.firstMessage, 'Hello. {{opening_question}}');
    assert.match(spec.prompt, /^# Who you are\nYou are a test\./);
    assert.deepEqual(spec.used.sort(), ['call_note', 'opening_question']);
  });

  test('Windows line endings read the same', () => {
    assert.deepEqual(readAgentFile(FILE.replace(/\n/g, '\r\n')), readAgentFile(FILE));
  });

  test('a variable without a placeholder is caught', () => {
    const file = FILE.replace('"call_note": "A test."', '"other": "x"');
    assert.throws(() => readAgentFile(file), /\{\{call_note\}\} a placeholder/);
  });

  test('a missing block is named', () => {
    assert.throws(() => readAgentFile(FILE.replace('## System prompt', '## Prompt')), /"## System prompt"/);
  });

  test('the inbound agent file reads', () => {
    const spec = readAgentFile(readFileSync(path.join(HOME, 'agents', 'inbound.md'), 'utf8'), 'inbound.md');
    assert.equal(spec.mcpServer, 'Aftersales inbound');
    assert.match(spec.firstMessage, /AI assistant\. \{\{opening_question\}\}$/);
    assert.match(spec.prompt, /\{\{call_note\}\}/);
    assert.deepEqual(spec.used.sort(), ['call_note', 'opening_question']);
    assert.equal(spec.fetchInitiationData, true);
    assert.equal(spec.voicemailDetection, false);
  });

  test('the approval agent file reads: voicemail detection, the inbound voice, no call-start webhook', () => {
    const spec = readAgentFile(readFileSync(path.join(HOME, 'agents', 'approval.md'), 'utf8'), 'approval.md');
    assert.equal(spec.name, 'NADA Aftersales Approval');
    assert.equal(spec.mcpServer, 'Aftersales approval');
    assert.deepEqual(spec.used.sort(), ['car', 'customer_title']);
    assert.equal(spec.voicemailDetection, true);
    assert.equal(spec.fetchInitiationData, false);
    assert.equal(spec.voiceFrom, 'NADA Aftersales Inbound');
  });

  test('the swap agent file reads: voicemail detection, the inbound voice, no call-start webhook', () => {
    const spec = readAgentFile(readFileSync(path.join(HOME, 'agents', 'swap.md'), 'utf8'), 'swap.md');
    assert.equal(spec.mcpServer, 'Aftersales swap');
    assert.deepEqual(spec.used.sort(), ['car', 'customer_title']);
    assert.equal(spec.voicemailDetection, true);
    assert.equal(spec.fetchInitiationData, false);
    assert.equal(spec.voiceFrom, 'NADA Aftersales Inbound');
    const body = agentPatch(spec, 'mcp_swap');
    assert.equal(body.platform_settings.overrides.enable_conversation_initiation_client_data_from_webhook, false);
    assert.equal(body.conversation_config.agent.prompt.built_in_tools.voicemail_detection.params.system_tool_type, 'voicemail_detection');
    assert.equal(body.conversation_config.agent.prompt.built_in_tools.voicemail_detection.params.voicemail_message, undefined);
  });
});

/** A stand-in for the API: agents by id, and every write. */
function fakeApi({ agents = {}, ignore = [], drift = null } = {}) {
  const writes = [];
  const merge = (a, b) => {
    for (const [k, v] of Object.entries(b)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) a[k] = merge(a[k] && typeof a[k] === 'object' ? a[k] : {}, v);
      else a[k] = v;
    }
    return a;
  };
  return {
    writes,
    agents,
    async get(p) {
      if (p === '/v1/convai/mcp-servers') return { mcp_servers: [{ id: 'mcp_in', config: { name: 'Aftersales inbound' } }] };
      if (p.startsWith('/v1/convai/agents?')) return { agents: Object.values(agents).map((a) => ({ agent_id: a.agent_id, name: a.name })) };
      const id = p.split('/').pop();
      return structuredClone(agents[id]);
    },
    async post(p, body) {
      writes.push(['POST', p, body]);
      agents.agent_new = merge({ agent_id: 'agent_new' }, structuredClone(body));
      return { agent_id: 'agent_new' };
    },
    async patch(p, body) {
      writes.push(['PATCH', p, body]);
      const id = p.split('/').pop();
      const b = structuredClone(body);
      for (const k of ignore) delete b.platform_settings[k];
      merge(agents[id], b);
      if (drift) drift(agents[id]);
      return {};
    },
  };
}

const existing = () => ({
  agent_id: 'agent_1',
  name: 'Test agent',
  conversation_config: {
    agent: {
      first_message: 'Old hello.',
      language: 'en',
      prompt: { prompt: 'Old prompt', llm: 'some-llm', mcp_server_ids: ['mcp_in'], built_in_tools: { end_call: { name: 'end_call', description: 'mine', params: { system_tool_type: 'end_call' } } } },
      dynamic_variables: { dynamic_variable_placeholders: {} },
    },
    tts: { voice_id: 'voice_1' },
    conversation: { monitoring_enabled: false },
  },
  platform_settings: { overrides: {}, privacy: { record_voice: true, retention_days: 30 } },
});

describe('setting up an agent', () => {
  const spec = readAgentFile(FILE);

  test('--check changes nothing, and says what would change', async () => {
    const api = fakeApi({ agents: { agent_1: existing() } });
    const r = await setupAgent(api, spec, { check: true });
    assert.equal(api.writes.length, 0);
    assert.deepEqual(r.changed.map(([k]) => k), ['first_message', 'prompt', 'dynamic_variable_placeholders', 'monitoring_enabled', 'fetch_initiation_data', 'record_voice']);
  });

  test('an update sets only what the file owns, and keeps the dashboard\'s End call', async () => {
    const api = fakeApi({ agents: { agent_1: existing() } });
    const r = await setupAgent(api, spec);
    assert.equal(api.writes.length, 1);
    const [method, p, body] = api.writes[0];
    assert.equal(method, 'PATCH');
    assert.equal(p, '/v1/convai/agents/agent_1');
    assert.equal(body.conversation_config.agent.prompt.built_in_tools.end_call.description, 'mine');
    assert.equal(body.conversation_config.tts, undefined);
    assert.equal(body.conversation_config.agent.prompt.llm, undefined);
    assert.deepEqual(r.drift, []);
    const after = api.agents.agent_1;
    assert.equal(after.conversation_config.tts.voice_id, 'voice_1');
    assert.equal(after.conversation_config.conversation.monitoring_enabled, true);
    assert.equal(after.platform_settings.overrides.enable_conversation_initiation_client_data_from_webhook, true);
    assert.equal(after.platform_settings.privacy.retention_days, 30);
  });

  test('a second run changes nothing', async () => {
    const api = fakeApi({ agents: { agent_1: existing() } });
    await setupAgent(api, spec);
    const r = await setupAgent(api, spec);
    assert.equal(api.writes.length, 1);
    assert.deepEqual(r.changed, []);
  });

  test('a missing agent is made', async () => {
    const api = fakeApi();
    const r = await setupAgent(api, spec);
    assert.equal(r.created, true);
    const [method, p, body] = api.writes[0];
    assert.equal(method, 'POST');
    assert.equal(p, '/v1/convai/agents/create');
    assert.deepEqual(body, agentPatch(spec, 'mcp_in'));
    assert.equal(body.conversation_config.agent.prompt.built_in_tools.end_call.params.system_tool_type, 'end_call');
  });

  test("a change ElevenLabs didn't take is reported", async () => {
    const api = fakeApi({ agents: { agent_1: existing() }, ignore: ['overrides'] });
    await assert.rejects(setupAgent(api, spec), /fetch_initiation_data/);
  });

  test('a field the file doesn\'t own that changed anyway is reported', async () => {
    const api = fakeApi({ agents: { agent_1: existing() }, drift: (a) => { a.conversation_config.tts.voice_id = 'default'; } });
    const r = await setupAgent(api, spec);
    assert.deepEqual(r.drift, [['voice_id', 'voice_1', 'default']]);
  });

  const SWAP_FILE = FILE.replace('"name": "Test agent"', '"name": "Swap test"').replace('"fetch_initiation_data": true,', '"voicemail_detection": true, "voice_from": "Test agent",');

  test("a new agent with voice_from starts with that agent's voice, voice model, LLM and language", async () => {
    const from = existing();
    from.conversation_config.tts.model_id = 'tts_model_1';
    const api = fakeApi({ agents: { agent_1: from } });
    await setupAgent(api, readAgentFile(SWAP_FILE));
    const [method, , body] = api.writes[0];
    assert.equal(method, 'POST');
    assert.deepEqual(body.conversation_config.tts, { voice_id: 'voice_1', model_id: 'tts_model_1' });
    assert.equal(body.conversation_config.agent.prompt.llm, 'some-llm');
    assert.equal(body.conversation_config.agent.language, 'en');
    assert.ok(body.conversation_config.agent.prompt.built_in_tools.voicemail_detection);
    assert.equal(body.platform_settings.overrides.enable_conversation_initiation_client_data_from_webhook, false);
  });

  test('with no agent to copy the voice from, a new one keeps the default and says so', async () => {
    const api = fakeApi();
    const said = [];
    await setupAgent(api, readAgentFile(SWAP_FILE), { log: (l) => said.push(l) });
    assert.equal(api.writes[0][2].conversation_config.tts, undefined);
    assert.ok(said.some((l) => /pick one in the dashboard/.test(l)));
  });

  test('an update leaves a voicemail tool set up in the dashboard as it is', async () => {
    const swap = existing();
    swap.name = 'Swap test';
    swap.conversation_config.agent.prompt.built_in_tools.voicemail_detection = { name: 'voicemail_detection', description: 'mine', params: { system_tool_type: 'voicemail_detection', voicemail_message: 'Call us back' } };
    const api = fakeApi({ agents: { agent_1: swap } });
    const r = await setupAgent(api, readAgentFile(SWAP_FILE));
    assert.equal(api.writes[0][2].conversation_config.agent.prompt.built_in_tools.voicemail_detection.description, 'mine');
    assert.deepEqual(r.drift, []);
  });

  test('a missing MCP server says to run npm start', async () => {
    const api = fakeApi();
    api.get = async () => ({ mcp_servers: [] });
    await assert.rejects(setupAgent(api, spec), (err) => err instanceof SetupError && /npm start/.test(err.message));
  });
});
