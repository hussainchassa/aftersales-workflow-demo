/*
 * The switchboard's settings. Secrets come from switchboard/.env and the real people
 * from switchboard/people.json. Both are gitignored; the example files beside them
 * show what goes in. Nothing starts if a setting is missing, and the error names it.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The switchboard folder. */
export const HOME = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export class ConfigError extends Error {}

const REQUIRED = [
  { key: 'MCP_SECRET', min: 32, why: 'ElevenLabs sends it with every MCP request' },
  { key: 'TAB_KEY', min: 24, why: 'the prototype tab needs it to connect' },
];

/** The settings from an environment, checked. Pure, so tests can pass their own. */
export function configFrom(env, people = null) {
  const missing = REQUIRED.filter((s) => String(env[s.key] || '').length < s.min);
  if (missing.length) {
    throw new ConfigError(missing.map((s) => `${s.key} is missing from switchboard/.env, or shorter than ${s.min} characters. It's needed because ${s.why}.`).join('\n'));
  }
  return {
    port: Number(env.PORT || 8787),
    host: env.HOST || '127.0.0.1',
    mcpSecret: env.MCP_SECRET,
    tabKey: env.TAB_KEY,
    // Optional for `npm run serve`; with it, phone calls are watched (lib/monitor.js), and
    // the swap call can be placed (lib/outbound.js).
    elevenLabsKey: env.ELEVENLABS_API_KEY || null,
    people,
  };
}

/**
 * The real people who take over story roles, or null without people.json.
 *   caller: phones in, and takes Mr. Patel's place in the booking story
 *   swap:   is phoned to move a booking, and takes Ms. Hughes's place
 */
export function peopleFrom(json) {
  const people = {};
  for (const role of ['caller', 'swap']) {
    const p = json[role];
    if (!p) continue;
    for (const field of ['name', 'title', 'phone', 'car.plate', 'car.make', 'car.model']) {
      const value = field.split('.').reduce((o, k) => (o ? o[k] : undefined), p);
      if (!value) throw new ConfigError(`people.json: "${role}" needs ${field}.`);
    }
    people[role] = p;
  }
  return Object.keys(people).length ? people : null;
}

/** Reads .env (if present) into the environment, and people.json (if present). */
export function readSettings(dir = HOME) {
  const envFile = path.join(dir, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const peopleFile = path.join(dir, 'people.json');
  let people = null;
  if (existsSync(peopleFile)) {
    try {
      people = peopleFrom(JSON.parse(readFileSync(peopleFile, 'utf8')));
    } catch (err) {
      throw err instanceof ConfigError ? err : new ConfigError(`people.json isn't valid JSON: ${err.message}`);
    }
  }
  return configFrom(process.env, people);
}

/** readSettings for a command: on a settings problem, says what's wrong and exits. */
export function readSettingsOrExit() {
  try {
    return readSettings();
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    console.error('See switchboard/.env.example.');
    process.exit(1);
  }
}
