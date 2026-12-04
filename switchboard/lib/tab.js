/*
 * The live connection to the prototype tab. The prototype's data lives in the browser,
 * so every tool call is passed to the tab and its answer passed back.
 *
 * Messages are JSON:
 *   switchboard → tab   { type: 'hello', people }               once connected
 *                       { type: 'request', id, method, params } expects a reply
 *                       { type: 'event', event, data }          no reply
 *   tab → switchboard   { type: 'reply', id, result }           or { type: 'reply', id, error: { message } }
 *                       { type: 'event', event, data }          e.g. the advisor pressed Reset
 *                       { type: 'request', id, method, params } e.g. place-call, answered with a reply
 *                                                               (onRequest says who answers)
 *
 * One tab at a time: a newer tab replaces the older one. The tab must send the tab key
 * (?key= on the WebSocket URL) or the connection is refused.
 */
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { matchesSecret } from './auth.js';

export class TabError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'no-tab', 'timeout', 'tab-gone', or 'tab-error'
  }
}

const NO_TAB = 'The prototype tab isn\'t connected.';

export class TabLink extends EventEmitter {
  constructor({ key, people = null, timeoutMs = 5000, log = () => {} }) {
    super();
    this.key = key;
    this.people = people;
    this.timeoutMs = timeoutMs;
    this.log = log;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = {};
    this.wss = new WebSocketServer({ noServer: true });
    // A dead tab (laptop asleep, network gone) is noticed within a minute.
    this.pinger = setInterval(() => {
      if (!this.ws) return;
      if (this.ws.alive === false) { this.ws.terminate(); return; }
      this.ws.alive = false;
      this.ws.ping();
    }, 30000);
    this.pinger.unref();
  }

  get connected() {
    return !!this.ws && this.ws.readyState === this.ws.OPEN;
  }

  /** Called from the HTTP server's 'upgrade' event for /tab. */
  handleUpgrade(req, socket, head) {
    const key = new URL(req.url, 'http://localhost').searchParams.get('key');
    if (!matchesSecret(key, this.key)) {
      this.log('Tab refused: wrong or missing key');
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws));
  }

  attach(ws) {
    if (this.ws) {
      this.log('A newer tab connected; closing the older one');
      this.failAll('tab-gone', 'The tab was replaced by a newer one.');
      this.ws.close(4000, 'Replaced by a newer tab');
    }
    this.ws = ws;
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw) => this.receive(raw));
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failAll('tab-gone', 'The tab disconnected.');
      this.log('Tab disconnected');
      this.emit('disconnected');
    });
    this.send({ type: 'hello', people: this.people });
    this.log('Tab connected');
    this.emit('connected');
  }

  receive(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'reply') {
      const wait = this.pending.get(msg.id);
      if (!wait) return; // Too late: it already timed out.
      this.pending.delete(msg.id);
      clearTimeout(wait.timer);
      if (msg.error) wait.reject(new TabError('tab-error', msg.error.message || 'The tab reported an error.'));
      else wait.resolve(msg.result);
    } else if (msg.type === 'event') {
      this.emit('event', msg.event, msg.data);
    } else if (msg.type === 'request') {
      this.answer(msg);
    }
  }

  /** Who answers the tab's requests: fn(params) resolves with the result, or throws. */
  onRequest(method, fn) {
    this.handlers[method] = fn;
  }

  async answer({ id, method, params }) {
    const fn = this.handlers[method];
    try {
      if (!fn) throw new Error(`The switchboard doesn't handle "${method}".`);
      this.send({ type: 'reply', id, result: await fn(params || {}) });
    } catch (err) {
      this.send({ type: 'reply', id, error: { message: err.message } });
    }
  }

  send(msg) {
    if (!this.connected) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Asks the tab to do something and waits for its answer, up to the timeout. */
  request(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    if (!this.connected) return Promise.reject(new TabError('no-tab', NO_TAB));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TabError('timeout', `The tab didn't answer "${method}" within ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: 'request', id, method, params });
    });
  }

  /** Tells the tab something, with no reply expected. False if no tab is connected. */
  notify(event, data) {
    return this.send({ type: 'event', event, data });
  }

  failAll(code, message) {
    for (const [id, wait] of this.pending) {
      clearTimeout(wait.timer);
      wait.reject(new TabError(code, message));
      this.pending.delete(id);
    }
  }

  close() {
    clearInterval(this.pinger);
    this.failAll('tab-gone', 'The switchboard is shutting down.');
    if (this.ws) this.ws.terminate();
    this.wss.close();
  }
}
