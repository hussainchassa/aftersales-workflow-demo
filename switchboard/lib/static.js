/*
 * Serving the prototype's own files, so the page and its live connection share one
 * address. Through the tunnel this is public, so only an allowlist is served: the page,
 * its CSS and JS, and the test page. Never .env, people.json, .git or anything else.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { HOME } from './config.js';

const ROOT = path.dirname(HOME); // the repo

const ALLOWED = [
  /^\/index\.html$/,
  /^\/css\/[\w-]+\.css$/,
  /^\/js\/[\w-]+\.js$/,
  /^\/tests\/[\w-]+\.html$/,
];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/** True if this URL path may be served. */
export function isServable(urlPath) {
  return ALLOWED.some((re) => re.test(urlPath));
}

export async function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  if (!isServable(urlPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  try {
    const body = await readFile(path.join(ROOT, urlPath));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(urlPath)], 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
}
