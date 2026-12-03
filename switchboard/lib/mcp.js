/*
 * One MCP endpoint: checks the secret, then hands the request to the official SDK.
 *
 * Two choices make it work through a Cloudflare quick tunnel, which can't carry SSE:
 *   - Stateless: a fresh McpServer and transport for every request. Nothing is kept
 *     between requests, so there's no session to resume or stream to reopen.
 *   - enableJsonResponse: each POST gets one plain JSON reply instead of an SSE stream.
 *     The MCP spec allows this, and clients must accept it.
 * A GET (asking for a server-to-client stream) gets 405, which the spec also allows.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { matchesSecret, secretForm } from './auth.js';

const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', (chunk) => {
    data += chunk;
    if (data.length > 1e6) { reject(new Error('Request too large')); req.destroy(); }
  });
  req.on('end', () => resolve(data));
  req.on('error', reject);
});

const describe = (body) => [].concat(body)
  .map((m) => (m && m.method ? m.method + (m.params && m.params.name ? ` ${m.params.name}` : '') : '?'))
  .join(', ');

/**
 * A request handler for one MCP endpoint.
 *   name:      shown in the log, e.g. 'inbound'
 *   secret:    the MCP secret
 *   register:  (server) => registers this endpoint's tools on a new McpServer
 */
export function mcpEndpoint({ name, secret, register, log = () => {} }) {
  return async function handle(req, res) {
    const auth = req.headers.authorization;
    if (!matchesSecret(auth, secret)) {
      log(`MCP ${name}: ${req.method} refused, secret ${secretForm(auth)}${auth ? ' and wrong' : ''}`);
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method !== 'POST') {
      log(`MCP ${name}: ${req.method} → 405 (no streams here)`);
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }

    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'bad request' }));
      return;
    }
    const started = Date.now();
    res.on('finish', () => log(`MCP ${name}: ${describe(body)} → ${res.statusCode} in ${Date.now() - started} ms`));
    res.on('close', () => { if (!res.writableFinished) log(`MCP ${name}: ${describe(body)} → connection dropped before the reply was sent`); });

    const server = new McpServer({ name: `aftersales-${name}`, version: '0.1.0' });
    register(server);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      log(`MCP ${name}: failed, ${err.message}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  };
}

/** A tool's reply: the text the agent reads. */
export const said = (text) => ({ content: [{ type: 'text', text }] });

/**
 * A tool's reply when something went wrong. The agent is told what to say, so the
 * caller hears a polite ending instead of silence.
 */
export const failed = (text = "Something went wrong on our side. Tell the caller the service team will call them back, and end the call politely.") => ({
  isError: true,
  content: [{ type: 'text', text }],
});

/** The test endpoint's one tool, the same as the tunnel test's. */
export function registerTestTools(server) {
  server.registerTool(
    'get_demo_date',
    { title: 'Demo date', description: "Today's date in the demo. Call it when the caller asks what day it is." },
    async () => said('Today is Wednesday, November 4, 2026.'),
  );
}
