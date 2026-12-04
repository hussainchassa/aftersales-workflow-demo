/*
 * Live mode: the prototype tab's side of the switchboard (switchboard/lib/tab.js).
 *
 * It only turns on when the page is opened from the link `npm start` prints, which
 * carries the tab key after # (http://localhost:8787/#key=…). Otherwise it does nothing,
 * and the prototype works exactly as it always has.
 *
 * Once connected:
 *   - The switchboard says hello with the real people from switchboard/people.json, and
 *     each takes over a story role: the caller plays Mr. Patel, the swap customer plays
 *     Ms. Hughes. Without people.json, the invented customers stay.
 *   - A "Live" marker shows in the top bar.
 *   - Calls arrive as messages and drive Call.startLive(), so the screens show a real
 *     call exactly as they show a scripted one.
 *   - A phone call rings through the switchboard's call-start webhook, which then watches
 *     it, so its lines and its end arrive as events.
 *   - A conversation started from the ElevenLabs dashboard rings nothing, so its first
 *     find_customer starts the call on screen (dashboardCall).
 *
 * Messages are JSON, as in switchboard/lib/tab.js:
 *   switchboard → tab  hello                    { people }
 *                      request call-ringing     { conversationId, direction, number?, role?, kind?, via?, endable? }
 *                                               → { accepted: true, caller: { name, title, call_them, car } | null }
 *                                                 or { accepted: false, reason }
 *                      request tool             { conversationId?, name, args }  → what the agent hears (js/live-tools.js)
 *                      event   call-answered    { conversationId }
 *                      event   call-line        { conversationId, speaker: 'agent' | 'customer', text }
 *                      event   call-ended       { conversationId, reason? }
 *   tab → switchboard  event   call-reset       { conversationId, wasOn }  the advisor pressed Reset
 *                      event   call-hung-up     { conversationId }         the advisor pressed End call
 */
window.Live = (function () {
  'use strict';

  const KEY_STORE = 'aftersales-tab-key';
  const S = { ws: null, state: 'off', people: null, cast: false, call: null, conversationId: null, retry: 0 };
  const watchers = [];

  /* ---------- the key and the connection ---------- */

  /**
   * The tab key from the link, then moved out of the address bar so it isn't on the
   * projector. It's kept for this browser tab only, so a reload stays live.
   */
  function readKey() {
    if (!/^https?:$/.test(location.protocol)) return null;
    const m = /[#&]key=([^&]+)/.exec(location.hash);
    if (m) {
      const key = decodeURIComponent(m[1]);
      try { sessionStorage.setItem(KEY_STORE, key); } catch (e) { /* private mode: live until reload */ }
      history.replaceState(null, '', location.pathname + location.search);
      return key;
    }
    try { return sessionStorage.getItem(KEY_STORE); } catch (e) { return null; }
  }

  const MARKS = {
    connecting: ['Connecting', 'Connecting to the switchboard'],
    on: ['Live', 'Connected to the switchboard: real calls show here'],
    lost: ['Offline', "Can't reach the switchboard, or the link's key is wrong. Trying again."],
    replaced: ['Live in another tab', 'A newer tab connected to the switchboard. Reload this one to take it back.'],
  };

  /** The marker in the top bar, before the location. */
  function mark(state) {
    S.state = state;
    let el = document.getElementById('live-link');
    if (!el) {
      el = document.createElement('span');
      el.id = 'live-link';
      el.setAttribute('role', 'status');
      const loc = document.querySelector('.topbar .loc');
      loc.parentNode.insertBefore(el, loc);
    }
    el.className = `live-link ${state}`;
    el.textContent = MARKS[state][0];
    el.title = MARKS[state][1];
  }

  function connect(key) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/tab?key=${encodeURIComponent(key)}`);
    S.ws = ws;
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      receive(msg);
    };
    ws.onclose = (e) => {
      if (S.ws !== ws) return;
      S.ws = null;
      // 4000: a newer tab took over. Two tabs taking turns would drop calls, so stop.
      if (e.code === 4000) { mark('replaced'); return; }
      mark('lost');
      setTimeout(() => connect(key), Math.min(10000, 1000 * 2 ** S.retry++));
    };
    ws.onopen = () => { S.retry = 0; };
  }

  function send(msg) {
    watchers.forEach((fn) => fn(msg));
    if (S.ws && S.ws.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify(msg));
  }

  /* ---------- story roles ---------- */

  /** The real people take over their story roles, once per page load. */
  function hello(people) {
    S.people = people;
    mark('on');
    if (S.cast) return;
    S.cast = true;
    if (!people) return;
    ['caller', 'swap'].forEach((role) => {
      const p = people[role];
      if (!p) return;
      const before = window.Vehicles.castRole(role, p);
      if (before) window.Workshop.recastCustomer(before, { name: p.name, title: p.title, phone: p.phone, reg: p.car.plate, make: p.car.make, model: p.car.model });
    });
    if (window.App.view() === 'planner') window.App.showPlanner();
  }

  /* ---------- calls ---------- */

  const mine = (d) => !!S.call && d.conversationId === S.conversationId;

  /** The advisor pressed Reset: the switchboard ends the call if it's still on. */
  function reset(conversationId, wasOn) {
    if (S.conversationId === conversationId) { S.call = null; S.conversationId = null; }
    send({ type: 'event', event: 'call-reset', data: { conversationId, wasOn } });
  }

  /**
   * A call is starting. Who it's with comes from the role (an outgoing call) or the
   * number (an incoming one). The reply tells the agent who it's talking to.
   *   via:     'phone' or 'dashboard', for the call view's footer
   *   endable: the call view offers End call, which hangs up (see Call.startLive)
   */
  function ring({ conversationId, direction = 'inbound', number, role, kind, via, endable }) {
    if (window.Call.live()) return { accepted: false, reason: 'busy' };
    // A call can arrive on the Applications screen or in BI, where the copilot can't show.
    if (window.App.app() !== 'service') window.App.openApp('service');
    const known = role ? window.Vehicles.byRole(role) : window.Vehicles.lookupCaller(number);
    const caller = known || { name: 'New caller', title: 'Caller', phone: number || '', shownPhone: number ? window.Vehicles.masked(number) : 'Unknown number', unknown: true };
    const handle = window.Call.startLive({
      caller, direction, kind: kind || (direction === 'inbound' ? 'inbound' : role), via, endable,
      onReset: (wasOn) => reset(conversationId, wasOn),
      onHangUp: () => send({ type: 'event', event: 'call-hung-up', data: { conversationId } }),
    });
    if (!handle) return { accepted: false, reason: 'busy' };
    S.call = handle;
    S.conversationId = conversationId;
    const car = known && known.car;
    return {
      accepted: true,
      caller: known ? { name: known.name, title: known.title, call_them: known.spoken || known.title, car: car ? { plate: car.reg, make: car.make, model: car.model, year: car.modelYear } : null } : null,
    };
  }

  /**
   * A conversation from the ElevenLabs dashboard, or the MCP Inspector. Neither goes through
   * the call-start webhook, so nothing rang and nobody knows who's calling. find_customer,
   * always the agent's first tool, starts the call as the story's caller. A dashboard call
   * still on screen ends first, so each conversation starts afresh. The dashboard doesn't say
   * when its call ends, so the call view offers End call.
   */
  let dashboardCalls = 0;
  const fromDashboard = () => /^dashboard-/.test(S.conversationId || '');
  function dashboardCall() {
    if (S.call && S.call.on() && fromDashboard()) S.call.end();
    const r = ring({ conversationId: `dashboard-${++dashboardCalls}`, direction: 'inbound', role: 'caller', via: 'dashboard', endable: true });
    if (!r.accepted) throw new Error("The advisor's screen is busy with another call. Tell the caller the service team will call them back, and end the call politely.");
    S.call.answer();
  }

  const REQUESTS = {
    'call-ringing': (params) => ring(params),

    /**
     * One of the agent's tools, relayed from an MCP endpoint. The result is what the agent
     * hears. With no conversationId, the call came from the dashboard (dashboardCall), and
     * the tools use the call on screen.
     */
    async tool({ conversationId, name, args }) {
      if (!conversationId && name === 'find_customer') dashboardCall();
      if (!S.call || !S.call.on() || (conversationId && conversationId !== S.conversationId)) {
        const incoming = window.LiveTools.names('inbound').includes(name);
        throw new Error(!conversationId && incoming ? "Call find_customer first to see who's calling." : "That call isn't on screen any more. End the call politely.");
      }
      try {
        return await window.LiveTools.run(S.call, name, args || {});
      } catch (err) {
        if (err instanceof window.LiveTools.ToolError) throw err;
        // A bug, not a refusal: the agent hears what to say, and the console has the detail.
        console.error(err);
        throw new Error('Something went wrong on our side. Tell the caller the service team will call them back, and end the call politely.');
      }
    },
  };

  const EVENTS = {
    'call-answered': (d) => { if (mine(d)) S.call.answer(); },
    'call-line': (d) => { if (mine(d)) S.call.line(d.speaker === 'agent' ? 'agent' : 'customer', String(d.text || '').trim()); },
    'call-ended': (d) => { if (mine(d)) { S.call.end(); S.call = null; } },
  };

  /** One message from the switchboard. Resolves with the reply it sent, if any. */
  async function receive(msg) {
    if (msg.type === 'hello') { hello(msg.people); return null; }
    if (msg.type === 'event') {
      const fn = EVENTS[msg.event];
      if (fn) fn(msg.data || {});
      return null;
    }
    if (msg.type !== 'request') return null;
    let reply;
    try {
      const fn = REQUESTS[msg.method];
      if (!fn) throw new Error(`The tab doesn't handle "${msg.method}".`);
      reply = { type: 'reply', id: msg.id, result: await fn(msg.params || {}) };
    } catch (err) {
      reply = { type: 'reply', id: msg.id, error: { message: err.message } };
    }
    send(reply);
    return reply;
  }

  function begin() {
    const key = readKey();
    if (!key || S.ws) return;
    mark('connecting');
    connect(key);
  }
  begin();
  // Pasting the link into a tab that already shows the prototype only changes the part
  // after #, which doesn't reload the page.
  window.addEventListener('hashchange', () => { if (/[#&]key=/.test(location.hash)) begin(); });

  return {
    receive, send,
    state: () => S.state,
    current: () => S.call,
    /** From the console: runs a tool on the call on screen, as the agent would. */
    tool: (name, args) => window.LiveTools.run(S.call, name, args || {}),
    /** Tests: see every message the tab sends. */
    watch: (fn) => watchers.push(fn),
  };
})();
