/*
 * AI Assistance chat panel. The layout, message types and read-only stance follow
 * the Pinewood Accelerator prototype. Each answer shows its working, builds the
 * dashboard in the main area, then summarises it in the chat.
 */
window.Copilot = (function () {
  'use strict';

  const AS = window.AS;
  const Intent = window.Intent;
  const Dashboard = window.Dashboard;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (name, cls) => `<svg class="i ${cls || ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const wait = (ms) => new Promise((r) => setTimeout(r, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms));

  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // mode: which app's AI Assistance this is, 'service' or 'bi'. Each keeps its own conversation.
  // agent: set while the AI agent on a call is driving the copilot, so nobody else can.
  const S = { mode: 'service', open: false, messages: [], busy: false, state: null, resultSeq: 0, plan: null, returnTo: null, agent: null, convs: {} };

  // [label, icon, action]: without an action, the label is sent as a question.
  const STARTERS = {
    service: [
      ['Simulate incoming call', 'phone', 'call-start'],
      ['Book an appointment', 'calendar'],
      ['Fix my bays and technicians', 'tools'],
      ["What's coming up in the planner?", 'clock'],
      ['Any recommended work waiting for approval?', 'invoice'],
    ],
    bi: [
      ['How is my aftersales performing?', 'chart'],
      ['Why is efficiency down at Winter Park?', 'report'],
      ['Which technicians are under-utilized?', 'user'],
      ['Where am I losing money?', 'invoice'],
      ['Compare my stores', 'table'],
    ],
  };

  /** Switches to the other app's conversation, keeping this one for when it comes back. */
  function setMode(mode) {
    if (mode === S.mode) return;
    S.convs[S.mode] = { messages: S.messages, state: S.state, resultSeq: S.resultSeq, plan: S.plan };
    Object.assign(S, S.convs[mode] || { messages: [], state: null, resultSeq: 0, plan: null });
    S.mode = mode;
    stick = true;
    recall = 0;
    if (root().firstChild) paint('instant');
  }

  /* ---------- which app a question belongs to ---------- */

  const SERVICE_KINDS = ['optimise', 'approve', 'undo', 'book', 'nav', 'pending'];
  const isCapacity = (r) => r.kind === 'dashboard' && r.state.topics.length === 1 && r.state.topics[0] === 'capacity';
  function belongsTo(r) {
    if (SERVICE_KINDS.includes(r.kind) || isCapacity(r)) return 'service';
    if (r.kind === 'dashboard') return 'bi';
    return null;
  }
  /** Only suggest follow-ups this app can answer. */
  const chipsFor = (chips) => (chips || []).filter((c) => { const app = belongsTo(Intent.interpret(c, null)); return !app || app === S.mode; });

  function crossReply(app) {
    return app === 'bi'
      ? "That's a reporting question. Open **BI** from Applications to ask it."
      : "That's done in the Service app. Open **Service** from Applications to do it there.";
  }

  /** Service answers "What's coming up?" in the chat, from the schedule, with no dashboard. */
  function capacityReply() {
    const c = window.Workshop.capacity();
    const avail = c.days.reduce((a, d) => a + d.avail, 0);
    const away = c.absentToday.length ? ` Away today: ${c.absentToday.join(', ')}.` : ' Nobody is away today.';
    return `**${c.unallocated} jobs are unallocated** (${c.unallocatedHrs.toFixed(1)} hours), and ${c.unallocatedToday} of them are due today.${away} Over the next 14 days the schedule has ${Math.round(avail).toLocaleString('en-US')} technician hours available.`;
  }

  /**
   * The seam for a real model. Replace the body with a call that returns the same
   * object as Intent.interpret; the rest of the flow doesn't need to change.
   */
  async function plan(question, prevState) {
    return Intent.interpret(question, prevState);
  }

  const root = () => document.getElementById('chat');
  const body = () => document.getElementById('chat-b');

  function emptyHtml() {
    const hour = new Date().getHours();
    const hello = `Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}.`;
    let today;
    let safe;
    if (S.mode === 'bi') {
      today = 'Ask about your aftersales performance and I\'ll build a report from the job card data.';
      safe = 'I read job card data and build reports. Reports don\'t change anything.';
    } else {
      const c = window.Workshop.capacity();
      const jobs = c.unallocatedToday === 1 ? '1 unallocated job' : `${c.unallocatedToday} unallocated jobs`;
      const away = c.absentToday.length === 1 ? '1 technician' : `${c.absentToday.length} technicians`;
      today = `You have ${jobs} due today and ${away} away. What do you need?`;
      safe = 'I can book appointments and plan improvements to the schedule. The schedule only changes when you approve, and you can undo it. I can\'t post anything.';
    }
    return `<div class="c-empty"><h2><span>${hello}</span></h2>
      <p class="c-today">${today}</p>
      <div class="c-starts">${STARTERS[S.mode].map(([q, icon, action], i) => `<button class="c-start" style="--i:${i}" data-a="${action || 'ask'}" data-v="${esc(q)}"><span class="c-start-i">${ic(icon, 'sm')}</span><span>${esc(q)}</span>${ic('arrow', 'sm')}</button>`).join('')}</div>
      <p class="c-safe">${ic('lock', 'sm')}<span>${safe}</span></p></div>`;
  }

  /** Suggestions only make sense as a next step, so only the latest message keeps them. */
  function chipsHtml(m) {
    if (!m.chips || !m.chips.length || S.messages[S.messages.length - 1] !== m) return '';
    return `<div class="c-chips">${m.chips.map((q, i) => `<button class="qchip" style="--i:${i}" data-a="ask" data-v="${esc(q)}">${esc(q)}</button>`).join('')}</div>`;
  }

  function msgHtml(m) {
    if (m.role === 'u') return `<div class="msg-u">${esc(m.text)}</div>`;
    if (m.role === 'typing') return '<div class="thinking"><span class="orb"></span><span class="shim">Thinking</span></div>';
    if (m.kind === 'steps') {
      const count = m.steps.length;
      return `<div class="steps ${m.finished ? 'fin' : ''} ${m.open ? 'open' : ''}">
        <button class="steps-h" data-a="chat-steps" data-m="${m.key}" aria-expanded="${!!m.open}">${ic('check', 'sm')}<span>Worked through ${count} step${count === 1 ? '' : 's'}</span>${ic('down', 'chev')}</button>
        <div class="steps-w"><div class="steps-l">${m.steps.map((st, i) => {
          const state = i < m.at ? 'done' : i === m.at && !m.finished ? 'run' : m.finished ? 'done' : 'todo';
          return `<div class="step ${state}">${state === 'done' ? ic('check', 'sm') : state === 'run' ? '<span class="spin"></span>' : '<span></span>'}<span>${esc(st)}</span></div>`;
        }).join('')}</div></div></div>`;
    }
    if (m.kind === 'plan') {
      const live = S.plan === m.plan && !m.plan.applied;
      return `<div class="ccard"><div class="c-result">${esc(m.plan.summary)}</div>
        <div class="kv3">${m.plan.stats.map((x) => `<div><span class="xs muted">${esc(x.label)}</span><b>${esc(x.value)}</b></div>`).join('')}</div>
        ${live && m.plan.changes.length ? `<div class="c-acts"><button class="btn s p" data-a="plan-apply">Apply ${m.plan.changes.length} change${m.plan.changes.length === 1 ? '' : 's'}</button><button class="btn s" data-a="plan-preview">Preview on planner</button></div>` : ''}
        <div class="safe">${ic('lock', 'sm')}${m.plan.applied ? 'You approved this plan.' : m.plan.changes.length ? 'Nothing has changed yet. You approve it first.' : 'Nothing has changed.'}</div></div>`;
    }
    if (m.kind === 'agent-note') {
      return `<div class="agent-note ${m.done ? 'done' : ''}">${m.done ? ic('check', 'sm') : '<span class="agent-dot"></span>'}<span>${esc(m.text)}</span></div>`;
    }
    if (m.kind === 'call-summary') {
      return `<div class="ccard call-sum"><div class="bk-h">Call summary</div>
        <div class="c-result">${esc(m.title)}</div>
        <ul class="c-log">${m.lines.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        <div class="c-acts"><button class="btn s" data-a="call-open">${ic('phone', 'sm')} View transcript</button></div>
        <div class="safe">${ic('info', 'sm')}${m.live ? 'A real call, handled by the AI agent. The schedule is sample data.' : 'Simulated call. Nothing leaves this demo.'}</div></div>`;
    }
    if (m.kind === 'swap') return swapHtml(m);
    if (m.kind === 'pending') return pendingHtml(m);
    if (m.kind === 'acquisition') return acquisitionHtml(m);
    if (m.kind === 'booking-form') return bookingFormHtml(m);
    if (m.kind === 'booking-extras') return extrasHtml(m);
    if (m.kind === 'booking-suggestion') return suggestionHtml(m);
    if (m.kind === 'applied') {
      return `<div class="ccard ${m.undone ? '' : 'is-done'}"><div class="c-result">${m.undone ? '' : `<span class="done-tick">${ic('check', 'sm')}</span>`}${m.undone ? 'Reversed.' : 'Done.'} ${m.count === 1 ? '1 change is' : `${m.count} changes are`} ${m.undone ? 'out of' : 'in'} the schedule.</div>${m.undone ? '' : `<div class="sm">${esc(m.detail)}</div>`}
        <ul class="c-log">${m.log.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        ${m.undone ? '' : '<div class="c-acts"><button class="btn s" data-a="plan-undo">Undo all</button></div>'}
        <div class="safe">${ic('info', 'sm')}${m.byAgent ? `Booked by the AI agent after ${esc(m.byAgent)} said yes on the call.` : 'Approved by you at 9:42 AM.'} Sample schedule, so nothing leaves this demo.</div></div>`;
    }
    if (m.kind === 'result') {
      const showing = m.seq === S.resultSeq && window.App.view() === 'dashboard';
      return `<div class="ans">
        <div class="c-result" data-stream>${esc(m.title)}</div>
        ${m.detail ? `<div class="sm">${esc(m.detail)}</div>` : ''}
        ${m.stats.length ? `<div class="kv3">${m.stats.map((x) => `<div><span class="xs muted">${esc(x.label)}</span><b>${esc(x.value)}</b></div>`).join('')}</div>` : ''}
        ${m.notes.map((n) => `<div class="sm c-note">${ic('info', 'sm')}<span>${esc(n)}</span></div>`).join('')}
        ${showing ? '' : `<button class="btn s p" data-a="reopen" data-v="${m.seq}">View this dashboard</button>`}
      </div>${chipsHtml(m)}`;
    }
    return `<div class="msg-a col"><span data-stream>${rich(m.text)}</span>${m.planner ? `<button class="lnk" data-a="go-planner"><span>Open the Technician planner</span>${ic('right', 'sm')}</button>` : ''}${chipsHtml(m)}</div>`;
  }

  /* ---------- painting: only what changed, in place, so transitions and focus survive ---------- */

  const EMPTY = { role: 'empty' };
  const rows = new Map();
  let keySeq = 0;
  let stick = true;
  let settleTimer = null;

  const parse = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content; };

  function popIn(node) {
    if (node.nodeType === 1 && !(node instanceof SVGElement)) {
      node.classList.add('pop');
      setTimeout(() => node.classList.remove('pop'), 320);
    }
    return node;
  }

  function morphChildren(from, to) {
    const next = [...to.childNodes];
    next.forEach((n, i) => {
      const cur = from.childNodes[i];
      if (!cur) from.appendChild(popIn(n));
      else if (cur.nodeType !== n.nodeType || cur.nodeName !== n.nodeName) cur.replaceWith(popIn(n));
      else if (n.nodeType === 1) morphElement(cur, n);
      else if (cur.nodeValue !== n.nodeValue) cur.nodeValue = n.nodeValue;
    });
    while (from.childNodes.length > next.length) from.lastChild.remove();
  }

  function morphElement(a, b) {
    [...a.attributes].forEach((x) => { if (!b.hasAttribute(x.name)) a.removeAttribute(x.name); });
    [...b.attributes].forEach((x) => { if (a.getAttribute(x.name) !== x.value) a.setAttribute(x.name, x.value); });
    morphChildren(a, b);
    if (a.tagName === 'INPUT' && a !== document.activeElement) a.value = b.getAttribute('value') || '';
    if (a.tagName === 'SELECT') a.value = b.value;
  }

  /** Answers fade in word by word, then go back to plain text so a re-show can't replay them. */
  function streamIn(el) {
    if (reduced()) return;
    el.querySelectorAll('[data-stream]').forEach((node) => {
      const plain = node.innerHTML;
      let i = 0;
      const walk = (parent) => [...parent.childNodes].forEach((c) => {
        if (c.nodeType !== 3) { walk(c); return; }
        const f = document.createDocumentFragment();
        c.nodeValue.split(/(\s+)/).forEach((w) => {
          if (!w) return;
          if (!w.trim()) { f.append(w); return; }
          const span = document.createElement('span');
          span.className = 'w-in';
          span.style.animationDelay = `${Math.min(i++ * 22, 700)}ms`;
          span.textContent = w;
          f.append(span);
        });
        c.replaceWith(f);
      });
      walk(node);
      setTimeout(() => { if (node.isConnected) node.innerHTML = plain; }, 1300);
    });
  }

  function newRow(html) {
    const el = document.createElement('div');
    el.className = 'msg enter';
    el.innerHTML = html;
    streamIn(el);
    setTimeout(() => el.classList.remove('enter'), 1300);
    return el;
  }

  function syncScroll() {
    const b = body();
    const dist = b.scrollHeight - b.scrollTop - b.clientHeight;
    if (dist < 48) stick = true;
    root().querySelector('.chat-h').classList.toggle('scrolled', b.scrollTop > 4);
    root().querySelector('.chat-jump').classList.toggle('on', dist > 140);
  }

  /** Follow the conversation, but start a card taller than the panel at its top so it reads from the start. */
  function settle(behavior) {
    const b = body();
    const last = b && b.lastElementChild;
    if (!last || !stick) return;
    const tall = last.offsetHeight > b.clientHeight - 32;
    b.scrollTo({ top: tall ? last.offsetTop - 14 : b.scrollHeight, behavior: reduced() ? 'auto' : behavior });
  }

  /** scroll: true follows the conversation, 'instant' jumps there without animating. */
  function paint(scroll) {
    const b = body();
    if (!b) return;
    const items = S.messages.length ? S.messages : [EMPTY];
    const live = new Set();
    let prev = null;
    let added = false;
    items.forEach((m) => {
      if (!m.key) m.key = ++keySeq;
      live.add(m.key);
      const html = m === EMPTY ? emptyHtml() : msgHtml(m);
      let el = rows.get(m.key);
      if (!el) {
        el = newRow(html);
        rows.set(m.key, el);
        added = true;
      } else if (el.rendered !== html) {
        morphChildren(el, parse(html));
      }
      el.rendered = html;
      const slot = prev ? prev.nextSibling : b.firstChild;
      if (slot !== el) b.insertBefore(el, slot);
      prev = el;
    });
    rows.forEach((el, key) => { if (!live.has(key)) { el.remove(); rows.delete(key); } });

    const r = root();
    r.classList.toggle('busy', S.busy);
    r.classList.toggle('agent', !!S.agent);
    const q = r.querySelector('#chat-q');
    q.disabled = !!S.agent;
    q.placeholder = placeholderText();
    r.querySelector('.send').disabled = S.busy || !!S.agent || !q.value.trim();
    r.querySelector('[data-a="chat-new"]').classList.toggle('hide', !S.messages.length);
    const fine = r.querySelector('.chat-fine');
    fine.textContent = S.mode === 'bi' ? 'Sample data. Reports don\'t change anything.' : 'Sample data. The schedule only changes when you approve.';
    fine.classList.toggle('gone', !S.messages.length);

    if (scroll || added) {
      const behavior = scroll === 'instant' ? 'auto' : 'smooth';
      settle(behavior);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => settle(behavior), 320);
    }
    syncScroll();
  }

  function jump() {
    stick = true;
    const b = body();
    b.scrollTo({ top: b.scrollHeight, behavior: reduced() ? 'auto' : 'smooth' });
  }

  /** Moves the keyboard to the next obvious action, without pulling the panel around. */
  function focusAction(selector) {
    const el = root().querySelector(selector);
    if (el) el.focus({ preventScroll: true });
  }

  function placeholderText() {
    if (S.agent) return 'The AI agent is using the copilot on a call';
    if (S.mode === 'bi') return window.App.view() === 'dashboard' ? 'Ask a follow-up, like "Just Winter Park"' : 'Ask about your aftersales';
    if (window.App.view() === 'plan') return 'Say "do it" to approve, or ask something else';
    return 'Book an appointment, or ask about the schedule';
  }

  function contextLabel() {
    const view = window.App.view();
    if (S.mode === 'bi') return view === 'dashboard' ? 'Report' : 'BI';
    return { plan: 'Improvement plan', call: 'Live call', ro: 'Repair order', 'ro-progress': 'Repair Order Progress' }[view] || 'Technician planner';
  }

  function fitComposer(q) {
    q.style.height = 'auto';
    q.style.height = `${Math.min(q.scrollHeight, 118)}px`;
    root().querySelector('.send').disabled = S.busy || !q.value.trim();
  }

  /** Up and down step through what you've already asked, like a terminal. */
  let recall = 0;
  function recallQuestion(q, step) {
    const asked = S.messages.filter((m) => m.role === 'u').map((m) => m.text);
    const next = recall + step;
    if (next < 0 || next > asked.length) return false;
    recall = next;
    q.value = recall ? asked[asked.length - recall] : '';
    fitComposer(q);
    return true;
  }

  function mount() {
    const ctx = contextLabel();
    root().innerHTML = `<div class="chat-h"><div class="spark">${ic('spark', 'sm')}</div><b>AI Assistance</b><span class="ctx" id="chat-ctx">${esc(ctx)}</span><span class="sp"></span><button class="icbtn hide" data-a="chat-new" aria-label="New conversation" title="New conversation">${ic('new', 'sm')}</button><button class="icbtn" data-a="chat" aria-label="Close AI Assistance" title="Close">${ic('x', 'sm')}</button></div>
      <div class="chat-b" id="chat-b" aria-live="polite"></div>
      <form class="chat-f" id="chat-f"><button type="button" class="chat-jump" data-a="chat-jump" tabindex="-1">${ic('dn', 'sm')}Latest</button>
        <div class="cmp"><textarea id="chat-q" name="q" rows="1" placeholder="${esc(placeholderText())}" autocomplete="off" aria-label="Message"></textarea><button class="send" aria-label="Send" title="Send" disabled>${ic('up')}</button></div>
        <p class="chat-fine">Sample data. The schedule only changes when you approve.</p></form>`;
    const form = root().querySelector('#chat-f');
    const q = form.querySelector('#chat-q');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = q.value.trim();
      if (!text || S.busy) return;
      q.value = '';
      recall = 0;
      fitComposer(q);
      send(text);
    });
    q.addEventListener('input', () => { recall = 0; fitComposer(q); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); return; }
      if (e.key === 'ArrowUp' && (!q.value || recall) && recallQuestion(q, 1)) e.preventDefault();
      if (e.key === 'ArrowDown' && recall && recallQuestion(q, -1)) e.preventDefault();
    });
    const b = body();
    b.addEventListener('scroll', syncScroll, { passive: true });
    b.addEventListener('wheel', (e) => { if (e.deltaY < 0) stick = false; }, { passive: true });
    b.addEventListener('touchmove', () => { stick = false; }, { passive: true });
    // Enter moves the booking on, and confirms a corrected mileage.
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      if (e.target.dataset.bf) nextStep(e.target.dataset.m);
      if (e.target.dataset.bx) e.target.blur();
    });
    paint('instant');
  }

  function setOpen(open) {
    S.open = open;
    const c = root();
    const btn = document.getElementById('ai-btn');
    btn.setAttribute('aria-pressed', String(open));
    if (open) {
      c.classList.remove('hide', 'closing');
      if (!c.firstChild) mount();
      paint('instant');
      c.querySelector('#chat-q').focus();
      return;
    }
    if (c.contains(document.activeElement)) btn.focus({ preventScroll: true });
    c.classList.add('closing');
    setTimeout(() => {
      c.classList.remove('closing');
      if (!S.open) c.classList.add('hide');
    }, reduced() ? 0 : 190);
  }

  function newChat() {
    if (S.busy || S.agent) return;
    window.Workshop.clearPreview();
    S.messages = [];
    S.plan = null;
    stick = true;
    recall = 0;
    if (S.mode === 'bi') paint('instant');
    else window.App.showPlanner();
    root().querySelector('#chat-q').focus();
  }

  function toggleSteps(key) {
    const m = S.messages.find((x) => x.key === Number(key));
    if (!m) return;
    m.open = !m.open;
    paint();
  }

  const steppers = {
    dashboard(state, spec) {
      if (spec.forward) {
        const c = window.Workshop.capacity();
        return ['Reading the Orlando main schedule', `Found ${c.unallocated} unallocated jobs and ${c.allocated} allocated`, `Laying out ${spec.widgets.length} cards`];
      }
      const f = Intent.filterOf(state);
      const cur = AS.summary(f);
      const pr = AS.prevRange(state.range, state.compare);
      return [
        `Reading ${cur.jobs.toLocaleString('en-US')} job cards, ${AS.rangeText(state.range)}`,
        pr ? `Comparing with ${AS.rangeText(pr)}` : 'No earlier period to compare with',
        `Laying out ${spec.widgets.length} cards for this question`,
      ];
    },
  };

  async function send(question) {
    if (S.busy) return;
    S.busy = true;
    stick = true;
    if (!S.open) setOpen(true);
    S.messages.push({ role: 'u', text: question });
    let kind = null;
    const typing = { role: 'typing' };
    S.messages.push(typing);
    paint(true);
    await wait(350);

    try {
      const result = await plan(question, S.mode === 'bi' ? S.state : null);
      kind = result.kind;
      S.messages.splice(S.messages.indexOf(typing), 1);
      const app = belongsTo(result);
      if (app && app !== S.mode) {
        // Each app only does its own work; the other app is a separate place to go.
        kind = 'reply';
        S.messages.push({ role: 'a', text: crossReply(app) });
      } else if (isCapacity(result)) {
        S.messages.push({ role: 'a', text: capacityReply(), chips: ['Fix my bays and technicians', 'Book an appointment'] });
      } else if (result.kind === 'reply') {
        S.messages.push({ role: 'a', text: result.text, chips: chipsFor(result.chips), planner: result.planner && S.mode === 'service' });
      } else if (result.kind === 'optimise') {
        await buildPlan(result.focus);
      } else if (result.kind === 'approve') {
        if (S.plan && !S.plan.applied && S.plan.changes.length) await applyPlan();
        else S.messages.push({ role: 'a', text: 'There\'s no plan waiting for approval.', chips: ['Fix my bays and technicians'] });
      } else if (result.kind === 'undo') {
        undoPlan();
      } else if (result.kind === 'book') {
        openBooking();
      } else if (result.kind === 'pending') {
        // Keep which items were waiting when asked; the card shows their current state each time it's drawn.
        S.messages.push({ role: 'a', kind: 'pending', items: window.RepairOrders.pending().map(({ ro, f }) => [ro.id, f.id]) });
      } else if (result.kind === 'nav') {
        S.messages.push({ role: 'a', text: result.text });
        window.App.showPlanner();
      } else {
        await buildDashboard(result);
      }
    } catch (err) {
      console.error(err);
      const stuck = S.messages.indexOf(typing);
      if (stuck >= 0) S.messages.splice(stuck, 1);
      S.messages.push({ role: 'a', text: "Something went wrong building that. Nothing has changed. Please try asking another way." });
    }
    S.busy = false;
    paint(true);
    if (kind === 'book') focusAction('[data-bf="customer"]');
    else if (document.activeElement === document.body) root().querySelector('#chat-q').focus();
  }

  async function buildDashboard(result) {
    const state = result.state;
    const spec = Intent.buildSpec(state);
    S.state = state;
    const steps = { role: 'a', kind: 'steps', steps: steppers.dashboard(state, spec), at: 0 };
    S.messages.push(steps);
    window.App.showDashboard(state, spec, 'skeleton');
    paint(true);
    for (let i = 0; i < steps.steps.length; i++) {
      steps.at = i;
      paint(true);
      await wait(420);
    }
    steps.finished = true;
    steps.at = steps.steps.length;
    S.resultSeq++;
    window.App.showDashboard(state, spec, 'animate', S.resultSeq);
    const narrative = spec.forward ? forwardNarrative() : Dashboard.narrate(state, (spec.widgets.find((w) => w.type === 'headline') || {}).metric);
    S.messages.push({
      role: 'a', kind: 'result', seq: S.resultSeq, state, title: narrative.title, detail: narrative.detail,
      stats: Dashboard.resultStats(state, spec), notes: result.notes || [], chips: chipsFor(Dashboard.followUps(state)),
    });
    window.App.addReport(S.resultSeq, spec.title);
  }

  async function runSteps(labels) {
    const steps = { role: 'a', kind: 'steps', steps: labels, at: 0 };
    S.messages.push(steps);
    for (let i = 0; i < labels.length; i++) {
      steps.at = i;
      paint(true);
      await wait(420);
    }
    steps.finished = true;
    steps.at = labels.length;
    paint(true);
  }

  async function buildPlan(focus) {
    const snap = window.Workshop.snapshot();
    await runSteps([
      `Reading ${snap.cards.length + snap.jobs.length} jobs and ${snap.holds.length} parked vehicles from the schedule`,
      `Checking ${snap.techs.length} technicians' shifts and absences, and ${snap.bays.length} bays`,
      'Working out the changes and testing them for clashes',
    ]);
    S.plan = window.Optimiser.create(focus);
    S.messages.push({ role: 'a', kind: 'plan', plan: S.plan });
    window.App.showPlan();
    if (!S.plan.changes.length) S.messages.push({ role: 'a', text: "I can't find anything left to change in the schedule right now. What's left needs a person, and it's listed on the plan." });
  }

  /** The plan screen re-selects items, so it passes the new plan back here. */
  function planChanged(plan) {
    const m = S.messages.find((x) => x.kind === 'plan' && x.plan === S.plan);
    S.plan = plan;
    if (m) m.plan = plan;
    paint();
  }

  async function applyPlan() {
    const plan = S.plan;
    if (!plan || plan.applied || !plan.changes.length) return;
    const wasBusy = S.busy;
    S.busy = true;
    stick = true;
    plan.applied = true;
    if (plan.booking) {
      // Applying from the planner's preview banner books it just as the chat's button does.
      const suggestion = findMsg('booking-suggestion', plan.booking.id);
      if (suggestion) suggestion.booked = plan.booking.idx;
    }
    window.Workshop.clearPreview();
    await runSteps(plan.items.filter((i) => i.on && i.changes.length).map((i) => `${i.doing}`));
    window.Workshop.apply(plan);
    S.messages.push({
      role: 'a', kind: 'applied', count: plan.changes.length, detail: plan.doneText, booking: plan.booking, byAgent: plan.byAgent,
      log: plan.items.filter((i) => i.on && i.changes.length).map((i) => i.logText), seq: ++undoSeq,
    });
    window.App.showPlanner();
    if (plan.booking) await checkAcquisition(plan);
    S.busy = wasBusy;
    paint(true);
  }

  // Every change to the diary gets the next number, so undo always reverses the latest,
  // whether that's a booking, a plan or an acquisition referral.
  let undoSeq = 0;
  const undoable = () => S.messages
    .filter((x) => (x.kind === 'applied' && !x.undone) || (x.kind === 'acquisition' && x.state === 'referred'))
    .sort((a, b) => b.seq - a.seq)[0];

  function undoPlan() {
    const m = undoable();
    if (!window.Workshop.undo()) {
      S.messages.push({ role: 'a', text: 'There\'s nothing to undo.' });
      paint(true);
      return;
    }
    if (m && m.kind === 'acquisition') {
      Object.assign(m, { state: 'waiting', seq: null });
      S.plan = null;
      S.messages.push({ role: 'a', text: `I've taken the offer off the appointment. The flag for ${m.result.reg} is waiting again.` });
      window.App.showPlanner();
      paint(true);
      return;
    }
    if (m) m.undone = true;
    if (m && m.booking) {
      const sug = S.messages.find((x) => x.kind === 'booking-suggestion' && x.id === m.booking.id);
      if (sug) sug.booked = null;
      // A flag for a booking that no longer exists isn't needed.
      S.messages.filter((x) => x.kind === 'acquisition' && x.id === m.booking.id && x.state === 'waiting').forEach((x) => { x.state = 'withdrawn'; });
    }
    S.plan = null;
    S.messages.push({ role: 'a', text: 'I\'ve put the schedule back as it was.' });
    window.App.showPlanner();
    paint(true);
  }

  /* ---------- booking an appointment ---------- */

  let bookingSeq = 0;
  const hhmm = (h) => window.Optimiser.rules.hhmm(h);
  const findMsg = (kind, id) => S.messages.find((x) => x.kind === kind && x.id === Number(id));

  function openBooking() {
    const snap = window.Workshop.snapshot();
    S.messages.push({ role: 'a', text: "Fill in what the customer tells you, and I'll find the best technician and time." });
    S.messages.push({
      role: 'a', kind: 'booking-form', id: ++bookingSeq, done: false, error: '',
      form: { customer: '', phone: '', reg: '', vehicle: '', type: null, date: snap.today, window: 'asap' },
    });
  }

  /** Working days from today, for the day picker. */
  function bookingDays(snap) {
    const out = [];
    for (let i = 0; out.length < 12; i++) {
      const date = AS.toIso(AS.toN(snap.today) + i);
      if (AS.dateOf(AS.toN(date)).getUTCDay() === 0) continue; // Closed on Sundays.
      const word = window.Matching.dayWord(date, snap);
      out.push({ date, label: word === 'today' || word === 'tomorrow' ? `${word[0].toUpperCase()}${word.slice(1)}, ${window.Matching.dayShort(date)}` : window.Matching.dayShort(date) });
    }
    return out;
  }

  const WINDOWS = [['asap', 'As soon as possible'], ['morning', 'Morning'], ['afternoon', 'Afternoon'],
    ...Array.from({ length: 10 }, (_, i) => [String(8 + i), `From ${window.L.time(8 + i)}`])];

  function bookingFormHtml(m) {
    const f = m.form;
    if (m.done) {
      const day = bookingDays(window.Workshop.snapshot()).find((d) => d.date === f.date);
      return `<div class="ccard bk"><div class="bk-h">New appointment</div>
        <div class="sm bk-sum"><b>${esc(f.type)}</b> for ${esc(f.customer || 'the customer')}${f.reg ? `<span class="plate">${esc(f.reg.trim().toUpperCase())}</span>` : ''}${f.vehicle ? `<span>${esc(f.vehicle)}</span>` : ''}</div>
        <div class="sm muted">${esc(day ? day.label : f.date)}, ${esc(WINDOWS.find((w) => w[0] === f.window)[1].toLowerCase())}${f.phone ? ` · ${esc(f.phone)}` : ''}</div></div>`;
    }
    const field = (name, label, ph, cls) => `<label class="bk-f"><span>${label}</span><input ${cls ? `class="${cls}"` : ''} data-bf="${name}" data-m="${m.id}" value="${esc(f[name])}" placeholder="${ph}" autocomplete="off"></label>`;
    const days = bookingDays(window.Workshop.snapshot());
    const car = m.car;
    return `<div class="ccard bk"><div class="bk-h">New appointment</div>
      <div class="bk-grid">
        ${field('customer', 'Customer', 'Name')}
        ${field('phone', 'Phone', 'Number')}
        ${field('reg', 'License plate', 'e.g. LKW T47', 'plate-in')}
        ${field('vehicle', 'Make and model', 'e.g. Jaguar E-Pace')}
      </div>
      <div class="fold ${car ? 'on' : ''}"><div><div class="bk-match">${ic('check', 'sm')}<span>${car ? `${esc(car.modelYear)} ${esc(car.make)} ${esc(car.model)}, history found` : ''}</span></div></div></div>
      <div class="bk-f"><span>Job</span><div class="bk-types" role="group" aria-label="Job type">${window.Matching.TYPES.map((t) => `<button class="qchip" data-a="bk-type" data-m="${m.id}" data-v="${esc(t.id)}" aria-pressed="${f.type === t.id}">${esc(t.id)}</button>`).join('')}</div></div>
      <div class="fold ${m.error ? 'on' : ''}"><div><div class="sm bk-err">${ic('alert', 'sm')}<span>${esc(m.error)}</span></div></div></div>
      <div class="bk-grid">
        <label class="bk-f"><span>Day</span><select data-bf="date" data-m="${m.id}">${days.map((d) => `<option value="${d.date}" ${d.date === f.date ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select></label>
        <label class="bk-f"><span>Time</span><select data-bf="window" data-m="${m.id}">${WINDOWS.map(([v, l]) => `<option value="${v}" ${v === f.window ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      </div>
      <div class="c-acts"><button class="btn s p" data-a="bk-next" data-m="${m.id}" ${S.busy ? 'disabled' : ''}>Next ${ic('arrow', 'sm')}</button></div></div>`;
  }

  /* ---------- extras worth offering ---------- */

  const dollars = (v) => window.L.money(v);
  const weekday = (iso) => window.L.weekdayShort(iso);
  const picked = (x) => (x && x.ex.items ? x.ex.items.filter((i) => x.ticked.has(i.id)) : []);
  const needsOf = (items) => items.flatMap((i) => i.parts.map((p) => ({ part: p.part, qty: p.qty })));

  /** Where an item's parts come from, as one short tag. */
  function sourceTag(item) {
    if (item.earliest) return { text: `Earliest ${window.Matching.dayShort(item.earliest)}`, tone: 'off' };
    const away = item.parts.find((p) => p.source !== 'shelf');
    if (!away) return { text: 'On the shelf', tone: 'ok' };
    return { text: away.source === 'transfer' ? `Transfer from ${away.from}, arrives ${weekday(away.arrives)}` : `Supplier, arrives ${weekday(away.arrives)}`, tone: 'amb' };
  }

  function extraRow(m, i, mode) {
    const tags = [...i.tags.map((t) => ({ text: t, tone: t === 'Safety' ? 'safe' : '' })), mode === 'covered' ? { text: `Included in the ${m.form.type.toLowerCase()}`, tone: 'ok' } : sourceTag(i)];
    const tagHtml = `<div class="bx-tags">${tags.map((t) => `<span class="${t.tone}">${esc(t.text)}</span>`).join('')}</div>`;
    const body = `<div><b>${esc(i.name)}</b><div class="sm">${esc(i.reason)}</div>${tagHtml}</div>`;
    if (mode !== 'offer' || m.done) {
      const on = mode === 'offer' && m.ticked.has(i.id);
      return `<div class="bx-item ${mode === 'offer' ? '' : 'off'}"><span class="bx-box ${on ? 'on' : ''}" aria-hidden="true">${ic('check')}</span>${body}<div class="bx-price">${mode === 'covered' ? '' : `${dollars(i.price)}<span>+${i.hours.toFixed(1)} h</span>`}</div></div>`;
    }
    const on = m.ticked.has(i.id);
    return `<button class="bx-item" data-a="bx-tick" data-m="${m.id}" data-v="${esc(i.id)}" aria-pressed="${on}"><span class="bx-box ${on ? 'on' : ''}" aria-hidden="true">${ic('check')}</span>${body}<div class="bx-price">${dollars(i.price)}<span>+${i.hours.toFixed(1)} h</span></div></button>`;
  }

  function extrasHtml(m) {
    const ex = m.ex;
    const go = m.done ? '' : `<button class="btn s p" data-a="bx-find" data-m="${m.id}" ${S.busy ? 'disabled' : ''}>Find a technician ${ic('arrow', 'sm')}</button>`;
    if (!ex.car) return `<div class="ccard bx"><div class="sm">No history for ${esc(ex.reg || 'this car')}, so I can't suggest extras.</div>${go ? `<div class="c-acts">${go}</div>` : ''}</div>`;
    const car = ex.car;
    const [lastDate, lastMiles] = ex.lastVisit;
    const head = `<div class="bx-car"><div><b>${esc(car.modelYear)} ${esc(car.make)} ${esc(car.model)}</b><span>Last in ${esc(window.L.dateMedium(lastDate))} at ${window.L.number(lastMiles)} miles</span></div>
      <label class="bx-miles"><span>${ex.estimated ? 'Estimated' : 'Mileage'}</span>${m.done ? `<b>${ex.estimated ? '~' : ''}${ex.mileage.toLocaleString('en-US')}</b>` : `<input data-bx="mileage" data-m="${m.id}" value="${ex.mileage}" inputmode="numeric" aria-label="Current mileage">`}</label></div>`;
    const offer = ex.items;
    if (!offer.length && !ex.unavailable.length) {
      return `<div class="ccard bx">${head}<div class="sm">Nothing is due or outstanding on ${esc(ex.reg)}.${ex.covered.length ? ` ${esc(ex.covered.map((i) => i.name).join(', '))} ${ex.covered.length > 1 ? 'are' : 'is'} included in the ${esc(m.form.type.toLowerCase())}.` : ''}</div>${go ? `<div class="c-acts">${go}</div>` : ''}</div>`;
    }
    const top = offer.slice(0, 3);
    const rest = offer.slice(3);
    const hidden = rest.length + ex.unavailable.length + ex.covered.length;
    const sel = picked(m);
    const hours = sel.reduce((a, i) => a + i.hours, 0);
    const total = sel.length ? `<b>${sel.length} extra${sel.length > 1 ? 's' : ''}, ${dollars(sel.reduce((x, i) => x + i.price, 0))}</b><small>incl. tax, +${hours.toFixed(1)} h</small>` : '<b>No extras checked</b>';
    return `<div class="ccard bx">${head}
      ${top.map((i) => extraRow(m, i, 'offer')).join('')}
      ${hidden ? `<button class="bx-more" data-a="bx-more" data-m="${m.id}" aria-expanded="${m.more}">${ic('down', 'sm')}<span>${m.more ? 'Show less' : `${hidden} more`}</span></button>` : ''}
      ${m.more ? [...rest.map((i) => extraRow(m, i, 'offer')), ...ex.unavailable.map((i) => extraRow(m, i, 'unavailable')), ...ex.covered.map((i) => extraRow(m, i, 'covered'))].join('') : ''}
      <div class="bx-total"><div>${total}</div>${go}</div></div>`;
  }

  async function nextStep(id) {
    const form = findMsg('booking-form', id);
    if (!form || form.done || S.busy) return;
    if (!form.form.type) { form.error = 'Choose the job type first.'; paint(); return; }
    S.busy = true;
    stick = true;
    form.done = true;
    const f = form.form;
    const snap = window.Workshop.snapshot();
    const reg = f.reg.trim().toUpperCase();
    try {
      await runSteps([
        reg ? `Looking up ${reg}` : 'No plate given',
        'Checking the service schedule and past inspections',
        'Checking parts at Orlando, the other stores and the supplier',
      ]);
      const ex = window.Upsell.extras({ reg, type: f.type, date: f.date, today: snap.today });
      S.messages.push({ role: 'a', text: ex.car && ex.items.length ? `Here's what's worth raising with ${f.customer.trim() || 'the customer'}. The top three are checked for you to read out.` : 'Nothing extra to offer on this one.' });
      S.messages.push({ role: 'a', kind: 'booking-extras', id: form.id, form: Object.assign({}, f), ex, ticked: new Set((ex.items || []).filter((i) => i.ticked).map((i) => i.id)), more: false, done: false });
    } catch (err) {
      console.error(err);
      form.done = false;
      S.messages.push({ role: 'a', text: 'Something went wrong looking up the car. Nothing has been booked.' });
    }
    S.busy = false;
    paint(true);
    focusAction('[data-a="bx-find"]');
  }

  function toggleExtra(id, itemId) {
    const m = findMsg('booking-extras', id);
    if (!m || m.done) return;
    if (m.ticked.has(itemId)) m.ticked.delete(itemId); else m.ticked.add(itemId);
    paint();
  }

  function toggleMore(id) {
    const m = findMsg('booking-extras', id);
    if (!m) return;
    m.more = !m.more;
    paint();
  }

  /** A corrected mileage re-works the list, back to the default top three. */
  function extrasMileage(id, value) {
    const m = findMsg('booking-extras', id);
    const miles = Number(String(value).replace(/[^\d]/g, ''));
    if (!m || m.done || !miles) return;
    m.ex = window.Upsell.extras({ reg: m.ex.reg, mileage: miles, type: m.form.type, date: m.form.date, today: window.Workshop.snapshot().today });
    m.ticked = new Set(m.ex.items.filter((i) => i.ticked).map((i) => i.id));
    paint();
  }

  function optionHtml(m, o, i) {
    const chips = `<div class="bk-stats">${o.stats.map((s) => `<span class="${s.tone || ''}">${esc(s.text)}</span>`).join('')}</div>`;
    const open = m.booked == null;
    if (i === 0) {
      const first = o.tech.split(/\s+/)[0];
      const extras = m.extras || [];
      const parts = extras.length ? window.Parts.plan(needsOf(extras), o.date, window.Workshop.snapshot().today, `a${m.id}`) : [];
      const ordering = parts && parts.some((c) => c.kind !== 'hold');
      const will = open && extras.length ? `<div class="bk-will"><div class="bk-h">When you book, I'll</div>
        <div>Add the ${(o.to - o.from).toFixed(2).replace(/\.?0+$/, '')}-hour job to ${esc(first)}'s ${esc(window.Matching.dayWord(o.date, window.Workshop.snapshot()))}</div>
        ${parts ? parts.map((c) => `<div>${esc(window.Parts.describe(c))}</div>`).join('') : '<div class="bk-err">Some parts can no longer get here in time for this day.</div>'}</div>` : '';
      return `<div class="bk-best">Suggested</div><div class="bk-slot">${esc(window.Matching.dayShort(o.date))}, ${hhmm(o.from)} to ${hhmm(o.to)}</div>
        <div class="bk-who">${esc(o.tech)} · ${esc(o.bay)}</div>
        ${extras.length ? `<div class="sm"><b>${esc(m.form.type)} plus ${extras.length} extra${extras.length > 1 ? 's' : ''}</b>: ${esc(extras.map((x) => x.name.toLowerCase()).join(', '))}.</div>` : ''}
        <div class="sm">${esc(o.reason)}</div>${chips}${will}
        ${open ? `<div class="c-acts"><button class="btn s p" data-a="bk-book" data-m="${m.id}" data-v="0">${ordering ? 'Book and order' : `Book ${esc(first)}, ${esc(window.L.weekdayShort(o.date))} ${hhmm(o.from)}`}</button><button class="btn s" data-a="bk-preview" data-m="${m.id}" data-v="0">Preview on planner</button></div>` : ''}`;
    }
    return `<div class="bk-alt"><div class="bk-alt-h"><div><b>${esc(o.label)}</b><span>${esc(o.tech)} · ${esc(window.Matching.dayShort(o.date))} ${hhmm(o.from)}</span></div>
      ${open ? `<button class="btn s" data-a="bk-book" data-m="${m.id}" data-v="${i}">Book instead</button>` : ''}</div>
      ${o.reason ? `<div class="sm">${esc(o.reason)}</div>` : ''}${chips}</div>`;
  }

  function suggestionHtml(m) {
    const r = m.result;
    if (!r.main) return `<div class="msg-a col"><span>Nobody can take ${esc(m.req.type.toLowerCase())} work in the next two weeks. Try another job type, or check the planner for absences.</span></div>`;
    const opts = [r.main, ...r.alts];
    const booked = m.booked != null ? opts[m.booked] : null;
    return `<div class="ccard bk-s">${opts.map((o, i) => optionHtml(m, o, i)).join('')}
      <div class="safe">${ic(booked ? 'check' : 'lock', 'sm')}${booked ? `Booked with ${esc(booked.tech)}, ${esc(window.Matching.dayShort(booked.date))} ${hhmm(booked.from)}.` : 'Sample data. Nothing is booked until you click.'}</div></div>`;
  }

  /** Typing into the form updates its message without a repaint, so focus stays put. */
  function formInput(id, field, value) {
    const m = findMsg('booking-form', id);
    if (!m || m.done) return;
    m.form[field] = value;
    if (field !== 'reg') return;
    // A registration we know fills in the car, unless the advisor has typed their own.
    const car = window.Vehicles.lookup(value.trim());
    const name = car ? `${car.make} ${car.model}` : '';
    const auto = m.autoVehicle && m.form.vehicle === m.autoVehicle;
    if (car && (!m.form.vehicle || auto)) { m.form.vehicle = name; m.autoVehicle = name; }
    if (!car && auto) { m.form.vehicle = ''; m.autoVehicle = ''; }
    m.car = car;
    paint();
  }

  function bookingType(id, type) {
    const m = findMsg('booking-form', id);
    if (!m || m.done) return;
    m.form.type = type;
    m.error = '';
    paint();
  }

  async function findTechnician(id) {
    const m = findMsg('booking-extras', id);
    if (!m || m.done || S.busy) return;
    S.busy = true;
    stick = true;
    m.done = true;
    const f = m.form;
    const extras = picked(m);
    const extraHours = extras.reduce((a, x) => a + x.hours, 0);
    const req = { type: f.type, date: f.date, window: /^\d+$/.test(f.window) ? Number(f.window) : f.window, customer: f.customer.trim(), extraHours };
    try {
      const result = window.Matching.suggest(req, window.Workshop.snapshot());
      await runSteps(result.steps);
      S.messages.push({ role: 'a', kind: 'booking-suggestion', id: m.id, req, form: Object.assign({}, f), extras, result, booked: null });
    } catch (err) {
      console.error(err);
      m.done = false;
      S.messages.push({ role: 'a', text: 'Something went wrong finding a technician. Nothing has been booked.' });
    }
    S.busy = false;
    paint(true);
    focusAction('[data-a="bk-book"]');
  }

  /**
   * A one-change plan, so booking reuses the approve, preview and undo flow. Parts for
   * the extras ride along as partChanges; null means a part can't get here in time.
   */
  function bookingPlan(m, idx) {
    const o = idx === 0 ? m.result.main : m.result.alts[idx - 1];
    const f = m.form;
    const type = window.Matching.typeOf(f.type);
    const extras = m.extras || [];
    const partChanges = extras.length ? window.Parts.plan(needsOf(extras), o.date, window.Workshop.snapshot().today, `a${m.id}`) : [];
    const change = {
      kind: 'appointment', id: `a${m.id}`, res: o.tech, bay: o.bay, from: [o.date, o.from], to: [o.date, o.to], hrs: o.to - o.from,
      l1: [f.reg.trim().toUpperCase(), f.vehicle.trim()].filter(Boolean).join(' - ') || 'New appointment',
      l2: [extras.length ? `${type.desc} + ${extras.map((x) => x.name.toLowerCase()).join(', ')}` : type.desc, f.customer.trim()].filter(Boolean).join(' - '),
    };
    const when = `${window.Matching.dayShort(o.date)} ${hhmm(o.from)}`;
    const items = [{ on: true, changes: [change], doing: `Adding the appointment to ${o.tech.split(/\s+/)[0]}'s schedule`, logText: `${change.l1} booked with ${o.tech}, ${when}, ${o.bay}` }];
    (partChanges || []).forEach((c) => items.push({ on: true, changes: [c], doing: window.Parts.describe(c).replace(/^(\w+)/, (w) => ({ Hold: 'Holding', Request: 'Requesting', Order: 'Ordering' }[w] || w)), logText: window.Parts.describe(c) }));
    return {
      changes: [change], partChanges, booking: { id: m.id, idx }, items, byAgent: S.agent ? S.agent.name : null,
      doneText: partChanges && partChanges.length ? 'The new appointment is highlighted on the planner, and its parts are held or on their way.' : 'The new appointment is highlighted on the planner.',
    };
  }

  /** The schedule may have changed since the suggestion, so re-check before booking. */
  function stillFree(plan) {
    const snap = window.Workshop.snapshot();
    const c = plan.changes[0];
    snap.cards.push({ id: c.id, res: c.res, bay: c.bay, from: c.from, to: c.to, hrs: c.hrs, l2: c.l2 });
    return window.Optimiser.rules.validate(snap, plan).every((x) => x.pass);
  }

  async function book(id, idx) {
    const m = findMsg('booking-suggestion', id);
    if (!m || m.booked != null || S.busy) return;
    const plan = bookingPlan(m, Number(idx));
    const extras = findMsg('booking-extras', id);
    if (!plan.partChanges) {
      if (extras) { extras.done = false; extras.ex = window.Upsell.extras({ reg: extras.ex.reg, mileage: extras.ex.estimated ? null : extras.ex.mileage, type: extras.form.type, date: extras.form.date, today: window.Workshop.snapshot().today }); extras.ticked = new Set(extras.ex.items.filter((i) => i.ticked).map((i) => i.id)); }
      S.messages.push({ role: 'a', text: "A part for one of the extras can no longer get here in time, so I haven't booked it. I've refreshed the extras above. Check them again and click **Find a technician**." });
      paint(true);
      return;
    }
    if (!stillFree(plan)) {
      if (extras) extras.done = false;
      S.messages.push({ role: 'a', text: "That time has just been taken in the schedule, so I haven't booked it. Click **Find a technician** again for a fresh suggestion." });
      paint(true);
      return;
    }
    m.booked = Number(idx);
    S.plan = plan;
    await applyPlan();
  }

  function previewBooking(id, idx) {
    const m = findMsg('booking-suggestion', id);
    if (!m || m.booked != null) return;
    S.plan = bookingPlan(m, Number(idx));
    window.Workshop.preview(S.plan);
    window.App.showPlanner();
  }

  /* ---------- the AI agent on a call, driving the same booking flow ---------- */

  function agentBegin(name) {
    S.agent = { name };
    stick = true;
    if (!S.open) setOpen(true);
    S.messages.push({ role: 'a', kind: 'agent-note', text: `The AI agent is on a call with ${name} and working in the copilot.` });
    paint(true);
  }

  function agentEnd(text) {
    const note = [...S.messages].reverse().find((m) => m.kind === 'agent-note' && !m.done);
    if (note) { note.done = true; note.text = text || 'The AI agent has finished the call.'; }
    S.agent = null;
    paint(true);
  }

  /** Types a value into a booking field a few characters at a time, so the room sees it filled in. */
  async function typeInto(id, field, value, pace) {
    for (let i = 1; i <= value.length; i += 2) {
      formInput(id, field, value.slice(0, i));
      await wait(pace);
    }
    formInput(id, field, value);
  }

  /** Opens a booking form and fills it in as the agent hears the details. Returns the booking id. */
  async function agentStartBooking(d, pace) {
    stick = true;
    S.messages.push({ role: 'a', text: `Booking for ${d.customer}, from the call.` });
    S.messages.push({
      role: 'a', kind: 'booking-form', id: ++bookingSeq, done: false, error: '',
      form: { customer: '', phone: '', reg: '', vehicle: '', type: null, date: d.date, window: 'asap' },
    });
    const id = bookingSeq;
    paint(true);
    const step = pace || 40;
    await typeInto(id, 'customer', d.customer, step);
    await typeInto(id, 'phone', d.phone, step);
    await typeInto(id, 'reg', d.reg, step * 2);
    // A car we have no history for: the agent types what the caller said it is.
    if (d.vehicle && !window.Vehicles.lookup(d.reg)) await typeInto(id, 'vehicle', d.vehicle, step);
    await wait(step * 4);
    bookingType(id, d.type);
    await wait(step * 4);
    formInput(id, 'window', d.window);
    paint();
    return id;
  }

  function setExtras(id, ids) {
    const m = findMsg('booking-extras', id);
    if (!m || m.done) return;
    m.ticked = new Set(ids);
    paint();
  }

  /** Where a booking has got to, for the agent to talk about. */
  function bookingInfo(id) {
    return { form: findMsg('booking-form', id), extras: findMsg('booking-extras', id), suggestion: findMsg('booking-suggestion', id) };
  }

  /** live: a real call from the switchboard, rather than a played script. */
  function callSummary(title, lines, live) {
    stick = true;
    S.messages.push({ role: 'a', kind: 'call-summary', title, lines, live: !!live });
    paint(true);
  }

  /* ---------- swap requests: the advisor decides before anyone is contacted ---------- */

  let swapSeq = 0;
  const DEMO_NOW = 9 + 42 / 60; // The planner's "now" on the demo day.
  const shortDay = (iso) => window.Matching.dayShort(iso);

  function swapRequest(swap) {
    stick = true;
    S.messages.push({ role: 'a', kind: 'swap', id: ++swapSeq, swap, state: 'pending', created: Date.now() });
    paint(true);
  }

  /** Time left to the reply deadline, on the demo clock. */
  function timeLeft(m) {
    const nowH = DEMO_NOW + (Date.now() - m.created) / 3600000;
    const left = Math.max(0, m.swap.deadline - nowH);
    return `${Math.floor(left)}h ${String(Math.floor((left % 1) * 60)).padStart(2, '0')}m`;
  }

  /* ---------- service line acquisition ---------- */

  /**
   * After a booking: would the used car team want this car? If so, flag it to the advisor
   * with a suggested offer. Nothing is said to the customer.
   */
  async function checkAcquisition(plan) {
    const sug = findMsg('booking-suggestion', plan.booking.id);
    const appt = plan.changes[0];
    if (!sug || !appt || !window.Acquisition) return;
    const car = window.Vehicles.lookup(sug.form.reg);
    if (!car) return;
    // Work done on this visit is paid for by the customer, so it isn't reconditioning.
    const fixed = [...(sug.extras || []).map((x) => x.id), ...(window.Vehicles.COVERS[sug.form.type] || [])];
    const result = window.Acquisition.assess(car, appt.from[0], fixed);
    if (!result) return;
    await runSteps([`Checking ${car.reg} against used stock`, 'Working out an offer from its condition']);
    S.messages.push({
      role: 'a', kind: 'acquisition', id: plan.booking.id, cardId: appt.id, customer: sug.form.customer.trim() || 'the customer',
      when: appt.from, result, state: 'waiting', seq: null,
    });
  }

  function referAcquisition(id) {
    const m = findMsg('acquisition', id);
    if (!m || m.state !== 'waiting' || S.busy) return;
    const r = m.result;
    window.Workshop.apply({ changes: [{ kind: 'offer', id: m.cardId, amount: r.offer, low: r.low, high: r.high, by: 'You (Service)', at: '09:42' }] });
    Object.assign(m, { state: 'referred', seq: ++undoSeq });
    window.App.showPlanner();
    paint(true);
  }

  function dismissAcquisition(id) {
    const m = findMsg('acquisition', id);
    if (!m || m.state !== 'waiting') return;
    m.state = 'dismissed';
    paint(true);
  }

  function acquisitionHtml(m) {
    const r = m.result;
    const when = `${shortDay(m.when[0])} ${hhmm(m.when[1])}`;
    const range = `${dollars(r.low)} to ${dollars(r.high)}`;
    const head = `<div class="bk-h">Acquisition opportunity</div>`;
    if (m.state === 'referred') {
      return `<div class="ccard acq is-done">${head}<div class="c-result"><span class="done-tick">${ic('check', 'sm')}</span>Referred to the used car team</div>
        <div class="sm">Referred by you (Service) at 09:42. Suggested offer ${dollars(r.offer)} (range ${range}), prepared on ${esc(when)}'s appointment for the salesperson.</div>
        <div class="c-acts"><button class="btn s" data-a="go-planner">Show on planner</button><button class="btn s" data-a="plan-undo">Undo</button></div>
        <div class="safe">${ic('info', 'sm')}If the car is bought, the referral is credited to Service.</div></div>`;
    }
    if (m.state === 'dismissed' || m.state === 'withdrawn') {
      return `<div class="ccard acq off">${head}<div class="sm">${esc(r.reg)}: ${m.state === 'dismissed' ? 'Dismissed. Nothing was sent.' : "The booking was undone, so this isn't needed."}</div></div>`;
    }
    // The decision first: which car, what to offer, and why in one line. The working sits under View details.
    const rows = r.lines.map((l) => `<tr><td>${esc(l.label)}${l.note ? `<span>${esc(l.note)}</span>` : ''}</td><td class="n ${l.amount < 0 ? 'neg' : ''}">${l.amount < 0 ? '−' : ''}${dollars(Math.abs(l.amount))}</td></tr>`).join('');
    const year = r.registered.slice(0, 4);
    const why = `High need: none in stock, ${r.need.waiting} ${r.need.waiting === 1 ? 'buyer' : 'buyers'} waiting.`;
    const details = m.open ? `<div class="acq-more">
        <ul class="acq-why">${r.reasons.map((x) => `<li><b>${esc(x.head)}</b> ${esc(x.text)}</li>`).join('')}</ul>
        <table class="acq-t">${rows}<tr class="tot"><td>Suggested offer (rounded)</td><td class="n">${dollars(r.offer)}</td></tr></table>
        <div class="sm">Range ${range}, ${dollars(r.aboveTrade)} above trade value.</div></div>` : '';
    return `<div class="ccard acq">${head}
      <div class="c-result">${esc(year)} ${esc(r.name)} worth buying</div>
      <div class="sm">${esc(r.reg)} · ${esc(m.customer)}, in ${esc(when)}</div>
      <div class="acq-offer"><div><span class="xs muted">Suggested offer</span><b>${dollars(r.offer)}</b></div><span>${esc(why)}</span></div>
      <button class="acq-tog" data-a="acq-details" data-m="${m.id}" aria-expanded="${!!m.open}"><span>${m.open ? 'Hide details' : 'View details'}</span>${ic('down', 'sm')}</button>
      ${details}
      <div class="c-acts"><button class="btn s p" data-a="acq-refer" data-m="${m.id}">Refer to used car team</button><button class="btn s" data-a="acq-dismiss" data-m="${m.id}">Dismiss</button></div>
      <div class="safe">${ic('lock', 'sm')}Nothing is said to ${esc(m.customer)}. Final price set by the used car manager.</div></div>`;
  }

  function toggleAcquisition(id) {
    const m = findMsg('acquisition', id);
    if (!m) return;
    m.open = !m.open;
    paint();
  }

  /** Recommended work waiting on the customer, each with a way into its repair order's Recommended Work tab. */
  function pendingHtml(m) {
    const RO = window.RepairOrders;
    const SECTION = { parts: 'Awaiting Parts', labor: 'Awaiting Labor', approval: 'Awaiting Approval' };
    if (!m.items.length) {
      return `<div class="msg-a col"><span>Nothing is waiting for approval. Every recommended job on today's repair orders has been approved or declined.</span></div>`;
    }
    const rows = m.items.map(([roId, fId]) => {
      const ro = RO.get(roId);
      const f = ro.findings.find((x) => x.id === fId);
      const price = f.priced ? `${dollars(window.L.withTax(RO.itemTotal(f)))} incl. tax` : `not priced yet, about ${dollars(RO.findingPrice(f))} incl. tax`;
      const where = f.status === 'approved'
        ? `<span class="pend-ok">${ic('check', 'sm')} Approved by ${esc(ro.customer)}</span>`
        : `<button class="btn s p" data-a="ro-open" data-v="${ro.id}">Open Recommended Work ${ic('right', 'sm')}</button>`;
      return `<li><div><b>${esc(ro.customer)} · ${esc(ro.reg)}</b><span class="xs muted">Repair order ${ro.id}</span>
        <span class="sm">${esc(f.title)}${f.note ? `: ${esc(f.note.split('.')[0])}` : ''}</span>
        <span class="xs muted">${f.status === 'approved' ? 'Added to Repair Details' : `${SECTION[f.section]} · ${price}`}</span></div>${where}</li>`;
    }).join('');
    const n = m.items.length;
    return `<div class="ccard"><div class="bk-h">Waiting for approval</div>
      <div class="c-result">${n === 1 ? '1 recommended job is' : `${n} recommended jobs are`} waiting for the customer to approve</div>
      <ul class="pend">${rows}</ul>
      <div class="safe">${ic('lock', 'sm')}Opening it changes nothing. Get approval and order starts the call from there.</div></div>`;
  }

  function swapHtml(m) {
    const s = m.swap;
    const b = s.blocker;
    const [date, from] = s.moved.from;
    const altList = s.alternatives.map((a) => `${shortDay(a.date)} ${hhmm(a.from)} with ${a.res}`).join(', or ');
    const status = {
      pending: '',
      declined: 'Declined. Nothing changed, and nobody was contacted.',
      calling: `Approved. The AI agent is calling ${b.title}.`,
      done: `${b.title} agreed. Both appointments have moved.`,
      failed: `The swap didn't go ahead, so nothing moved.`,
    }[m.state];
    return `<div class="ccard swap ${m.state}"><div class="bk-h">Swap request</div>
      <div class="c-result">${esc(s.callerName)} would prefer ${esc(shortDay(date))} at ${hhmm(from)}</div>
      <div class="sm">Currently booked at ${hhmm(s.booked.from[1])} with ${esc(s.booked.res)}. ${hhmm(from)} is ${esc(b.customer)}'s ${esc(b.job.replace(/^./, (c) => c.toLowerCase()))} booking (${esc(b.l1.split(' - ')[0])}) with ${esc(b.res)}, ${hhmm(b.from[1])} to ${hhmm(b.to[1])}.</div>
      <div class="swap-moves"><b>If ${esc(b.title)} agrees</b><ul>
        <li>${esc(s.callerTitle)}: ${hhmm(s.booked.from[1])} → <b>${hhmm(from)}</b> with ${esc(s.moved.res)}, ${esc(s.moved.bay)}</li>
        <li>${esc(b.title)}: ${hhmm(b.from[1])} → ${esc(altList)}, whichever ${esc(b.title)} picks</li></ul></div>
      ${m.state === 'pending' && m.note ? `<div class="sm swap-st swap-again">${esc(m.note)}</div>` : ''}
      ${m.state === 'pending' ? `<div class="swap-dead">${ic('clock', 'sm')}<span>Reply needed by ${hhmm(s.deadline)} today · <b data-swap-left="${m.id}">${timeLeft(m)}</b> left</span></div>
      <div class="c-acts"><button class="btn s p" data-a="swap-approve" data-m="${m.id}">${ic('phone', 'sm')} Approve and call ${esc(b.title)}</button><button class="btn s" data-a="swap-preview" data-m="${m.id}">Preview on planner</button><button class="btn s" data-a="swap-decline" data-m="${m.id}">Decline</button></div>` : `<div class="sm swap-st">${esc(status)}</div>`}
      <div class="safe">${ic('lock', 'sm')}Nothing is sent until you approve, and nothing moves unless ${esc(b.title)} says yes.</div></div>`;
  }

  setInterval(() => {
    document.querySelectorAll('[data-swap-left]').forEach((el) => {
      const m = findMsg('swap', el.dataset.swapLeft);
      if (m) el.textContent = timeLeft(m);
    });
  }, 15000);

  function previewSwap(id) {
    const m = findMsg('swap', id);
    if (!m || m.state !== 'pending') return;
    const s = m.swap;
    window.Workshop.preview(window.Swap.previewPlan(s), `${s.callerTitle} is shown at ${hhmm(s.moved.from[1])}, and ${s.blocker.title}'s booking is marked. Nothing moves unless ${s.blocker.title} agrees.`);
    window.App.showPlanner();
  }

  function declineSwap(id) {
    const m = findMsg('swap', id);
    if (!m || m.state !== 'pending') return;
    m.state = 'declined';
    window.Workshop.clearPreview();
    paint();
  }

  /**
   * The advisor's approval: only now does the agent phone the other customer. In live mode,
   * when they're played by a real person, the agent really phones them (Live.callSwap);
   * otherwise the scripted call plays.
   */
  async function approveSwap(id, opts) {
    const m = findMsg('swap', id);
    if (!m || m.state !== 'pending' || S.busy || S.agent) return null;
    m.state = 'calling';
    m.note = null;
    window.Workshop.clearPreview();
    paint();
    if (window.Live && window.Live.callsOut(m.swap)) return window.Live.callSwap(m.swap);
    return window.Call.startOutbound(m.swap, opts);
  }

  /** A swap call nobody took, or that was reset: the request waits again, saying why. */
  function swapUnanswered(swap, why) {
    const m = S.messages.find((x) => x.kind === 'swap' && x.swap === swap);
    if (!m) return;
    m.state = 'pending';
    m.note = `${why} Nothing changed, so you can approve it again.`;
    paint();
  }

  /** The outbound call reports back when it ends; a restarted call reports when its replay ends. */
  function swapFinished(swap, done) {
    const m = S.messages.find((x) => x.kind === 'swap' && x.swap === swap);
    if (!m) return;
    m.state = done ? 'done' : 'failed';
    paint();
  }

  /** The one-click parts order, after the customer's yes: repair order lines, parts and the return visit as one change. */
  async function applyApproval(plan, ro, f, slot) {
    const [appt] = plan.changes;
    const when = `${shortDay(slot.date)} ${hhmm(slot.from)}`;
    S.plan = Object.assign(plan, {
      byAgent: S.agent ? S.agent.name : null,
      items: [
        { on: true, changes: plan.roChanges, doing: `Adding the brakes to repair order ${ro.id}`, logText: `${f.title} added to repair order ${ro.id} as approved work` },
        ...plan.partChanges.map((c) => ({ on: true, changes: [c], doing: window.Parts.describe(c).replace(/^(\w+)/, (w) => ({ Hold: 'Holding', Request: 'Requesting', Order: 'Ordering' }[w] || w)), logText: window.Parts.describe(c) })),
        { on: true, changes: [appt], doing: `Booking the return visit with ${slot.tech.split(/\s+/)[0]}`, logText: `${ro.reg} booked with ${slot.tech}, ${when}, ${slot.bay}` },
      ],
      doneText: 'The return visit is highlighted on the planner, and the work is on the repair order.',
    });
    await applyPlan();
    return true;
  }

  /** Applies both moves as one change with one undo, after the customer said yes on the call. */
  async function applySwap(swap, choice) {
    const plan = window.Swap.swapPlan(swap, choice);
    if (!plan) return false;
    const a = swap.alternatives[choice];
    const b = swap.blocker;
    const [move1, move2] = plan.changes;
    S.plan = Object.assign(plan, {
      byAgent: S.agent ? S.agent.name : null,
      items: [
        { on: true, changes: [move1], doing: `Moving ${b.title} to ${shortDay(a.date)} ${hhmm(a.from)}`, logText: `${b.customer} moved to ${shortDay(a.date)} ${hhmm(a.from)} with ${a.res}, ${a.bay}` },
        { on: true, changes: [move2], doing: `Moving ${swap.callerTitle} to ${shortDay(swap.moved.from[0])} ${hhmm(swap.moved.from[1])}`, logText: `${swap.callerName} moved to ${shortDay(swap.moved.from[0])} ${hhmm(swap.moved.from[1])} with ${swap.moved.res}, ${swap.moved.bay}` },
      ],
      doneText: 'Both moved appointments are highlighted on the planner.',
    });
    await applyPlan();
    return true;
  }

  function notifyCustomer(name, text) {
    stick = true;
    S.messages.push({ role: 'a', text: `Message sent to ${name}: “${text}”` });
    paint(true);
  }

  /** Clears the conversation for a restarted call, without changing the main area. */
  function resetForCall() { truncate(0); }

  /** Removes messages added since `count`, e.g. one call's, leaving earlier conversation alone. */
  function truncate(count) {
    window.Workshop.clearPreview();
    S.messages = S.messages.slice(0, count);
    S.plan = null;
    S.agent = null;
    S.busy = false;
    stick = true;
    recall = 0;
    paint('instant');
  }

  function forwardNarrative() {
    const c = window.Workshop.capacity();
    return { title: `${c.unallocated} jobs are unallocated, ${c.unallocatedToday} of them due today.`, detail: `${c.absentToday.length} technicians are away today.` };
  }

  /** Filter-row changes rebuild the dashboard without adding to the chat. */
  function applyFilter(name, value) {
    if (!S.state) return;
    const s = Object.assign({}, S.state);
    if (name === 'range') s.range = Intent.PRESETS[value]();
    if (name === 'branch') s.branch = value === '' ? null : Number(value);
    if (name === 'compare') s.compare = value;
    if (name === 'clear') { s.tech = null; s.type = null; s.make = null; s.advisor = null; }
    const empty = !AS.summary(Intent.filterOf(s)).jobs;
    if (empty) { window.App.toast('No job cards match those filters'); window.App.refresh(); return; }
    S.state = s;
    S.resultSeq = 0;
    window.App.showDashboard(s, Intent.buildSpec(s), 'instant');
    paint();
  }

  function reopen(seq) {
    const m = S.messages.find((x) => x.seq === Number(seq));
    if (!m) return;
    S.state = m.state;
    S.resultSeq = m.seq;
    window.App.showDashboard(m.state, Intent.buildSpec(m.state), 'instant', m.seq);
    paint();
  }

  function setContext() {
    const el = document.getElementById('chat-ctx');
    if (el) el.textContent = contextLabel();
    const q = document.getElementById('chat-q');
    if (q) q.placeholder = placeholderText();
    paint();
  }

  return { setMode, mode: () => S.mode, send, setOpen, newChat, jump, toggleSteps, isOpen: () => S.open, applyFilter, reopen, setContext, state: () => S.state, plan: () => S.plan, planChanged, applyPlan, undoPlan, formInput, bookingType, nextStep, toggleExtra, toggleMore, extrasMileage, findTechnician, book, previewBooking,
    agentBegin, agentEnd, agentStartBooking, setExtras, bookingInfo, bookingDays, callSummary, resetForCall, busy: () => S.busy,
    swapRequest, previewSwap, declineSwap, approveSwap, applySwap, notifyCustomer, swaps: () => S.messages.filter((m) => m.kind === 'swap'),
    swapFinished, swapUnanswered, applyApproval, truncate, messageCount: () => S.messages.length,
    referAcquisition, dismissAcquisition, toggleAcquisition, acquisitions: () => S.messages.filter((m) => m.kind === 'acquisition') };
})();
