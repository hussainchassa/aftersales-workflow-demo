/*
 * The tunnel test: the smallest MCP server that can answer an ElevenLabs agent.
 *
 * It exists to prove one thing before the real switchboard is built on it: that
 * ElevenLabs accepts plain JSON replies through a Cloudflare quick tunnel. Quick
 * tunnels buffer SSE (server-sent events), so this server never streams. The MCP
 * spec lets a streamable HTTP server answer each request with one JSON body instead,
 * and requires clients to accept that.
 *
 * Run it with `npm run tunnel-test`, then, in a second terminal:
 *   cloudflared tunnel --url http://localhost:8787
 * and give the agent https://<the printed address>/mcp/test as its MCP server.
 *
 * Every request is logged, so you can watch what an MCP client actually sends.
 */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url)));
const PORT = Number(process.env.PORT || 8787);
const SECRET = process.env.MCP_SECRET || '';
if (SECRET.length < 32) {
  console.error('MCP_SECRET in switchboard/.env is missing or too short (it needs 32+ characters).');
  process.exit(1);
}

/** The server and its one tool. A new one per request: stateless, so nothing carries over. */
function buildServer() {
  const server = new McpServer({ name: 'aftersales-tunnel-test', version: '0.1.0' });
  server.registerTool(
    'get_demo_date',
    {
      title: 'Demo date',
      description: "Today's date in the demo. Call it when the caller asks what day it is.",
    },
    async () => ({ content: [{ type: 'text', text: 'Today is Wednesday, November 4, 2026.' }] }),
  );
  return server;
}

/**
 * ElevenLabs sends its "Secret Token" as the Authorization header. The docs don't say
 * whether it adds "Bearer ", so both forms are accepted, and the log says which arrived.
 */
function checkSecret(header) {
  const given = String(header || '');
  const token = given.startsWith('Bearer ') ? given.slice(7) : given;
  const a = Buffer.from(token);
  const b = Buffer.from(SECRET);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  return { ok, form: !given ? 'none' : given.startsWith('Bearer ') ? 'Bearer token' : 'bare token' };
}

const readBody = (req) => new Promise((resolve, reject) => {
  let data = '';
  req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
  req.on('end', () => resolve(data));
  req.on('error', reject);
});

/** Keeps a copy of what the reply sends, for the log. */
function captureReply(res) {
  const chunks = [];
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  res.write = (chunk, ...rest) => { if (chunk) chunks.push(Buffer.from(chunk)); return write(chunk, ...rest); };
  res.end = (chunk, ...rest) => { if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk)); return end(chunk, ...rest); };
  return () => Buffer.concat(chunks).toString('utf8');
}

const stamp = () => new Date().toISOString().slice(11, 19);

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/mcp/test') { res.writeHead(404).end(); return; }

  const auth = checkSecret(req.headers.authorization);
  if (!auth.ok) {
    console.log(`${stamp()} ${req.method} refused: Authorization was ${auth.form === 'none' ? 'missing' : `a ${auth.form} that didn't match`}`);
    res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }

  // A stateless JSON server has no stream to offer on GET, and no session to DELETE.
  if (req.method !== 'POST') {
    console.log(`${stamp()} ${req.method} → 405 (no SSE stream; this server only answers POSTs)`);
    res.writeHead(405, { Allow: 'POST' }).end();
    return;
  }

  const raw = await readBody(req);
  let body;
  try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
  const methods = [].concat(body).map((m) => m.method + (m.params && m.params.name ? ` ${m.params.name}` : '')).join(', ');
  console.log(`${stamp()} POST ${methods}  (secret as ${auth.form}; accepts ${req.headers.accept || '-'})`);

  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const reply = captureReply(res);
  res.on('close', () => {
    const sent = reply();
    console.log(`${stamp()}   → ${res.statusCode} ${res.getHeader('content-type') || ''}${sent ? `  ${sent.length > 300 ? `${sent.slice(0, 300)}…` : sent}` : ''}`);
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end();
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Tunnel test listening on http://localhost:${PORT}/mcp/test`);
});
