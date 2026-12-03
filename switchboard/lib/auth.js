/*
 * Checking a shared secret. ElevenLabs sends the MCP secret as "Authorization: Bearer …"
 * (through the workspace's Bearer auth connection); a bare token is accepted too.
 */
import { timingSafeEqual } from 'node:crypto';

/** True when `given` is `secret`, with or without "Bearer ". Compared in constant time. */
export function matchesSecret(given, secret) {
  const text = String(given || '');
  const token = text.startsWith('Bearer ') ? text.slice(7) : text;
  const a = Buffer.from(token);
  const b = Buffer.from(String(secret || ''));
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** How the secret arrived, for the log, without ever logging it. */
export function secretForm(given) {
  if (!given) return 'missing';
  return String(given).startsWith('Bearer ') ? 'Bearer token' : 'bare token';
}
