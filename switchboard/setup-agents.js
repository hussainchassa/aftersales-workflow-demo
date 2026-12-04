/*
 * `npm run setup-agents`: makes or updates the agents in ElevenLabs from their files in
 * agents/ (lib/agents.js says which fields the files own).
 *
 *   npm run setup-agents               make or update every agent
 *   npm run setup-agents -- --check    change nothing; say what would change
 *
 * Run `npm start` once first: it makes the MCP servers the agents use.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setupAgent, readAgentFile, shown } from './lib/agents.js';
import { HOME, readSettingsOrExit } from './lib/config.js';
import { elevenLabs } from './lib/elevenlabs.js';
import { log } from './lib/log.js';

const config = readSettingsOrExit();
if (!config.elevenLabsKey) {
  console.error('ELEVENLABS_API_KEY is missing from switchboard/.env.');
  process.exit(1);
}
const check = process.argv.includes('--check');
const api = elevenLabs({ apiKey: config.elevenLabsKey });
const dir = path.join(HOME, 'agents');

let failed = false;
for (const file of readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
  try {
    const spec = readAgentFile(readFileSync(path.join(dir, file), 'utf8'), `agents/${file}`);
    const { changed, drift } = await setupAgent(api, spec, { check, log });
    for (const [field, before, after] of changed) console.log(`    ${field}: ${shown(before)}  →  ${shown(after)}`);
    if (drift.length) {
      failed = true;
      console.error(`  These changed too, though the file doesn't set them. Put them back in the dashboard:`);
      for (const [field, before, after] of drift) console.error(`    ${field}: was ${shown(before)}, now ${shown(after)}`);
    }
  } catch (err) {
    failed = true;
    console.error(`agents/${file}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
