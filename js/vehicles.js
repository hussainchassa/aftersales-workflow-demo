/*
 * Sample cars with mileage and service history, and a service schedule. All invented.
 * The schedule is sample guidance shaped for the demo, not real manufacturer data.
 * Seeded separately, so nothing here can shift a dashboard figure.
 */
window.Vehicles = (function () {
  'use strict';

  const AS = window.AS;

  // miles / months: interval, either of which makes it due. No interval: only ever
  // offered because an inspection flagged it. hrs: labor on top of the booked job.
  const ITEMS = {
    'oil-service': { name: 'Oil and filter', miles: 10000, months: 12, hrs: 0.5, parts: [['OIL-5QT', 1], ['FILTER-OIL', 1]] },
    'air-filter': { name: 'Air filter', miles: 30000, months: 48, hrs: 0.3, parts: [['FILTER-AIR', 1]] },
    'cabin-filter': { name: 'Cabin filter', miles: 15000, months: 12, hrs: 0.3, parts: [['FILTER-CABIN', 1]] },
    'brake-fluid': { name: 'Brake fluid change', months: 24, safety: true, hrs: 0.5, parts: [['FLUID-DOT4', 1]] },
    coolant: { name: 'Coolant replacement', miles: 100000, months: 96, hrs: 0.8, parts: [['COOLANT-1GAL', 1]] },
    'front-pads': { name: 'Front brake pads', safety: true, hrs: 1.0, parts: [['PAD-F', 1]] },
    'rear-rotors': { name: 'Rear brake rotors', safety: true, hrs: 1.4, parts: [['ROTOR-R', 1]] },
    battery: { name: 'Battery', hrs: 0.3, parts: [['BATT-48', 1]] },
    wipers: { name: 'Wiper blades', hrs: 0.1, parts: [['WIPER-SET', 1]] },
    'rear-tires': { name: 'Rear tires (2)', safety: true, hrs: 0.6, parts: [['TIRE-235-55R19', 2]] },
  };

  // What each bookable job already includes, so it's never sold again as an extra.
  const COVERS = {
    Brakes: ['front-pads', 'rear-rotors', 'brake-fluid'],
    Tires: ['rear-tires'],
    'Major service': ['oil-service', 'air-filter', 'cabin-filter'],
    Diesel: [],
    Diagnostics: [],
  };

  /* ---------- cars ---------- */

  // plate: make, model, in service (its year is the model year shown), miles a year,
  // visits [date, mileage], last done { item: [date, mileage] },
  // inspection flags [date, item, amber|red, note, turned down].
  // Mileages are US-typical and tuned so each story offers what it always has.
  const SCENARIO = {
    // The mockup: a major service on Friday with a lot worth raising.
    'LKW T47': {
      make: 'Jaguar', model: 'E-Pace P250', registered: '2020-03-01', mpy: 12000,
      visits: [['2023-04-20', 52000], ['2024-10-15', 71000], ['2026-05-12', 92000]],
      done: { 'brake-fluid': ['2024-10-15', 71000], 'cabin-filter': ['2026-05-12', 92000], 'oil-service': ['2026-05-12', 92000] },
      flags: [
        ['2026-05-12', 'front-pads', 'amber', 'Measured 4 mm', true],
        ['2026-05-12', 'battery', 'amber', 'Weak on the battery test', true],
        ['2026-05-12', 'wipers', 'amber', 'Smearing', true],
        ['2026-05-12', 'rear-tires', 'amber', 'Measured 4/32 in', true],
      ],
    },
    // Today, and everything worth offering is on the shelf.
    'QFT K70': {
      make: 'Audi', model: 'Q5 45 TFSI', registered: '2020-09-01', mpy: 9500,
      visits: [['2024-06-10', 48000], ['2025-11-20', 60000]],
      done: { 'brake-fluid': ['2024-06-10', 48000], 'cabin-filter': ['2025-11-20', 60000], 'air-filter': ['2025-11-20', 60000], 'oil-service': ['2025-11-20', 60000], coolant: ['2025-11-20', 60000] },
      flags: [['2025-11-20', 'wipers', 'amber', 'Smearing', true]],
    },
    // A pair that both want Orlando's one set of rear rotors. The diesel truck covers a lot of miles.
    'GNH D19': {
      make: 'Ford', model: 'F-250 6.7 Power Stroke', registered: '2019-03-01', mpy: 20000,
      visits: [['2026-08-14', 118000]],
      done: { 'brake-fluid': ['2026-08-14', 118000], 'cabin-filter': ['2026-08-14', 118000], 'air-filter': ['2026-08-14', 118000], 'oil-service': ['2026-08-14', 118000], coolant: ['2026-08-14', 118000] },
      flags: [['2026-08-14', 'rear-rotors', 'amber', 'Worn, with a lip on the edge', true]],
    },
    'WRN M69': {
      make: 'BMW', model: 'X3 xDrive30i', registered: '2019-09-01', mpy: 13500,
      visits: [['2026-07-02', 88000]],
      done: { 'brake-fluid': ['2026-07-02', 88000], 'cabin-filter': ['2026-07-02', 88000], 'air-filter': ['2026-07-02', 88000], 'oil-service': ['2026-07-02', 88000], coolant: ['2026-07-02', 88000] },
      flags: [['2026-07-02', 'rear-rotors', 'amber', 'Worn, with a lip on the edge', true]],
    },
    // Recently serviced, nothing to raise.
    'KYB L72': {
      make: 'Volkswagen', model: 'Tiguan 2.0T SE', registered: '2022-09-01', mpy: 12000,
      visits: [['2026-09-01', 46000]],
      done: Object.fromEntries(['brake-fluid', 'cabin-filter', 'air-filter', 'oil-service', 'coolant'].map((k) => [k, ['2026-09-01', 46000]])),
      flags: [],
    },
    // Mr. Okafor's car, booked in for Friday; the service line acquisition story. The used
    // car team is short of these, and its cosmetic marks are priced when working out an offer.
    // The Sportage Hybrid first went on sale in the US as a 2023 model.
    'KSV R23': {
      make: 'Kia', model: 'Sportage Hybrid EX', registered: '2023-03-01', mpy: 13500,
      visits: [['2023-11-03', 9000], ['2024-11-05', 22500], ['2025-11-06', 36000]],
      done: Object.fromEntries(['brake-fluid', 'cabin-filter', 'air-filter', 'oil-service', 'coolant'].map((k) => [k, ['2025-11-06', 36000]])),
      flags: [
        ['2025-11-06', 'front-pads', 'amber', 'Measured 4 mm', true],
        ['2025-11-06', 'wipers', 'amber', 'Smearing', true],
      ],
      // [date, note, repair price]: never offered as extras, only priced into an offer.
      cosmetic: [['2025-11-06', 'Curbed wheel, front left', 150], ['2025-11-06', 'Scuff on the rear bumper', 250]],
    },
    // Ms. Shaw's car, in today for a minor service; the one-click parts order story.
    'FDK L70': {
      make: 'Volvo', model: 'XC40 T5 Momentum', registered: '2020-09-01', mpy: 13000,
      visits: [['2025-11-02', 52000]],
      done: Object.fromEntries(['brake-fluid', 'cabin-filter', 'air-filter', 'oil-service', 'coolant'].map((k) => [k, ['2025-11-02', 52000]])),
      flags: [],
    },
  };

  // The other cars already in the planner, with plain made-up histories:
  // "plate - in service - make - model".
  const OTHERS = [
    'LKA X21 - 2021-03 - BMW - 3 Series', 'MAZ P68 - 2018-09 - Volkswagen - Jetta', 'BDL W22 - 2022-03 - Mercedes-benz - C Class', 'DEP F71 - 2021-09 - Audi - Q5',
    'PXR G18 - 2018-03 - Ford - Fusion', 'HFW J21 - 2021-03 - BMW - 2 Series', 'EOT V19 - 2019-03 - Mercedes-benz - A Class', 'LNC X70 - 2020-09 - Ford - Bronco Sport',
    'VKG H22 - 2022-03 - Audi - A3', 'RJZ O20 - 2020-03 - Jaguar - XF', 'NUD S68 - 2018-09 - Volkswagen - Jetta', 'SBP L71 - 2021-09 - BMW - 5 Series',
    'CTM V22 - 2022-03 - Mercedes-benz - GLC', 'FGY R69 - 2019-09 - Ford - Escape', 'OEN H21 - 2021-03 - Audi - A6', 'KER W70 - 2020-09 - Land Rover - Discovery Sport',
    'MWH K19 - 2019-03 - Volvo - XC60', 'GYN B21 - 2021-03 - Honda - CR-V', 'BNJ U77 - 2024-03 - Jaguar - F-Pace',
  ];

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function generate() {
    const rnd = mulberry32(6112026);
    const cars = {};
    OTHERS.forEach((line) => {
      const [reg, since, make, model] = line.split(' - ');
      const registered = `${since}-01`;
      const mpy = 10000 + Math.round(rnd() * 6) * 1000;
      const last = AS.toIso(AS.toN('2026-11-04') - 60 - Math.floor(rnd() * 240));
      const miles = Math.round((((AS.toN(last) - AS.toN(registered)) / 365) * mpy) / 100) * 100;
      const done = Object.fromEntries(['brake-fluid', 'cabin-filter', 'air-filter', 'oil-service', 'coolant'].map((k) => [k, [last, miles]]));
      const flags = rnd() < 0.4 ? [[last, ['wipers', 'front-pads', 'battery'][Math.floor(rnd() * 3)], 'amber', 'Flagged amber', true]] : [];
      cars[reg] = { make: make.replace('Mercedes-benz', 'Mercedes-Benz'), model, registered, mpy, visits: [[last, miles]], done, flags };
    });
    return Object.assign(cars, SCENARIO);
  }

  const CARS = generate();

  const norm = (reg) => String(reg || '').toUpperCase().replace(/\s+/g, '');

  /**
   * The car for a license plate, ignoring spaces and case, or null. modelYear is for
   * showing: a real person's car keeps its story car's dates, so the history still works.
   * Work turned down on one of its repair orders counts as a flag the customer said no to,
   * read fresh each time, so an undo or Reset takes it away again.
   */
  function lookup(reg) {
    const key = Object.keys(CARS).find((k) => norm(k) === norm(reg));
    if (!key) return null;
    const car = CARS[key];
    const declined = window.RepairOrders ? window.RepairOrders.declinedFor(key).filter((f) => f.item) : [];
    const flags = car.flags.concat(declined.map((f) => [f.declinedOn, f.item, f.severity, f.note.replace(/[,.].*$/, ''), true]));
    return Object.assign({ reg: key, modelYear: String(car.year || car.registered.slice(0, 4)) }, car, { flags });
  }

  /** Last recorded mileage plus average daily miles since, to the nearest 100. */
  function estimateMileage(car, date) {
    const [last, miles] = car.visits[car.visits.length - 1];
    const days = Math.max(0, AS.toN(date) - AS.toN(last));
    return Math.round((miles + (car.mpy / 365) * days) / 100) * 100;
  }

  // Customers the phone system can match a caller to. Invented, for the call demo.
  // 555-0100 to 555-0199 numbers are reserved for fiction, so none can ring a real person.
  // role: the part each plays in a call story, which a real person can take over in live mode.
  const CUSTOMERS = [
    { role: 'caller', name: 'Mr. R. Patel', title: 'Mr. Patel', phone: '(407) 555-0123', reg: 'LKW T47' },
    { role: 'swap', name: 'Ms. P. Hughes', title: 'Ms. Hughes', phone: '(407) 555-0145', reg: 'GYN B21' },
    { role: 'approval', name: 'Ms. K. Shaw', title: 'Ms. Shaw', phone: '(407) 555-0178', reg: 'FDK L70' },
    { name: 'Mr. D. Okafor', title: 'Mr. Okafor', phone: '(407) 555-0132', reg: 'KSV R23' },
  ];

  /** A phone number's digits, without the US country code, so +1 407… matches (407) …. */
  const digits = (s) => String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

  /** A number with only its last four digits showing, for the screen. */
  const masked = (s) => `(•••) •••-${digits(s).slice(-4)}`;

  /** The customer and their car for a caller's number, or null. */
  function lookupCaller(number) {
    const c = digits(number) && CUSTOMERS.find((x) => digits(x.phone) === digits(number));
    return c ? Object.assign({}, c, { car: lookup(c.reg) }) : null;
  }

  /** Whoever plays a story role ('caller', 'swap' or 'approval'), with their car. */
  function byRole(role) {
    const c = CUSTOMERS.find((x) => x.role === role);
    return c ? Object.assign({}, c, { car: lookup(c.reg) }) : null;
  }

  /**
   * Live mode: a real person takes over a story role. Their car gets the story car's
   * service history and due items, so the story plays the same; only the name, number,
   * plate, make, model and year change. On screen, their number shows its last four
   * digits only. person.spoken, if given, is how the agent says their title, spelled the
   * way it sounds. Returns who had the role before, so their planner cards can follow.
   */
  function castRole(role, person) {
    const c = CUSTOMERS.find((x) => x.role === role);
    if (!c || !person) return null;
    const before = { name: c.name, title: c.title, phone: c.phone, reg: c.reg };
    const car = person.car;
    const story = JSON.parse(JSON.stringify(CARS[c.reg]));
    CARS[car.plate] = Object.assign(story, { make: car.make, model: car.model, year: car.year || null, cast: true });
    Object.assign(c, { name: person.name, title: person.title, spoken: person.spoken || null, phone: person.phone, shownPhone: masked(person.phone), reg: car.plate });
    return before;
  }

  return { ITEMS, COVERS, lookup, lookupCaller, byRole, castRole, masked, estimateMileage, regs: () => Object.keys(CARS) };
})();
