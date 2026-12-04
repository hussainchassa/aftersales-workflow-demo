/*
 * A customer call handled by an AI agent, for the demo. The screens only listen to
 * call events (ringing, answered, line, action, ended), so they can't tell whether a
 * script or a live call is behind them. A script plays the call in real time; in live
 * mode, startLive() gives js/live.js a handle that emits the same events from a real call.
 *
 * The agent's tools drive the copilot's real booking flow, and what the agent says is
 * filled from what those tools return, so the call never contradicts the screen.
 */
window.Call = (function () {
  'use strict';

  const AS = window.AS;
  const R = () => window.Optimiser.rules;
  // Demo pacing, in milliseconds unless noted. Raise CPS to make the transcript type faster.
  const PACE = {
    liveCPS: 15, // A live agent line types out at about the speed it's spoken.
    liveHeard: 350, // A live caller's line arrives once they've finished, so it shows almost at once.
    CPS: 28, // Characters a second each line types out at. Natural speech is about 14; this is brisk for a demo.
    minLine: 500, // Shortest time any line takes.
    afterLine: 200, // Gap after a line before the next step.
    beforeCustomer: 450, // Pause while the customer "speaks up".
    beforeAgent: 250,
    afterAction: 250,
    ringIn: 2600, // How long an incoming call rings.
    ringOut: 2200, // How long an outgoing call rings.
  };

  /* ---------- events ---------- */

  const listeners = {};
  function on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }
  function emit(type, data) { [...(listeners[type] || []), ...(listeners['*'] || [])].forEach((fn) => fn(data, type)); }

  /* ---------- state ---------- */

  // mode: 'script' for a played call, 'live' for a real one.
  const S = {
    status: 'idle', mode: 'script', caller: null, entries: [], speaking: null, startedAt: 0, endedAt: 0,
    paused: false, pausedAt: 0, pausedTotal: 0, speed: 1, run: 0, snapshot: null, ctx: null,
  };

  const now = () => Date.now();
  function elapsed() {
    if (!S.startedAt) return 0;
    const end = S.endedAt || (S.paused ? S.pausedAt : now());
    return Math.max(0, end - S.startedAt - S.pausedTotal);
  }
  const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

  const CANCEL = { cancelled: true };
  /** Waits in small steps so pause, restart and speed all take effect promptly. */
  async function sleep(ms, run) {
    let left = ms / S.speed;
    while (left > 0) {
      if (run !== S.run) throw CANCEL;
      const step = Math.min(left, 80);
      await new Promise((r) => setTimeout(r, step));
      if (!S.paused) left -= step;
    }
    if (run !== S.run) throw CANCEL;
  }

  /* ---------- the agent's tools: the copilot's real booking flow ---------- */

  const C = () => window.Copilot;
  const needsOf = (items) => items.flatMap((i) => i.parts.map((p) => ({ part: p.part, qty: p.qty })));

  const TOOLS = {
    async start_booking(ctx, args) {
      // A live call types faster, so the tool replies while the caller is still listening.
      ctx.id = await C().agentStartBooking(args, S.mode === 'live' ? 25 : 45 / S.speed);
      ctx.details = args;
      return ctx.id;
    },
    async show_extras(ctx) {
      await C().nextStep(ctx.id);
      const ex = C().bookingInfo(ctx.id).extras;
      ctx.extras = ex ? ex.ex : null;
      ctx.offer = ctx.extras && ctx.extras.items ? ctx.extras.items.filter((i) => i.ticked) : [];
      return ctx.offer;
    },
    async choose_extras(ctx, ids) {
      C().setExtras(ctx.id, ids);
      ctx.chosen = (ctx.extras.items || []).filter((i) => ids.includes(i.id));
      return ctx.chosen;
    },
    async find_technician(ctx) {
      await C().findTechnician(ctx.id);
      const sug = C().bookingInfo(ctx.id).suggestion;
      ctx.main = sug && sug.result.main;
      ctx.parts = ctx.main && ctx.chosen.length ? window.Parts.plan(needsOf(ctx.chosen), ctx.main.date, window.Workshop.snapshot().today, 'call') : [];
      // Did the caller get the time they asked for? If not, could a swap free it? Only an
      // exact hour can be swapped for; "morning" or "as soon as possible" has nothing to free.
      const m = ctx.main;
      const hour = ctx.wantHour != null;
      ctx.gotPreferred = !!m && hour && m.date === ctx.details.date && m.from === ctx.wantHour;
      ctx.canSwap = !!m && hour && !ctx.gotPreferred && !!window.Swap.findSwap({ date: ctx.details.date, hour: ctx.wantHour }, bookedCard(ctx, m), ctx.details.type);
      return ctx.main;
    },
    async book(ctx) {
      await C().book(ctx.id, 0);
      const sug = C().bookingInfo(ctx.id).suggestion;
      ctx.booked = sug && sug.booked === 0 ? ctx.main : null;
      return ctx.booked;
    },
    /** Records the caller's first choice as a swap request for an advisor. Nobody is contacted yet. */
    async log_preference(ctx) {
      ctx.swap = window.Swap.findSwap({ date: ctx.details.date, hour: ctx.wantHour }, bookedCard(ctx, ctx.booked), ctx.details.type);
      return ctx.swap;
    },
    /** On the outbound call: keeps only the alternatives the schedule still allows. */
    async offer_alternatives(ctx) {
      ctx.swap.alternatives = ctx.swap.alternatives.filter((a, i) => window.Swap.swapPlan(ctx.swap, i));
      return ctx.swap.alternatives;
    },
    /** Applies both moves as one change, only after the customer has said yes. */
    async apply_swap(ctx, choice) {
      ctx.choice = choice;
      ctx.swapped = await C().applySwap(ctx.swap, choice);
      return ctx.swapped;
    },
    /* The one-click parts order (Ms. Shaw). */
    async price_work(ctx) {
      if (!ctx.finding.priced) window.RepairOrders.apply([{ kind: 'price', roId: ctx.ro.id, findingId: ctx.finding.id }]);
      return ctx.finding.priced;
    },
    async check_parts(ctx) {
      const today = snap().today;
      const far = AS.toIso(AS.toN(today) + 10);
      ctx.sources = ctx.finding.parts.map(([p, qty]) => Object.assign({ part: p, qty }, window.Parts.availability(p, qty, far, today)));
      ctx.arrives = ctx.sources.map((x) => x.arrives || x.earliest).sort().pop();
      ctx.allShelf = ctx.sources.every((x) => x.source === 'shelf');
      return ctx.sources;
    },
    /** Matching, for the day the customer asked for, after the parts can be in. */
    async find_return_slot(ctx) {
      const r = window.Matching.suggest({ type: ctx.finding.type, date: ctx.returnDate, window: ctx.returnWindow || 'morning', customer: ctx.ro.customer }, snap());
      ctx.slot = r && r.main;
      return ctx.slot;
    },
    /** On her yes: the work onto the repair order, the parts ordered and the return visit booked, as one change. */
    async apply_approval(ctx) {
      const s = ctx.slot;
      const ro = ctx.ro;
      const f = ctx.finding;
      const today = snap().today;
      ctx.partChanges = window.Parts.plan(f.parts.map(([part, qty]) => ({ part, qty })), s.date, today, `r${ro.id}`);
      if (!ctx.partChanges) return false;
      const plan = {
        changes: [{ kind: 'appointment', id: `r${ro.id}`, res: s.tech, bay: s.bay, from: [s.date, s.from], to: [s.date, s.to], hrs: s.to - s.from, l1: `${ro.reg} - ${ro.vehicle}`, l2: `${f.title} (recommended work) - ${ro.customer}` }],
        partChanges: ctx.partChanges,
        roChanges: [{ kind: 'approve', roId: ro.id, findingId: f.id, by: ro.customer, booking: { date: s.date, from: s.from, tech: s.tech }, arrives: ctx.arrives }],
      };
      ctx.applied = await C().applyApproval(plan, ro, f, s);
      return ctx.applied;
    },
    async notify_customer(ctx) {
      if (ctx.kind === 'approval') {
        ctx.notice = `Hi ${(window.Vehicles.lookupCaller(ctx.ro.phone) || {}).title || ctx.ro.customer}, you're scheduled ${dayOf(ctx.slot.date)} at ${spokenTime(ctx.slot.from)} for your front brakes. Your car is still ready today as planned.`;
        C().notifyCustomer(ctx.ro.customer, ctx.notice);
        return ctx.notice;
      }
      const s = ctx.swap;
      ctx.notice = `Good news, ${s.callerTitle}: we've moved you to ${dayOf(s.moved.from[0]).replace(/^on /, '')} at ${spokenTime(s.moved.from[1])}, with the same work and parts. See you then.`;
      C().notifyCustomer(s.callerName, ctx.notice);
      return ctx.notice;
    },
  };

  /**
   * Once a live call is over, what the scripts do in their last steps: the caller's preferred
   * time goes to an advisor, the swap request is marked, and the confirmation text is sent.
   */
  async function afterCall(ctx, caller) {
    if (ctx.kind === 'inbound' && ctx.swap) C().swapRequest(Object.assign(ctx.swap, { callerName: caller.name, callerTitle: caller.title }));
    if (ctx.kind === 'swap' && ctx.swap) {
      if (ctx.swapped) await TOOLS.notify_customer(ctx);
      C().swapFinished(ctx.swap, !!ctx.swapped);
    }
    if (ctx.kind === 'approval' && ctx.applied) await TOOLS.notify_customer(ctx);
  }

  /** The caller's booking as a planner card, for working out a swap. */
  const bookedCard = (ctx, m) => ({ id: `a${ctx.id}`, res: m.tech, bay: m.bay, from: [m.date, m.from], to: [m.date, m.to], hrs: m.to - m.from });

  /* ---------- what the agent says, filled from what the tools returned ---------- */

  const snap = () => window.Workshop.snapshot();
  const first = (name) => name.split(/\s+/)[0];
  const dollars = (v) => window.L.money(v);
  const total = (items) => dollars(items.reduce((a, i) => a + i.price, 0));
  const dayOf = (date) => { const w = window.Matching.dayWord(date, snap()); return w === 'today' || w === 'tomorrow' ? w : `on ${w}`; };
  const spokenTime = (h) => window.L.spokenTime(h);

  /** An item's reason, turned from the advisor's note into something said to the customer. */
  function spoken(item) {
    const reason = item.reason
      .replace(/, and you said not yet\.$/, ', and you said to leave it for now.')
      .replace(/\. (\w)/g, (_, c) => `, ${c.toLowerCase()}`)
      .replace(/^./, (c) => c.toLowerCase());
    return `the ${item.name.toLowerCase()}: ${reason}`;
  }

  const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];
  const hoursWords = (h) => (h % 1 ? `${Math.floor(h)} and a half hours` : `${h} hours`);
  /** 2.25 → "2 and a quarter hours", to the nearest quarter. */
  function quarterHours(h) {
    const q = Math.round(h * 4) / 4;
    const whole = Math.floor(q);
    const frac = { 0.25: ' and a quarter', 0.5: ' and a half', 0.75: ' and three quarters' }[q - whole] || '';
    return `${whole}${frac} hour${whole === 1 && !frac ? '' : 's'}`;
  }

  function offerLine(ctx) {
    const items = ctx.offer;
    if (!items.length) return "Everything's up to date on the car, so it's just the service.";
    const list = items.map((i, n) => `${n === 0 ? 'First, ' : n === items.length - 1 ? 'And ' : 'Then '}${spoken(i)}`).join(' ');
    const shelf = items.every((i) => i.parts.every((p) => p.source === 'shelf'));
    const parts = shelf ? 'We have the parts for all of them in stock.' : `We have most of the parts in stock, and the rest can be here before ${ctx.details.dayName}.`;
    return `While it's in, there ${items.length === 1 ? 'is one thing' : `are ${WORDS[items.length] || items.length} things`} worth doing. ${list} ${parts} Together they'd add ${total(items)} including tax. Would you like me to add ${items.length === 1 ? 'it' : 'them'}?`;
  }

  function slotLine(ctx) {
    const m = ctx.main;
    if (!m) return "I'm sorry, I can't find anyone free for that in the next two weeks. I'll ask the service team to call you back.";
    const hours = Math.round((m.to - m.from) * 2) / 2;
    const ordering = (ctx.parts || []).some((c) => c.kind !== 'hold');
    const parts = `I'll hold the parts we have in stock${ordering ? ' and arrange the rest to arrive before then' : ''}${ctx.chosen.length ? `, and the extras come to ${total(ctx.chosen)} including tax` : ''}.`;
    const ready = `With everything, it's about ${hoursWords(hours)}, so it should be ready by around ${spokenTime(m.to)}.`;
    if (ctx.gotPreferred) return `I can book you in with ${first(m.tech)} ${dayOf(m.date)} at ${spokenTime(m.from)}. ${ready} ${parts} Should I go ahead?`;
    const asked = spokenTime(ctx.wantHour);
    const earliest = `Unfortunately, ${asked} is already taken. The earliest I can do is ${spokenTime(m.from)} ${dayOf(m.date)}, with ${first(m.tech)}. ${ready} ${parts}`;
    if (ctx.canSwap) return `${earliest} I can book ${spokenTime(m.from)} for you now, and ask the team whether ${asked} can be freed up. If it can, we'll let you know. Should I book ${spokenTime(m.from)} for now?`;
    return `${earliest} Should I go ahead?`;
  }

  /* ---------- the script ---------- */

  function nextFriday(today) {
    let n = AS.toN(today) + 1;
    while (AS.dateOf(n).getUTCDay() !== 5) n++;
    return AS.toIso(n);
  }

  function script(caller) {
    const car = caller.car;
    const friday = nextFriday(snap().today);
    const details = { customer: caller.name, phone: caller.shownPhone || caller.phone, reg: car.reg, type: 'Major service', date: friday, window: '8', dayName: 'Friday' };
    S.ctx.details = details;
    S.ctx.wantHour = 8;
    return [
      { say: 'agent', text: `Thanks for calling ${window.L.HOME} service. Am I speaking with ${caller.title}?` },
      { say: 'customer', text: "Yes, that's me." },
      { say: 'agent', text: `Great. How can I help you today?` },
      { say: 'customer', text: `I'd like to schedule the ${car.make} for its service. Friday, first thing, around 8 if you can. I need it back by lunch.` },
      { say: 'agent', text: `No problem. Just to confirm, is that the ${car.make} ${car.model.split(' ')[0]} with the plate ${car.reg}?` },
      { say: 'customer', text: "That's the one." },
      { tool: 'start_booking', args: () => details, working: 'Filling in the booking', note: () => 'Agent filled in a major service booking for Friday from 8:00 AM' },
      { say: 'agent', text: "Thanks. It's due for its major service, so I'll schedule that. Give me a moment to check the car's history and what we have in stock." },
      { tool: 'show_extras', working: `Looking up ${car.reg}`, note: (ctx) => `Agent looked up ${car.reg} · checked the schedule, past inspections and parts · ${ctx.offer.length} worth offering` },
      { say: 'agent', text: offerLine },
      { say: 'customer', text: "Sure, let's get it all done while it's in." },
      { tool: 'choose_extras', args: (ctx) => ctx.offer.map((i) => i.id), working: 'Adding the extras', note: (ctx) => `Agent added ${ctx.chosen.map((i) => i.name.toLowerCase()).join(', ')}` },
      { say: 'agent', text: 'Great. Let me find the best technician for Friday at 8.' },
      { tool: 'find_technician', working: 'Finding a technician', note: (ctx) => (ctx.main ? `Agent found ${ctx.main.tech} · ${window.Matching.dayShort(ctx.main.date)} ${R().hhmm(ctx.main.from)}${ctx.gotPreferred ? '' : ' (8:00 AM is taken)'}` : 'No technician free') },
      { say: 'agent', text: slotLine },
      { say: 'customer', text: (ctx) => (ctx.gotPreferred ? "Yes please, that's perfect." : "Yes, book that for now, thanks. 8 would be much better if it opens up.") },
      { tool: 'book', when: (ctx) => !!ctx.main, working: 'Booking and arranging the parts', note: (ctx) => (ctx.booked ? 'Agent booked the job and arranged the parts' : "Agent couldn't book that slot") },
      { tool: 'log_preference', when: (ctx) => !!ctx.booked && ctx.canSwap, working: 'Logging the preferred time', note: (ctx) => (ctx.swap ? `Agent logged a preference for Fri 8:00 AM · an advisor will be asked about a swap with ${ctx.swap.blocker.customer}` : 'No swap possible for Fri 8:00 AM') },
      { say: 'agent', text: (ctx) => (ctx.booked ? `You're all set ${dayOf(ctx.booked.date)} at ${spokenTime(ctx.booked.from)} with ${first(ctx.booked.tech)}.${ctx.swap ? ` If ${spokenTime(ctx.wantHour)} frees up, we'll let you know right away.` : ''} Is there anything else I can help with?` : "I'm sorry, that slot has just gone. I'll ask the service team to call you back.") },
      { say: 'customer', text: "No, that's everything. Thanks so much." },
      { say: 'agent', text: (ctx) => `Thanks, ${caller.title}.${ctx.booked ? ` See you ${dayOf(ctx.booked.date).replace(/^on /, '')}.` : ''} Goodbye.` },
    ];
  }

  /** The outbound call: asking the customer in the way whether they'd move. Only the "yes" path exists. */
  function outboundScript(swap) {
    const b = swap.blocker;
    const car = window.Vehicles.lookup(b.l1.split(' - ')[0]);
    const carName = car ? `${car.make} ${car.model.split(' ')[0]}` : 'car';
    const when = (a) => `${dayOf(a.date).replace(/^on /, '')} at ${spokenTime(a.from)}`;
    const altWords = (alts) => alts.map(when).join(', or ');
    return [
      { say: 'agent', text: `Hi, is this ${b.title}? This is the AI assistant from ${window.L.HOME} service, calling about your ${carName} appointment.` },
      { say: 'customer', text: 'Yes, speaking.' },
      { tool: 'offer_alternatives', working: 'Checking the other times are still free', note: (ctx) => `Agent checked ${ctx.swap.alternatives.map((a) => `${window.Matching.dayShort(a.date)} ${R().hhmm(a.from)}`).join(' and ')} are still free` },
      { say: 'agent', text: (ctx) => `You're scheduled ${dayOf(b.from[0])} at ${spokenTime(b.from[1])} for your ${b.job.replace(/^./, (c) => c.toLowerCase())}. Another customer is hoping for that time, so I wanted to see if you'd be OK moving. I could do ${altWords(ctx.swap.alternatives)}. If not, that's totally fine and nothing changes.` },
      { say: 'customer', text: (ctx) => `Actually, ${when(ctx.swap.alternatives[0])} works better for me. Let's do that.` },
      { tool: 'apply_swap', args: () => 0, working: 'Moving both appointments', note: (ctx) => (ctx.swapped ? `Agent moved ${b.title} to ${window.Matching.dayShort(ctx.swap.alternatives[0].date)} ${R().hhmm(ctx.swap.alternatives[0].from)} and ${ctx.swap.callerTitle} to ${window.Matching.dayShort(ctx.swap.moved.from[0])} ${R().hhmm(ctx.swap.moved.from[1])}` : "Agent couldn't make the swap, so nothing moved") },
      { say: 'agent', text: (ctx) => (ctx.swapped ? `Done. You're now scheduled ${dayOf(ctx.swap.alternatives[0].date)} at ${spokenTime(ctx.swap.alternatives[0].from)} with ${first(ctx.swap.alternatives[0].res)}. Thank you, that really helps.` : "I'm sorry, the schedule just changed, so I'll leave your booking as it is. Thanks for your time.") },
      { say: 'customer', text: 'No problem. Bye.' },
      { say: 'agent', text: 'Thanks again. Goodbye.' },
      { tool: 'notify_customer', when: (ctx) => !!ctx.swapped, working: `Letting ${swap.callerTitle} know`, note: () => `Agent texted ${swap.callerTitle} the new time, ${R().hhmm(swap.moved.from[1])}` },
    ];
  }

  /** The one-click parts order: asking for approval of recommended work. Only the "yes" path exists. */
  function approvalScript(ro, f) {
    const car = window.Vehicles.lookup(ro.reg);
    const carName = car ? `${car.make} ${car.model.split(' ')[0]}` : 'car';
    const title = (window.Vehicles.lookupCaller(ro.phone) || {}).title || ro.customer;
    // She'd rather bring it back on Monday; the parts only need to be in by the working day before.
    let mon = AS.toN(snap().today) + 1;
    while (AS.dateOf(mon).getUTCDay() !== 1) mon++;
    S.ctx.returnDate = AS.toIso(mon);
    const weekday = (iso) => window.L.weekday(iso);
    return [
      { tool: 'price_work', working: 'Pricing the recommended work', note: (ctx) => `Agent priced the work: parts ${dollars(ctx.finding.priced.parts)} from the catalog, ${f.hours} h labor · moved to Awaiting Approval` },
      { say: 'agent', text: `Hi, is this ${title}? This is the AI assistant from ${window.L.HOME} service, calling about your ${carName}, which is in with us today.` },
      { say: 'customer', text: 'Yes, speaking. Is everything OK?' },
      { tool: 'check_parts', working: 'Checking the parts for the brakes', note: (ctx) => `Agent checked the parts: ${ctx.sources.map((x) => window.Parts.name(x.part).replace(/^./, (c) => c.toLowerCase())).join(' and ')} · ${ctx.allShelf ? 'on the shelf' : `none in stock, supplier delivers ${weekday(ctx.arrives)}`}` },
      { say: 'agent', text: (ctx) => `The service is going fine. While it was up on the lift, ${first(f.by)} found your front brake pads and rotors are worn down to 2 millimeters, so they need to be replaced soon. It comes to ${dollars(ctx.price)} including tax. ${ctx.allShelf ? 'We have the parts here.' : `We don't have those parts for your car in stock, so the supplier would deliver them on ${weekday(ctx.arrives)}, which means we can't do it today.`} Would you like us to go ahead, and could you bring the car back for it?` },
      { say: 'customer', text: "Oh, OK. Yes, go ahead. I can't leave the car, though. Could I bring it back Monday morning?" },
      { tool: 'find_return_slot', args: () => null, working: 'Finding a time on Monday morning', note: (ctx) => (ctx.slot ? `Agent found ${ctx.slot.tech} · ${window.Matching.dayShort(ctx.slot.date)} ${R().hhmm(ctx.slot.from)}` : 'Nobody free on Monday morning') },
      { say: 'agent', text: (ctx) => (ctx.slot ? `Monday morning works. I can get you in at ${spokenTime(ctx.slot.from)} with ${first(ctx.slot.tech)}. It takes about ${quarterHours(ctx.slot.to - ctx.slot.from)}, so it should be ready by around ${spokenTime(ctx.slot.to)}. I'll order the parts now so they're here in time. Should I book that?` : "I'm sorry, Monday morning is full. I'll ask the service team to call you with another time.") },
      { say: 'customer', text: 'Yes please.' },
      { tool: 'apply_approval', when: (ctx) => !!ctx.slot, working: 'Adding the work, ordering the parts and booking Monday', note: (ctx) => (ctx.applied ? `Agent added the brakes to repair order ${ro.id} as approved work, ordered the parts and booked ${window.Matching.dayShort(ctx.slot.date)} ${R().hhmm(ctx.slot.from)} with ${ctx.slot.tech}` : "Agent couldn't complete the order, so nothing changed") },
      { say: 'agent', text: (ctx) => (ctx.applied ? `All done. Your car will be ready today as planned, and we'll see you on Monday at ${spokenTime(ctx.slot.from)}. I'll send you a text to confirm.` : "I'm sorry, something changed in the schedule, so I haven't booked it. The service team will call you back.") },
      { say: 'customer', text: 'Great, thank you. Bye.' },
      { say: 'agent', text: `Thanks, ${title}. Goodbye.` },
      { tool: 'notify_customer', when: (ctx) => !!ctx.applied, working: 'Sending a confirmation text', note: () => `Agent texted ${ro.customer} the Monday booking` },
    ];
  }

  /* ---------- the player ---------- */

  async function playLine(step, run) {
    const text = typeof step.text === 'function' ? step.text(S.ctx) : step.text;
    S.speaking = step.say;
    emit('speaking', { speaker: step.say });
    await sleep(step.say === 'customer' ? PACE.beforeCustomer : PACE.beforeAgent, run);
    const ms = Math.max(PACE.minLine, (text.length / PACE.CPS) * 1000);
    const entry = { kind: 'line', speaker: step.say, text, ms: ms / S.speed, at: elapsed() };
    S.entries.push(entry);
    S.speaking = null;
    emit('line', entry);
    await sleep(ms + PACE.afterLine, run);
  }

  async function playTool(step, run) {
    if (step.when && !step.when(S.ctx)) return;
    const entry = { kind: 'action', tool: step.tool, note: `${step.working}…`, done: false, at: elapsed() };
    S.entries.push(entry);
    emit('action', entry);
    const args = typeof step.args === 'function' ? step.args(S.ctx) : step.args;
    const result = await TOOLS[step.tool](S.ctx, args);
    if (run !== S.run) throw CANCEL;
    entry.done = true;
    entry.note = step.note ? step.note(S.ctx, result) : entry.note;
    emit('update', entry);
    await sleep(PACE.afterAction, run);
  }

  function summary() {
    const ctx = S.ctx;
    const lines = [`Call length ${clock(elapsed())}, handled by the AI agent`];
    if (ctx.kind === 'approval') {
      const sl = ctx.slot;
      if (ctx.applied) {
        lines.push(`${ctx.finding.title} approved: ${dollars(ctx.price)} incl. tax, added to repair order ${ctx.ro.id}`);
        (ctx.partChanges || []).forEach((c) => lines.push(window.Parts.describe(c)));
        lines.push(`Return visit ${window.Matching.dayShort(sl.date)} ${R().hhmm(sl.from)} with ${sl.tech}, ${sl.bay}`);
      }
      if (ctx.declined) lines.push(`${ctx.finding.title} declined, and kept in the car's history`);
      return { title: ctx.applied ? `${S.caller.title} approved the brakes. Return visit ${dayOf(sl.date)} at ${R().hhmm(sl.from)}.` : ctx.declined ? `${S.caller.title} declined the brakes for now.` : 'Nothing was changed.', lines };
    }
    if (S.direction === 'outbound') {
      const s = ctx.swap;
      const a = s.alternatives[ctx.choice || 0];
      if (ctx.swapped) {
        lines.push(`${s.blocker.customer} moved to ${window.Matching.dayShort(a.date)} ${R().hhmm(a.from)} with ${a.res}`);
        lines.push(`${s.callerName} moved to ${window.Matching.dayShort(s.moved.from[0])} ${R().hhmm(s.moved.from[1])} with ${s.moved.res}`);
        lines.push(`${s.callerTitle} was sent a message`);
      }
      return { title: ctx.swapped ? `${s.blocker.title} agreed to move. ${s.callerTitle} now has ${R().hhmm(s.moved.from[1])}.` : 'Nothing moved.', lines };
    }
    const b = ctx.booked;
    if (b) {
      lines.push(`${ctx.details.type}${ctx.chosen.length ? ` plus ${ctx.chosen.map((i) => i.name.toLowerCase()).join(', ')}` : ''}`);
      lines.push(`${b.tech}, ${window.Matching.dayShort(b.date)} ${R().hhmm(b.from)} to ${R().hhmm(b.to)}, ${b.bay}`);
      if (ctx.chosen.length) lines.push(`Extras ${total(ctx.chosen)} incl. tax`);
      (ctx.parts || []).forEach((c) => lines.push(window.Parts.describe(c)));
      if (ctx.swap) lines.push(`Preferred ${R().hhmm(ctx.wantHour)}: swap request waiting for an advisor`);
    }
    return { title: b ? `${S.caller.title} is scheduled ${dayOf(b.date)} at ${R().hhmm(b.from)}.` : `${S.caller.title} wasn't booked.`, lines };
  }

  /** Plays one call, inbound or outbound, through the same events and screens. */
  async function play(run, caller, direction, steps) {
    Object.assign(S, { status: 'ringing', mode: 'script', direction, entries: [], speaking: null, startedAt: 0, endedAt: 0, paused: false, pausedAt: 0, pausedTotal: 0, caller, endedAs: null });
    emit('ringing', caller);
    await sleep(direction === 'outbound' ? PACE.ringOut : PACE.ringIn, run);
    S.status = 'live';
    S.startedAt = now();
    emit('answered', caller);
    C().agentBegin(caller.name);
    for (const step of steps()) {
      if (step.say) await playLine(step, run);
      else if (step.tool) await playTool(step, run);
    }
    S.status = 'ended';
    S.endedAt = now();
    const sum = summary();
    C().agentEnd(`The AI agent finished the call with ${caller.name}.`);
    C().callSummary(sum.title, sum.lines);
    emit('ended', sum);
    return sum;
  }

  /**
   * Each call is a "story" Restart can replay: the schedule, parts and repair orders as they
   * were when it began, where its copilot messages start, and how to play it again. A live
   * call has nothing to replay, only onReset, to tell the switchboard.
   */
  function beginStory(replay, onReset) {
    S.story = { snapshot: window.Workshop.saveState(), mark: C().messageCount(), replay, onReset };
  }

  /** Runs a call, turning a crash into an ended call and a restart into a quiet stop. */
  async function guarded(fn) {
    try {
      return await fn();
    } catch (err) {
      if (err === CANCEL) return null;
      console.error(err);
      S.status = 'ended';
      S.endedAt = now();
      C().agentEnd('The call stopped because something went wrong.');
      emit('ended', { title: 'The call stopped', lines: [] });
      return null;
    }
  }

  /** After an advisor approves a swap request: the agent phones the customer in the way. */
  async function startOutbound(swap, opts) {
    if (S.status === 'ringing' || S.status === 'live') return null;
    const run = ++S.run;
    if (opts && opts.speed) S.speed = opts.speed;
    beginStory((o) => startOutbound(swap, o));
    S.ctx = { kind: 'swap', swap };
    const b = swap.blocker;
    const caller = Object.assign(window.Vehicles.lookupCaller(b.phone) || {}, { name: b.customer, title: b.title, phone: b.phone });
    return guarded(async () => {
      const sum = await play(run, caller, 'outbound', () => outboundScript(swap));
      C().swapFinished(swap, !!S.ctx.swapped);
      return sum;
    });
  }

  /** The one-click parts order: the agent phones the customer for approval of recommended work. */
  async function startApproval(roId, opts) {
    if (S.status === 'ringing' || S.status === 'live') return null;
    const ro = window.RepairOrders.get(roId);
    const finding = ro && ro.findings.find((f) => f.status === 'recommended');
    if (!finding) return null;
    const run = ++S.run;
    if (opts && opts.speed) S.speed = opts.speed;
    beginStory((o) => startApproval(roId, o));
    S.ctx = { kind: 'approval', ro, finding, price: window.RepairOrders.findingPrice(finding) };
    const known = window.Vehicles.lookupCaller(ro.phone) || {};
    const caller = Object.assign(known, { name: ro.customer, title: known.title || ro.customer, phone: ro.phone });
    return guarded(async () => {
      // The clicks the DMS makes you do by hand: parts and labor filled in, so the row moves to Awaiting Approval.
      await TOOLS.price_work(S.ctx);
      if (window.App.view() === 'ro') window.App.showRo(ro.id, 'Recommended Work');
      await sleep(1400, run);
      return play(run, caller, 'outbound', () => approvalScript(ro, finding));
    });
  }

  /**
   * A live call, driven by js/live.js from the switchboard's messages instead of a script.
   * Returns a handle, or null if a call is already on. Everything it does goes through the
   * same events as a played call, so the screens can't tell the difference.
   *   caller:    { name, title, phone, shownPhone?, car? }
   *   direction: 'inbound' or 'outbound'
   *   kind:      'inbound', 'swap' or 'approval': which tools the call can use, and its summary
   *   context:   what the call is about: { swap } for a swap call, { ro, finding, price } for an approval
   *   onReset:   called if the advisor presses Reset, with true if the call was still on
   *   via:       'phone' or 'dashboard': where the call is, for the footer
   *   endable:   the call view offers End call: the ElevenLabs dashboard never says when its
   *              call ends, and a phone call's end only arrives while it's being watched
   *   onHangUp:  called when the advisor presses End call, so a phone call hangs up too
   */
  function startLive({ caller, direction, kind, context, onReset, via, endable, onHangUp }) {
    if (S.status === 'ringing' || S.status === 'live') return null;
    const run = ++S.run;
    S.speed = 1;
    beginStory(null, onReset);
    S.ctx = Object.assign({ kind, chosen: [], offer: [] }, context);
    Object.assign(S, { status: 'ringing', mode: 'live', direction, entries: [], speaking: null, startedAt: 0, endedAt: 0, paused: false, pausedAt: 0, pausedTotal: 0, caller, via: via || null, endable: !!endable, endedAs: null });
    emit('ringing', caller);
    // A handle outlives its call: after a Reset or a newer call, it does nothing.
    const mine = () => run === S.run;
    const on = () => mine() && (S.status === 'ringing' || S.status === 'live');
    const handle = {
      ctx: S.ctx,
      caller,
      /** Still the call on screen, and not over. */
      on,
      /** A new caller gave their name: the call view and the summary use it from now on. */
      rename(name, title) {
        if (!mine()) return;
        Object.assign(caller, { name, title: title || name, unknown: false });
        emit('caller', caller);
      },
      answer() {
        if (!mine() || S.status !== 'ringing') return;
        S.status = 'live';
        S.startedAt = now();
        emit('answered', caller);
        C().agentBegin(caller.name);
      },
      /** A finished line from the call. The agent's types out at speaking pace. */
      line(speaker, text) {
        if (!on() || !text) return null;
        handle.answer();
        const ms = speaker === 'agent' ? Math.max(PACE.minLine, (text.length / PACE.liveCPS) * 1000) : PACE.liveHeard;
        const entry = { kind: 'line', speaker, text, ms, at: elapsed() };
        S.entries.push(entry);
        emit('line', entry);
        return entry;
      },
      /** A tool starting: "Finding a technician…". Returns the marker, for done(). */
      action(tool, working) {
        if (!on()) return null;
        handle.answer();
        const entry = { kind: 'action', tool, note: `${working}…`, done: false, at: elapsed() };
        S.entries.push(entry);
        emit('action', entry);
        return entry;
      },
      /** The tool finished: the marker shows what happened. */
      done(entry, note) {
        if (!mine() || !entry) return;
        entry.done = true;
        entry.note = note || entry.note;
        emit('update', entry);
      },
      /** The call ended, from either side. sum: { title, lines }, or the usual summary. */
      end(sum) {
        if (!on()) return;
        const answered = S.status === 'live';
        S.status = 'ended';
        S.endedAt = now();
        if (!answered) S.startedAt = S.endedAt;
        let s = sum;
        if (!s) {
          try { s = summary(); } catch (err) { s = { title: `The call with ${caller.name} ended.`, lines: [`Call length ${clock(elapsed())}, handled by the AI agent`] }; }
        }
        if (answered) {
          C().agentEnd(`The AI agent finished the call with ${caller.name}.`);
          C().callSummary(s.title, s.lines, true);
        }
        emit('ended', s);
        if (answered) afterCall(S.ctx, caller).catch((err) => console.error(err));
      },
      /**
       * Nobody took the call (no answer, busy, voicemail), or it couldn't be placed. Nothing
       * changes: no summary, no after-call steps, and a swap can be approved again.
       *   title: for the call's badge, e.g. 'No answer'
       *   why:   one sentence, e.g. "Mr. Hughes didn't answer."
       */
      unanswered(title, why) {
        if (!on()) return;
        // Voicemail detection can lag the agent's tools. If the swap went ahead, the call counts.
        if (S.ctx.swapped) { handle.end(); return; }
        const answered = S.status === 'live';
        S.status = 'ended';
        S.endedAt = now();
        if (!answered) S.startedAt = S.endedAt;
        S.endedAs = title;
        if (answered) C().agentEnd(`${why} The AI agent hung up.`);
        emit('ended', { title, lines: [why], noAnswer: true });
        if (S.ctx.kind === 'swap' && S.ctx.swap) C().swapUnanswered(S.ctx.swap, why);
      },
    };
    S.hangUp = endable ? () => {
      if (!on()) return;
      handle.end();
      if (onHangUp) onHangUp();
    } : null;
    return handle;
  }

  /** End call, on a call that offers it: ends it as if the caller hung up. */
  function hangUp() {
    if (S.mode === 'live' && S.endable && S.hangUp) S.hangUp();
  }

  /** Starts the simulated call. Resolves when it ends, or when it's restarted. */
  async function start(opts) {
    if (S.status === 'ringing' || S.status === 'live') return null;
    const run = ++S.run;
    S.speed = (opts && opts.speed) || 1;
    beginStory((o) => start(o));
    const caller = window.Vehicles.byRole('caller');
    S.ctx = { kind: 'inbound', chosen: [], offer: [] };
    return guarded(async () => {
      const sum = await play(run, caller, 'inbound', () => script(caller));
      // The caller's first choice goes to an advisor; nobody is contacted until they approve.
      if (S.ctx.swap) C().swapRequest(Object.assign(S.ctx.swap, { callerName: caller.name, callerTitle: caller.title }));
      return sum;
    });
  }

  function togglePause() {
    if (S.mode === 'live') return; // A real call can't be paused.
    if (S.status !== 'live' && S.status !== 'ringing') return;
    if (S.paused) { S.pausedTotal += now() - S.pausedAt; S.paused = false; } else { S.paused = true; S.pausedAt = now(); }
    emit('paused', S.paused);
  }

  /**
   * Replays the call on screen: puts the schedule, parts and repair orders back as they were
   * when it began, removes only this call's copilot messages, and plays it again.
   * A live call is Reset instead: the same, without the replay, and the switchboard is told
   * so it can end the call if it's still on.
   */
  async function restart() {
    if (!S.story) return start();
    const story = S.story;
    const wasOn = S.status === 'ringing' || S.status === 'live';
    S.run++;
    S.paused = false;
    for (let i = 0; i < 100 && C().busy(); i++) await new Promise((r) => setTimeout(r, 50));
    window.Workshop.restoreState(story.snapshot);
    C().truncate(story.mark);
    S.status = 'idle';
    if (!story.replay) {
      // ctx and hangUp hold the call's repair order and caller: a volunteer's name goes with them.
      Object.assign(S, { story: null, caller: null, ctx: null, hangUp: null, entries: [], speaking: null, startedAt: 0, endedAt: 0, endedAs: null });
      emit('reset');
      window.App.showPlanner();
      if (story.onReset) story.onReset(wasOn);
      return null;
    }
    emit('reset');
    window.App.showPlanner();
    return story.replay({ speed: S.speed });
  }

  return {
    on, emit, start, startOutbound, startApproval, startLive, hangUp, restart, togglePause, elapsed, clock,
    state: () => S, live: () => S.status === 'ringing' || S.status === 'live',
    // For js/live-tools.js: the same steps and wording the scripts use.
    TOOLS, words: { dayOf, spokenTime, first, spoken, hoursWords, quarterHours, dollars, total },
  };
})();
