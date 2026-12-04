/*
 * The live agent's tools, run in the tab. Each is one decision the caller makes, built on
 * the same steps the scripted calls use (Call.TOOLS), so the room sees the copilot fill in
 * the booking and the planner change just as in the scripts.
 *
 * The switchboard relays each MCP tool call here (js/live.js, request "tool"), and the
 * result goes back to the agent as the tool's answer. So results are ready to say: prices
 * as "$1,234", times as "8 AM", days as "on Friday". A tool that can't run throws, and its
 * message is what the agent reads: short, and saying what to do instead.
 *
 * Guardrails live here, not in the agent's prompt:
 *   - each call only has its own tools: an incoming call can't move someone's booking
 *   - a tool called out of turn says what's needed first, and changes nothing
 *   - only the five job types, and only days the booking form offers (about two weeks)
 *   - anything that changes the schedule happens once, however often it's called
 */
window.LiveTools = (function () {
  'use strict';

  const AS = window.AS;
  const W = () => window.Call.words;
  const snap = () => window.Workshop.snapshot();
  const norm = (s) => String(s || '').toUpperCase().replace(/\s+/g, '');
  const digits = (s) => String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

  /** A tool that can't run. Its message goes back to the agent, which says something sensible. */
  class ToolError extends Error {}
  const fail = (message) => { throw new ToolError(message); };

  /* ---------- reading what the agent passed ---------- */

  /** "Friday, November 6", for the agent to confirm the day back. */
  const dateWords = (iso) => window.L.dateLong(iso).replace(/, \d{4}$/, '');
  const dayWords = (iso) => W().dayOf(iso).replace(/^on /, '');

  /**
   * A day the booking form offers: a date (2026-11-06), "today", "tomorrow", a weekday,
   * which means the next one, or a day of the month ("the 12th", "Thursday, November 12").
   * The form offers 12 working days, so about two weeks.
   */
  function whichDay(day) {
    const s = snap();
    const days = window.Copilot.bookingDays(s).map((d) => d.date);
    const text = String(day || '').trim().toLowerCase();
    let date = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) date = text;
    else if (text === 'today') date = s.today;
    else if (text === 'tomorrow') date = AS.toIso(AS.toN(s.today) + 1);
    else {
      const wd = WEEKDAYS.findIndex((w) => text.includes(w));
      // A day of the month ("the 12th", "Thursday, November 12") is exact, so it wins over the
      // weekday. Two weeks of bookable days never have the same one twice. A bare number isn't
      // one: in "Friday at 9" it's the time.
      const dom = /\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+|the\s+)(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\b/.exec(text);
      if (dom) {
        date = days.find((d) => Number(d.slice(8)) === Number(dom[1] || dom[2])) || null;
        if (date && wd >= 0 && AS.dateOf(AS.toN(date)).getUTCDay() !== wd) {
          fail(`${dateWords(date)} isn't a ${WEEKDAYS[wd].replace(/^./, (c) => c.toUpperCase())}. Ask which day they meant.`);
        }
      } else if (wd >= 0) date = days.find((d) => d !== s.today && AS.dateOf(AS.toN(d)).getUTCDay() === wd) || null;
    }
    if (!date || !days.includes(date)) {
      fail(`We can book from today, ${dateWords(days[0])}, to ${dateWords(days[days.length - 1])}, and we're closed on Sundays. Ask for a day in that range, and pass it as a date like ${days[1]}.`);
    }
    return date;
  }

  /**
   * A time the booking form offers: a start hour from 8 AM to 5 PM, "morning", "afternoon"
   * or "as soon as possible". hour is set only for an exact time, which is all a swap can free.
   */
  function whichTime(time) {
    const text = String(time || '').trim().toLowerCase();
    if (!text || /soon|any|whenever|earliest available/.test(text)) return { window: 'asap', hour: null, words: 'as soon as possible' };
    if (/first thing|opening|when you open/.test(text)) return { window: '8', hour: 8, words: W().spokenTime(8) };
    if (/morning/.test(text)) return { window: 'morning', hour: null, words: 'in the morning' };
    if (/afternoon/.test(text)) return { window: 'afternoon', hour: null, words: 'in the afternoon' };
    let hour = null;
    if (/noon|midday/.test(text)) hour = 12;
    const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/.exec(text);
    if (m) {
      hour = Number(m[1]);
      if (m[3] === 'p' && hour < 12) hour += 12;
      if (m[3] === 'a' && hour === 12) hour = 0;
      if (!m[3] && hour < 7) hour += 12; // "2" on a service desk means 2 PM.
    }
    if (hour == null) fail(`I couldn't read "${time}" as a time. Pass a time like 8 AM or 2 PM, or "morning", "afternoon" or "as soon as possible".`);
    if (hour < 8 || hour > 17) fail('Jobs start between 8 AM and 5 PM. Ask for a time in that range.');
    return { window: String(hour), hour, words: W().spokenTime(hour) };
  }

  function jobType(name) {
    const type = window.Matching.TYPES.find((t) => t.id.toLowerCase() === String(name || '').trim().toLowerCase());
    if (!type) fail(`We can book ${window.Matching.TYPES.map((t) => t.id.toLowerCase()).join(', ')}. "${name}" isn't one of them, so offer to have the service team call back about it.`);
    return type;
  }

  /* ---------- the order of each call ---------- */

  /**
   * Whether a tool can run yet: null if it can, or a short message saying what has to
   * happen first. The agent reads the message and does that, so it names the tool to call.
   * Nothing changes when it returns a message.
   *   ctx.customer      set by find_customer or add_customer
   *   ctx.id            set by start_booking: the booking form is filled in
   *   ctx.main          set by find_slot: a technician and time were found (null if none)
   *   ctx.booked        set by confirm_booking
   *   ctx.optionsShown  set by get_swap_options
   *   ctx.findingShown  set by get_finding
   *   ctx.slot          set by find_return_slot
   */
  function needsFirst(ctx, tool, args) {
    switch (tool) {
      // The swap call: the customer hears the options before they choose one.
      case 'answer_swap':
        return ctx.optionsShown ? null : 'Call get_swap_options first, and read the options to the customer.';
      // The approval call: the customer hears what was found and the price before anything is booked.
      case 'find_return_slot':
        return ctx.findingShown ? null : 'Call get_finding first, and tell the customer what was found and what it costs.';
      case 'answer_finding':
        if (!ctx.findingShown) return 'Call get_finding first, and tell the customer what was found and what it costs.';
        return args.approve && !ctx.slot ? 'Call find_return_slot first, so the customer agrees to a time for the work.' : null;
      // The incoming call: who it is, then the booking, then a time, then the yes.
      case 'start_booking':
      case 'find_slot':
      case 'confirm_booking':
        if (!ctx.customer) return WHO_FIRST;
        if (tool === 'start_booking') return null;
        if (!ctx.id) return 'Call start_booking first, with the job type, the day and the time the caller would like.';
        if (tool === 'find_slot' || ctx.main) return null;
        // find_slot leaves main undefined until it runs, and null if nobody was free.
        return ctx.main === null
          ? 'No time was found, so there is nothing to book. Call start_booking again with another day, or say the service team will call back.'
          : 'Call find_slot first, and read the time back to the caller before booking it.';
      default:
        return null;
    }
  }

  // Said the same way whichever tool came too early, so the agent always gets one clear next step.
  const WHO_FIRST = "Call find_customer first to see who's calling. If they aren't on file, ask for their name and their car's plate, make and model, and call add_customer.";

  /* ---------- showing each step in the transcript ---------- */

  /** An action marker while a step runs, then what happened. note(result) words it. */
  async function shown(h, tool, working, fn, note) {
    const marker = h.action(tool, working);
    try {
      const result = await fn();
      h.done(marker, note(result));
      return result;
    } catch (err) {
      h.done(marker, `${working} didn't work`);
      throw err;
    }
  }

  const hhmm = (h) => window.Optimiser.rules.hhmm(h);
  const short = (iso) => window.Matching.dayShort(iso);
  const inStock = (item) => item.parts.every((p) => p.source === 'shelf');

  /** What happens to the parts, said simply. */
  function partsWords(changes) {
    if (!changes || !changes.length) return null;
    return changes.some((c) => c.kind !== 'hold') ? 'Some parts are held from stock and the rest are ordered to arrive in time.' : 'The parts are held from stock.';
  }

  /* ---------- the tools ---------- */

  const TOOLS = {
    /* ----- incoming: the service line ----- */

    find_customer: {
      kind: 'inbound',
      async run(h, ctx) {
        const c = h.caller;
        return shown(h, 'find_customer', 'Looking up the caller', async () => {
          if (c.unknown) return { found: false, next: "This number isn't on file. Ask for their name and their car's plate, make and model, then call add_customer." };
          const car = c.car;
          ctx.customer = { name: c.name, title: c.title, phone: c.phone, shownPhone: c.shownPhone, car };
          const s = snap();
          const upcoming = s.cards
            .filter((x) => x.phone && digits(x.phone) === digits(c.phone) && x.from[0] >= s.today)
            .map((x) => ({ day: dayWords(x.from[0]), time: W().spokenTime(x.from[1]), job: (x.job || x.l2.split(' - ')[1] || x.l2).toLowerCase() }));
          return {
            found: true, name: c.name, call_them: c.spoken || c.title,
            cars: car ? [{ plate: car.reg, make: car.make, model: car.model, year: car.modelYear }] : [],
            upcoming_bookings: upcoming,
          };
        }, (r) => (r.found ? `Agent found ${c.name} · ${r.cars.map((x) => x.plate).join(', ')}${r.upcoming_bookings.length ? ` · ${r.upcoming_bookings.length} upcoming` : ''}` : 'Agent found no customer for this number'));
      },
    },

    add_customer: {
      kind: 'inbound',
      async run(h, ctx, { name, plate, make, model, year }) {
        if (!h.caller.unknown) fail(`${h.caller.title} is already a customer. Call find_customer instead.`);
        const missing = [['name', name], ['plate', plate], ['make', make], ['model', model]].filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
        if (missing.length) fail(`Ask the caller for their ${missing.join(' and ')}, then call add_customer again.`);
        return shown(h, 'add_customer', 'Adding the new customer', async () => {
          const car = { reg: String(plate).trim().toUpperCase(), make: String(make).trim(), model: String(model).trim(), modelYear: year ? String(year) : '', history: false };
          h.rename(String(name).trim());
          ctx.customer = { name: h.caller.name, title: h.caller.title, phone: h.caller.phone, shownPhone: h.caller.shownPhone, car, isNew: true };
          return { added: true, name: h.caller.name, car: [car.modelYear, car.make, car.model].filter(Boolean).join(' '), note: "We have no service history for this car, so there won't be extras to offer." };
        }, () => `Agent added ${h.caller.name} · ${plate.toUpperCase()}`);
      },
    },

    start_booking: {
      kind: 'inbound',
      async run(h, ctx, { job_type, day, preferred_time }) {
        if (ctx.booked) fail('This call already has a booking. Tell the caller it is confirmed, or offer to have the service team call back about another one.');
        const type = jobType(job_type);
        const date = whichDay(day);
        const time = whichTime(preferred_time);
        const c = ctx.customer;
        // Starting again, say to change the day, leaves the earlier form where it is and fills in a new one.
        Object.assign(ctx, { main: undefined, chosen: [], offer: [], parts: [], gotPreferred: false, canSwap: false, swap: null, wantHour: time.hour });
        const details = {
          customer: c.name, phone: c.shownPhone || c.phone, reg: c.car.reg, vehicle: `${c.car.make} ${c.car.model}`,
          type: type.id, date, window: time.window, dayName: window.L.weekday(date),
        };
        return shown(h, 'start_booking', 'Filling in the booking and checking the car', async () => {
          await window.Call.TOOLS.start_booking(ctx, details);
          await window.Call.TOOLS.show_extras(ctx);
          const history = !!(ctx.extras && ctx.extras.car);
          return {
            job: type.id, day: dateWords(date), preferred_time: time.words,
            extras_worth_offering: ctx.offer.map((i) => ({
              id: i.id, name: i.name, why: W().spoken(i), price_with_tax: W().dollars(i.price),
              parts: inStock(i) ? 'in stock' : `arriving ${window.L.weekday(i.parts.map((p) => p.arrives).filter(Boolean).sort().pop())}`,
            })),
            all_extras_with_tax: ctx.offer.length ? W().total(ctx.offer) : null,
            note: !history ? "There's no service history for this car, so there's nothing extra to offer. Call find_slot with no extras."
              : ctx.offer.length ? 'Offer these, and pass the ids the caller agrees to, if any, to find_slot.' : "Nothing extra is due on this car, so it's just the job. Call find_slot with no extras.",
          };
        }, (r) => `Agent filled in a ${type.id.toLowerCase()} booking for ${short(date)}, ${time.words} · ${r.extras_worth_offering.length} worth offering`);
      },
    },

    find_slot: {
      kind: 'inbound',
      async run(h, ctx, { accepted_extras }) {
        if (ctx.main !== undefined) fail('A time is already found for this booking. Call confirm_booking if the caller agrees, or start_booking again to change the day, time or extras.');
        const items = (ctx.extras && ctx.extras.items) || [];
        const wanted = [].concat(accepted_extras || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
        const ids = wanted.map((w) => (items.find((i) => i.id === w || i.name.toLowerCase() === w) || {}).id);
        if (ids.some((id) => !id)) fail(`Pass extras by their ids: ${items.map((i) => i.id).join(', ') || 'none for this car'}.`);
        return shown(h, 'find_slot', 'Finding a technician', async () => {
          await window.Call.TOOLS.choose_extras(ctx, ids);
          const m = await window.Call.TOOLS.find_technician(ctx);
          if (!m) return { found: false, next: "Nobody is free for that in the next two weeks. Apologize, and say the service team will call back." };
          return {
            found: true, technician: W().first(m.tech), day: dateWords(m.date), time: W().spokenTime(m.from),
            hours: W().hoursWords(Math.round((m.to - m.from) * 2) / 2), ready_by: W().spokenTime(m.to),
            preferred_time_free: ctx.wantHour == null ? null : ctx.gotPreferred,
            swap_possible: ctx.canSwap,
            extras: ctx.chosen.map((i) => i.name), extras_with_tax: ctx.chosen.length ? W().total(ctx.chosen) : null,
            parts: ctx.parts ? partsWords(ctx.parts) : 'A part for one of the extras can no longer get here in time. Call start_booking again without it.',
            next: ctx.canSwap ? `The time they asked for is taken, but another customer might move. Offer this time now, and ask if they'd like to be told if ${W().spokenTime(ctx.wantHour)} frees up.` : 'Read the time back, and call confirm_booking if they agree.',
          };
        }, (r) => (r.found ? `Agent found ${ctx.main.tech} · ${short(ctx.main.date)} ${hhmm(ctx.main.from)}${ctx.wantHour != null && !ctx.gotPreferred ? ` (${hhmm(ctx.wantHour)} is taken)` : ''}` : 'No technician free'));
      },
    },

    confirm_booking: {
      kind: 'inbound',
      async run(h, ctx, { log_preferred_time }) {
        const said = () => {
          const b = ctx.booked;
          return {
            booked: true, technician: W().first(b.tech), day: dateWords(b.date), time: W().spokenTime(b.from), ready_by: W().spokenTime(b.to),
            parts: partsWords(ctx.parts), preferred_time_logged: !!ctx.swap,
          };
        };
        // Booking twice would put the car on the planner twice, so a repeat just says what was booked.
        if (ctx.booked) return Object.assign(said(), { already_booked: true });
        return shown(h, 'confirm_booking', 'Booking and arranging the parts', async () => {
          await window.Call.TOOLS.book(ctx);
          if (!ctx.booked) return { booked: false, next: "That time has just been taken. Apologize, and say the service team will call back with another time." };
          if (log_preferred_time && ctx.canSwap) await window.Call.TOOLS.log_preference(ctx);
          return said();
        }, (r) => (r.booked ? `Agent booked the job${ctx.swap ? ` · logged ${hhmm(ctx.wantHour)} as preferred, for an advisor` : ''}` : "Agent couldn't book that time"));
      },
    },

    /* ----- outgoing: asking a customer to move ----- */

    get_swap_options: {
      kind: 'swap',
      async run(h, ctx) {
        const b = ctx.swap.blocker;
        return shown(h, 'get_swap_options', 'Checking the other times are still free', async () => {
          const alts = await window.Call.TOOLS.offer_alternatives(ctx);
          ctx.optionsShown = true;
          return {
            current_booking: { day: dateWords(b.from[0]), time: W().spokenTime(b.from[1]), job: String(b.job || 'service').toLowerCase() },
            options: alts.map((a, i) => ({ option: i + 1, day: dateWords(a.date), time: W().spokenTime(a.from), technician: W().first(a.res) })),
            next: alts.length ? "Explain another customer is hoping for their time, offer these, and say it's fine to stay as they are. Then call answer_swap."
              : "None of the other times are free any more. Apologize for the call; nothing changes. Call answer_swap with decline.",
          };
        }, (r) => (r.options.length ? `Agent checked ${r.options.map((o, i) => `${short(ctx.swap.alternatives[i].date)} ${hhmm(ctx.swap.alternatives[i].from)}`).join(' and ')} are still free` : 'No other time is free'));
      },
    },

    answer_swap: {
      kind: 'swap',
      async run(h, ctx, { option, decline }) {
        const result = () => (ctx.swapped
          ? { moved: true, day: dateWords(ctx.swap.alternatives[ctx.choice].date), time: W().spokenTime(ctx.swap.alternatives[ctx.choice].from), technician: W().first(ctx.swap.alternatives[ctx.choice].res) }
          : { moved: false, next: 'Nothing has changed. Thank them, and say their booking stays as it is.' });
        if (ctx.swapped !== undefined) return result();
        if (!decline && option == null) fail(`Pass the option the customer chose (${ctx.swap.alternatives.map((a, i) => i + 1).join(' or ')}), or decline: true if they'd rather keep their time.`);
        if (decline) {
          ctx.swapped = false;
          return shown(h, 'answer_swap', 'Noting the answer', async () => result(), () => `${h.caller.title} would rather keep their time · nothing moved`);
        }
        const n = Number(option);
        if (!Number.isInteger(n) || n < 1 || n > ctx.swap.alternatives.length) fail(`Pass option as ${ctx.swap.alternatives.map((a, i) => i + 1).join(' or ')}, or decline.`);
        return shown(h, 'answer_swap', 'Moving both appointments', async () => {
          await window.Call.TOOLS.apply_swap(ctx, n - 1);
          return result();
        }, (r) => (r.moved ? `Agent moved ${ctx.swap.blocker.title} to ${short(ctx.swap.alternatives[n - 1].date)} ${hhmm(ctx.swap.alternatives[n - 1].from)} and ${ctx.swap.callerTitle} to ${short(ctx.swap.moved.from[0])} ${hhmm(ctx.swap.moved.from[1])}` : "Agent couldn't make the swap, so nothing moved"));
      },
    },

    /* ----- outgoing: approval for recommended work ----- */

    get_finding: {
      kind: 'approval',
      async run(h, ctx) {
        const f = ctx.finding;
        return shown(h, 'get_finding', 'Pricing the work and checking the parts', async () => {
          await window.Call.TOOLS.price_work(ctx);
          // Priced, the item moves to Awaiting Approval, as the advisor would see it.
          if (window.App.view() === 'ro') window.App.showRo(ctx.ro.id, 'Recommended Work');
          await window.Call.TOOLS.check_parts(ctx);
          ctx.price = window.RepairOrders.findingPrice(f);
          ctx.findingShown = true;
          const firstDay = ctx.allShelf ? snap().today : window.Copilot.bookingDays(snap()).map((d) => d.date).find((d) => d > ctx.arrives);
          return {
            found: f.title, found_by: W().first(f.by), detail: f.note, price_with_tax: W().dollars(ctx.price),
            parts: ctx.sources.map((x) => ({ name: window.Parts.name(x.part), in_stock: x.source === 'shelf' })),
            parts_arrive: ctx.allShelf ? null : dateWords(ctx.arrives),
            can_do_today: ctx.allShelf,
            earliest_return_day: firstDay ? dateWords(firstDay) : null,
          };
        }, () => `Agent priced the work at ${W().dollars(ctx.price)} · parts ${ctx.allShelf ? 'on the shelf' : `arrive ${window.L.weekday(ctx.arrives)}`}`);
      },
    },

    find_return_slot: {
      kind: 'approval',
      async run(h, ctx, { day, time_of_day }) {
        if (ctx.applied || ctx.declined) fail('The customer has already answered. Thank them and say goodbye.');
        const date = whichDay(day);
        if (!ctx.allShelf && date <= ctx.arrives) fail(`The parts arrive ${dateWords(ctx.arrives)}, so the work can be done from the next working day. Ask for a day after that.`);
        const time = whichTime(time_of_day || 'morning');
        Object.assign(ctx, { returnDate: date, returnWindow: time.hour != null ? time.hour : time.window });
        return shown(h, 'find_return_slot', `Finding a time ${time.words}`, async () => {
          const s = await window.Call.TOOLS.find_return_slot(ctx);
          if (!s) return { found: false, next: 'Nobody is free then. Ask for another day or time.' };
          return { found: true, technician: W().first(s.tech), day: dateWords(s.date), time: W().spokenTime(s.from), takes: W().quarterHours(s.to - s.from), ready_by: W().spokenTime(s.to) };
        }, (r) => (r.found ? `Agent found ${ctx.slot.tech} · ${short(ctx.slot.date)} ${hhmm(ctx.slot.from)}` : `Nobody free ${short(date)} ${time.words}`));
      },
    },

    answer_finding: {
      kind: 'approval',
      async run(h, ctx, { approve }) {
        const ro = ctx.ro;
        const f = ctx.finding;
        if (ctx.applied) return { approved: true, already_done: true, day: dateWords(ctx.slot.date), time: W().spokenTime(ctx.slot.from) };
        if (ctx.declined) return { approved: false, already_done: true };
        if (!approve) {
          return shown(h, 'answer_finding', 'Noting that the work is declined', async () => {
            window.RepairOrders.apply([{ kind: 'decline', roId: ro.id, findingId: f.id, by: h.caller.name, on: snap().today }]);
            ctx.declined = true;
            if (window.App.view() === 'ro') window.App.showRo(ro.id, 'Recommended Work');
            return { approved: false, next: "It's noted in the car's history, and the team will raise it again next visit. Thank them, and remind them it should be done soon." };
          }, () => `Agent marked the ${f.title.toLowerCase()} declined · kept in the car's history`);
        }
        return shown(h, 'answer_finding', 'Adding the work, ordering the parts and booking the return visit', async () => {
          await window.Call.TOOLS.apply_approval(ctx);
          if (!ctx.applied) return { approved: false, next: "Something changed in the schedule, so nothing is booked. Apologize, and say the service team will call back." };
          return { approved: true, day: dateWords(ctx.slot.date), time: W().spokenTime(ctx.slot.from), text_after_the_call: true };
        }, (r) => (r.approved ? `Agent added the work to repair order ${ro.id}, ordered the parts and booked ${short(ctx.slot.date)} ${hhmm(ctx.slot.from)} with ${ctx.slot.tech}` : "Agent couldn't complete the order, so nothing changed"));
      },
    },
  };

  /* ---------- running one ---------- */

  // One tool at a time on each call, in the order they arrive: the copilot does one thing at a time.
  const queues = new WeakMap();

  /**
   * Runs a tool on a live call (a Call.startLive handle). Resolves with what to say, or
   * rejects with a ToolError the agent should read.
   */
  function run(h, name, args) {
    const tool = TOOLS[name];
    if (!tool) return Promise.reject(new ToolError(`There's no tool called ${name}.`));
    const go = async () => {
      if (!h || !h.on()) fail('That call is over.');
      const ctx = h.ctx;
      if (tool.kind !== ctx.kind || (ctx.kind === 'swap' && !ctx.swap) || (ctx.kind === 'approval' && !ctx.finding)) {
        fail(`${name} isn't for this call. Use only this call's tools.`);
      }
      const a = args || {};
      const needs = needsFirst(ctx, name, a);
      if (needs) fail(needs);
      return tool.run(h, ctx, a);
    };
    const next = (queues.get(h) || Promise.resolve()).catch(() => {}).then(go);
    queues.set(h, next);
    return next;
  }

  return { run, names: (kind) => Object.keys(TOOLS).filter((n) => !kind || TOOLS[n].kind === kind), ToolError, whichDay, whichTime };
})();
