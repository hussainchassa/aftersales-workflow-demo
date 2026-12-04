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
 *   - When the advisor approves a swap and the person in the way is a real one, the agent
 *     really phones them (callSwap): the call shows as "Calling …" at once, and the
 *     switchboard places it. Nobody answering ends it as "No answer", with nothing changed.
 *   - The repair order's "Get approval and order" opens the volunteer form (js/volunteer.js),
 *     and the agent phones the volunteer about the brakes (callVolunteer).
 *
 * Messages are JSON, as in switchboard/lib/tab.js:
 *   switchboard → tab  hello                    { people }
 *                      request call-ringing     { conversationId, direction, number?, role?, kind?, via?, endable? }
 *                                               → { accepted: true, caller: { name, title, call_them, car } | null }
 *                                                 or { accepted: false, reason }
 *                      request tool             { conversationId?, name, args }  → what the agent hears (js/live-tools.js)
 *                      event   call-answered    { conversationId }
 *                      event   call-line        { conversationId, speaker: 'agent' | 'customer', text }
 *                      event   call-ended       { conversationId, reason?, result? }
 *                                               reason 'no-answer': nobody took the call, and
 *                                               result says why: no_answer, busy, voicemail or failed
 *   tab → switchboard  event   call-reset       { conversationId, wasOn }  the advisor pressed Reset
 *                      event   call-hung-up     { conversationId }         the advisor pressed End call
 *                      request place-call       { kind, role?, to?, variables }  → { conversationId } (can be null)
 *                                               swap: role from people.json; approval: to, the volunteer's number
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

  /* ---------- asking the switchboard ---------- */

  let asks = 0;
  const asked = new Map();

  /** Asks the switchboard for something. Resolves with its result, or rejects with its error. */
  function request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (S.state !== 'on') { reject(new Error("The switchboard isn't connected.")); return; }
      const id = `tab-${++asks}`;
      const timer = setTimeout(() => { asked.delete(id); reject(new Error("The switchboard didn't answer in time.")); }, timeoutMs);
      asked.set(id, { resolve, reject, timer });
      send({ type: 'request', id, method, params });
    });
  }

  function answered({ id, result, error }) {
    const a = asked.get(id);
    if (!a) return;
    asked.delete(id);
    clearTimeout(a.timer);
    if (error) a.reject(new Error(error.message || 'The switchboard refused.'));
    else a.resolve(result);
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
   *   context: what the call is about, e.g. { swap } (see Call.startLive)
   *   onReset: also called if the advisor presses Reset
   * An outgoing call learns its conversationId after it rings: S.call.conversationId is
   * read when it's needed, not before.
   */
  function ring({ conversationId, direction = 'inbound', number, role, person, kind, via, endable, context, onReset }) {
    if (window.Call.live()) return { accepted: false, reason: 'busy' };
    // A call can arrive on the Applications screen or in BI, where the copilot can't show.
    if (window.App.app() !== 'service') window.App.openApp('service');
    // person: who an outgoing call is to, when it's nobody on file (the volunteer).
    const known = person || (role ? window.Vehicles.byRole(role) : window.Vehicles.lookupCaller(number));
    const caller = known || { name: 'New caller', title: 'Caller', phone: number || '', shownPhone: number ? window.Vehicles.masked(number) : 'Unknown number', unknown: true };
    const handle = window.Call.startLive({
      caller, direction, kind: kind || (direction === 'inbound' ? 'inbound' : role), via, endable, context,
      onReset: (wasOn) => {
        reset(handle.conversationId, wasOn);
        if (onReset) onReset(wasOn);
      },
      onHangUp: () => { if (handle.conversationId) send({ type: 'event', event: 'call-hung-up', data: { conversationId: handle.conversationId } }); },
    });
    if (!handle) return { accepted: false, reason: 'busy' };
    handle.conversationId = conversationId;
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

  /* ---------- the swap call: the agent phones the person in the way ---------- */

  const digits = (n) => String(n || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

  /** Whether approving this swap phones a real person: live, and they play the swap role. */
  function callsOut(swap) {
    const p = S.people && S.people.swap;
    return S.state === 'on' && !!p && digits(p.phone) === digits(swap.blocker.phone);
  }

  // Why nobody took the call, from the switchboard's result.
  const NOBODY = { busy: 'was busy', voicemail: 'went to voicemail', failed: "couldn't be reached" };

  /**
   * After the advisor approves a swap: shows "Calling …" at once, then asks the switchboard
   * to place the call. Its lines and its end arrive as for an incoming call. If it can't be
   * placed, or nobody answers, nothing changes and the swap can be approved again.
   */
  async function callSwap(swap) {
    const again = (why) => window.Copilot.swapUnanswered(swap, why);
    const r = ring({ conversationId: null, direction: 'outbound', role: 'swap', kind: 'swap', via: 'phone', endable: true, context: { swap }, onReset: () => again('The call was reset.') });
    if (!r.accepted) { again('Another call is on screen.'); return null; }
    const handle = S.call;
    const who = r.caller;
    const car = who.car ? `${who.car.make} ${who.car.model}` : 'car';
    let reply;
    try {
      reply = await request('place-call', { kind: 'swap', role: 'swap', variables: { customer_title: who.call_them, car } });
    } catch (err) {
      if (handle.on()) handle.unanswered("Couldn't call", `The call couldn't be placed. ${err.message}`);
      return null;
    }
    const id = (reply && reply.conversationId) || null;
    // Reset or End call while the switchboard was dialling: hang the new call straight up.
    if (!handle.on()) {
      if (id) send({ type: 'event', event: 'call-hung-up', data: { conversationId: id } });
      return null;
    }
    handle.conversationId = id;
    S.conversationId = id;
    return handle;
  }

  /* ---------- the brake approval call, to a volunteer ---------- */

  /**
   * After the volunteer form (js/volunteer.js): the volunteer takes over the repair order
   * for the call, and the agent phones them. Their number is only passed to the switchboard
   * to dial, and isn't kept: the screen shows its last four digits. Their name goes onto the
   * repair order and its planner card after the call's starting point is saved, so Reset
   * puts the original customer back. If nobody answers, the original customer is put back
   * straight away: otherwise a second try would save the volunteer as its starting point,
   * and Reset would keep their name.
   */
  async function callVolunteer({ roId, name, number }) {
    const ro = window.RepairOrders.get(Number(roId));
    const finding = ro && ro.findings.find((f) => f.status === 'recommended');
    if (!finding || !number) return null;
    const shown = window.Vehicles.masked(number);
    const car = window.Vehicles.lookup(ro.reg);
    const person = { name, title: name, phone: shown, shownPhone: shown, car };
    const r = ring({
      conversationId: null, direction: 'outbound', person, kind: 'approval', via: 'phone', endable: true,
      context: { ro, finding, price: window.RepairOrders.findingPrice(finding) },
    });
    if (!r.accepted) { window.App.toast('Another call is on screen.'); return null; }
    const handle = S.call;
    const was = { name: ro.customer, title: (window.Vehicles.lookupCaller(ro.phone) || {}).title || ro.customer, phone: ro.phone };
    const volunteer = { name, title: name, phone: shown };
    const recast = (from, to) => {
      window.Workshop.recastCustomer(from, Object.assign({ reg: ro.reg, make: car.make, model: car.model.split(' ')[0] }, to));
      Object.assign(ro, { customer: to.name, phone: to.phone });
      const open = window.App.shownRo();
      if (open && open.id === ro.id) window.App.showRo(ro.id, open.tab);
    };
    recast(was, volunteer);
    // No answer, or the call couldn't be placed. A late voicemail after they'd approved keeps it.
    const unanswered = handle.unanswered;
    handle.unanswered = (title, why) => {
      if (!handle.on()) return;
      unanswered(title, why);
      if (finding.status === 'recommended') recast(volunteer, was);
    };
    let reply;
    try {
      reply = await request('place-call', { kind: 'approval', to: number, variables: { customer_title: name, car: `${car.make} ${car.model.split(' ')[0]}` } });
    } catch (err) {
      if (handle.on()) handle.unanswered("Couldn't call", `The call couldn't be placed. ${err.message}`);
      return null;
    }
    const id = (reply && reply.conversationId) || null;
    if (!handle.on()) {
      if (id) send({ type: 'event', event: 'call-hung-up', data: { conversationId: id } });
      return null;
    }
    handle.conversationId = id;
    S.conversationId = id;
    return handle;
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
    'call-ended': (d) => {
      if (!mine(d)) return;
      if (d.reason === 'no-answer') S.call.unanswered('No answer', `${S.call.caller.title} ${NOBODY[d.result] || "didn't answer"}.`);
      else S.call.end();
      S.call = null;
    },
  };

  /** One message from the switchboard. Resolves with the reply it sent, if any. */
  async function receive(msg) {
    if (msg.type === 'hello') { hello(msg.people); return null; }
    if (msg.type === 'reply') { answered(msg); return null; }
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
    receive, send, callsOut, callSwap, callVolunteer,
    state: () => S.state,
    current: () => S.call,
    /** From the console: runs a tool on the call on screen, as the agent would. */
    tool: (name, args) => window.LiveTools.run(S.call, name, args || {}),
    /** Tests: see every message the tab sends. */
    watch: (fn) => watchers.push(fn),
  };
})();
