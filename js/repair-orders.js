/*
 * Repair orders (job cards) for the Service app's Repair Order Progress and repair
 * order screens. Invented sample data. Ms. Shaw's is filled in for the one-click parts
 * order story: her technician found worn front brakes, listed as Recommended Work.
 *
 * Changes go through Workshop.apply alongside the schedule and parts, and their state is
 * saved in the same undo history, so one undo reverses an approval completely.
 */
window.RepairOrders = (function () {
  'use strict';

  const AS = window.AS;
  const rate = () => window.Optimiser.rules.LABOR_RATE;
  const TAX = window.L.TAX_RATE; // Florida sales tax, on the whole invoice
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const money = (v) => Math.round(v * 100) / 100;

  /* ---------- sample repair orders ---------- */

  // Line kinds follow the DMS tree: requirement > operation > labor / part / environmental / non-labor.
  const req = (code, desc, status) => ({ kind: 'requirement', code, desc, status: status || 'Open' });
  const op = (code, desc, load, account) => ({ kind: 'operation', code, desc, load, aws: load, account, status: 'Open' });
  const labor = (price) => ({ kind: 'labor', desc: '', price });
  const part = (desc, qty, price, status) => ({ kind: 'part', desc, qty, price, status: status || 'Estimate' });
  const env = (price) => ({ kind: 'environmental', desc: 'Environmental Charge', price });
  const nonLabor = (desc, price) => ({ kind: 'nonlabor', desc, price });

  // A repair order's lines are a flat list; `depth` is worked out from the kinds when drawn.
  const GENERIC = (account) => [
    req('A', 'MPI'), op('1', 'Perform multi-point inspection', 0.5, account), labor(0), part('MJC1602 - NUT', 1, 200), env(30.46),
    req('B', 'Service'), op('2', 'Testing', 2, account), labor(21.67), nonLabor('Shop supplies', 70.65),
  ];

  const ORDERS = [
    {
      id: 71512, customer: 'Ms. K. Shaw', reg: 'FDK L70', vin: 'YV4162UK0L2109874', vehicle: 'Volvo XC40 T5 Momentum AWD',
      account: 'RET01 - Retail Account', out: ['2026-11-04', 17], odometer: 65100, phone: '(407) 555-0178',
      lines: [
        req('A', 'Minor service'), op('1', 'Minor service', 1.6, 'RET01'), labor(264.00),
        part('OIL-5QT - Engine oil, 5 qt', 1, 45, 'Issued'), part('FILTER-OIL - Oil filter', 1, 16, 'Issued'), env(4.5),
        req('B', 'Multi-point inspection'), op('2', 'Perform multi-point inspection', 0.5, 'RET01'), labor(82.50),
      ],
      // Recommended Work, as the DMS lays it out: each item sits in Awaiting Parts, Awaiting
      // Labor or Awaiting Approval until it's approved and becomes a requirement on Repair Details.
      findings: [
        {
          id: 'f1', title: 'Front brake pads and rotors', note: 'Measured 2 mm, red. Replace before driving any distance.', severity: 'red',
          // item: what it is in the car's service schedule (js/vehicles.js), so a decline goes into the car's history.
          by: 'Ana Ceban', at: '9:15 AM', op: 'Replace front brake pads and rotors', type: 'Brakes', hours: 2.2, item: 'front-pads',
          parts: [['PAD-F-XC40', 1], ['ROTOR-F-XC40', 1]], status: 'recommended', section: 'parts', checklist: 'Default Checklist', priced: null,
        },
        // Checklist lines the technician left at zero, like the DMS shows.
        { id: 'f2', title: 'MPI START - Ana Ceban -', checklist: 'Default Checklist', by: 'Ana Ceban', status: 'info', section: 'labor', parts: [], hours: 0, priced: { labor: 0, parts: 0, nonLabor: 0 } },
        { id: 'f3', title: 'TREAD DEPTH - RR -', checklist: 'Default Checklist', by: 'Ana Ceban', status: 'info', section: 'labor', parts: [], hours: 0, priced: { labor: 0, parts: 0, nonLabor: 0 } },
      ],
    },
    { id: 71146, customer: 'Oakfield Motors LLC', reg: 'YFK N14', vin: '5YMUJ0C08L9C71146', vehicle: 'BMW X4 M Competition (F98) S58 3.0L', account: 'THR01 - THR Warranty Account', out: ['2026-11-05', 10] },
    { id: 71307, customer: 'Harlow Electrical Supply', reg: 'VLL B99', vin: 'NM0LS7E2XL1471307', vehicle: 'Ford Transit Connect 2.0L XLT Cargo Van', account: 'THR01 - THR Warranty Account', out: ['2026-11-05', 12] },
    { id: 71329, customer: 'Mr. D. Fenwick', reg: 'MLO V64', vin: '2GNAXUEV0L6171329', vehicle: 'CHEVROLET Equinox 1.5T LT AWD', account: 'RET01 - Retail Account', out: ['2026-11-06', 12] },
    { id: 71380, customer: 'Mr. R. Bains', reg: 'LPK K18', vin: 'WBA73AK05L7F71380', vehicle: 'BMW 2 Series Gran Coupe M235i xDrive', account: 'RET01 - Retail Account', out: ['2026-11-06', 15] },
    { id: 71397, customer: 'Ms. T. Okoro', reg: 'NVT T19', vin: 'SALYK2EX4KA071397', vehicle: 'Range Rover Velar P250 R-Dynamic SE', account: 'RET01 - Retail Account', out: ['2026-11-09', 12] },
    { id: 71428, customer: 'Brightwell Fleet', reg: 'BWF L70', vin: 'WBS2U7C00L7H71428', vehicle: 'BMW M2 Competition Coupe (F87) S55 3.0L', account: 'THR01 - THR Warranty Account', out: ['2026-11-09', 16] },
    { id: 71464, customer: 'Mr. P. Perager', reg: 'LMH W07', vin: '3VWRF71K87M071464', vehicle: 'Volkswagen Jetta 2.5 S Automatic', account: 'RET01 - Retail Account', out: ['2026-11-10', 12] },
  ].map((ro) => Object.assign({ lines: GENERIC(ro.account.split(' ')[0]), findings: [], odometer: 0 }, ro));

  let state = clone(ORDERS);

  /* ---------- reading ---------- */

  const get = (id) => state.find((ro) => ro.id === Number(id)) || null;

  /** Recommended work the customer hasn't approved yet, across every repair order. */
  const pending = () => state.flatMap((ro) => ro.findings.filter((f) => f.status === 'recommended').map((f) => ({ ro, f })));

  /** Invoice figures worked out from the lines, as on the DMS totals row. */
  function totals(ro) {
    const sum = (kinds) => ro.lines.filter((l) => kinds.includes(l.kind)).reduce((a, l) => a + (l.price || 0), 0);
    const load = ro.lines.filter((l) => l.kind === 'operation').reduce((a, l) => a + l.load, 0);
    const lab = sum(['labor']);
    const parts = sum(['part', 'environmental']);
    const non = sum(['nonlabor']);
    const sub = lab + parts + non;
    return { load, aws: load, labor: money(lab), parts: money(parts), nonLabor: money(non), sub: money(sub), tax: money(sub * TAX), total: money(sub * (1 + TAX)) };
  }

  /** A requirement's or operation's price: everything under it, up to the next line of its level. */
  function rollup(ro, index) {
    const level = ro.lines[index].kind;
    let total = 0;
    for (let i = index + 1; i < ro.lines.length; i++) {
      const k = ro.lines[i].kind;
      if (k === 'requirement' || (level === 'operation' && k === 'operation')) break;
      if (k === 'labor' || k === 'part' || k === 'environmental' || k === 'nonlabor') total += ro.lines[i].price || 0;
    }
    return money(total);
  }

  /** What the recommended work would cost the customer, including tax. */
  function findingPrice(f) {
    const partsCost = f.parts.reduce((a, [p, qty]) => a + window.Parts.price(p) * qty, 0);
    return Math.round((partsCost + f.hours * rate()) * (1 + TAX));
  }

  /** The prices a recommended item would carry once it's priced: parts from the catalog, labor at the Service rate. */
  function quote(f) {
    return { labor: money(f.hours * rate()), parts: money(f.parts.reduce((a, [p, qty]) => a + window.Parts.price(p) * qty, 0)), nonLabor: 0 };
  }

  const itemTotal = (f) => (f.priced ? money(f.priced.labor + f.priced.parts + f.priced.nonLabor) : 0);

  /** The Recommended Work totals table: still-recommended work, this repair order, and both together. */
  function recommendedTotals(ro) {
    const rec = money(ro.findings.filter((f) => f.section !== 'approved').reduce((a, f) => a + itemTotal(f), 0));
    const cur = totals(ro).sub;
    return { rec, recTax: money(rec * (1 + TAX)), cur, curTax: money(cur * (1 + TAX)), all: money(rec + cur), allTax: money((rec + cur) * (1 + TAX)) };
  }

  /* ---------- changing ---------- */

  /**
   * changes: { kind: 'approve', roId, findingId, by, booking: { date, from, tech }, arrives }.
   * Adds the work as a new requirement with operation, labor and parts lines, and marks
   * the finding approved.
   * { kind: 'decline', roId, findingId, by, on } marks it declined: it leaves Recommended
   * Work, and the car's history shows it was turned down (Vehicles.lookup).
   */
  function apply(changes) {
    (changes || []).forEach((c) => {
      const ro = get(c.roId);
      const f = ro && ro.findings.find((x) => x.id === c.findingId);
      if (!f) return;
      if (c.kind === 'price') {
        // Parts and labor filled in, so the item moves along to Awaiting Approval.
        Object.assign(f, { priced: quote(f), section: 'approval' });
        return;
      }
      if (c.kind === 'decline') {
        Object.assign(f, { status: 'declined', section: 'declined', declinedBy: c.by, declinedOn: c.on });
        return;
      }
      if (c.kind !== 'approve') return;
      const letter = String.fromCharCode(65 + ro.lines.filter((l) => l.kind === 'requirement').length);
      const opNo = String(ro.lines.filter((l) => l.kind === 'operation').length + 1);
      const day = window.L.weekdayShort(c.arrives);
      const added = [
        Object.assign(req(letter, `${f.title} (recommended work)`, 'Approved'), { isNew: true }),
        Object.assign(op(opNo, f.op, f.hours, ro.account.split(' ')[0]), { isNew: true }),
        Object.assign(labor(money(f.hours * rate())), { isNew: true }),
        ...f.parts.map(([p, qty]) => Object.assign(part(`${p} - ${window.Parts.name(p)}`, qty, money(window.Parts.price(p) * qty), `On order, arrives ${day}`), { isNew: true })),
      ];
      ro.lines.forEach((l) => { delete l.isNew; });
      ro.lines.push(...added);
      Object.assign(f, { status: 'approved', section: 'approved', approvedBy: c.by, booking: c.booking, requirement: letter });
    });
  }

  /** Work customers turned down on this car, for its service history. */
  const declinedFor = (reg) => state.filter((ro) => ro.reg === reg).flatMap((ro) => ro.findings.filter((f) => f.status === 'declined'));

  return {
    list: () => state, get, pending, declinedFor, totals, rollup, findingPrice, quote, itemTotal, recommendedTotals, apply, TAX,
    snapshot: () => clone(state), restore: (s) => { state = clone(s); },
  };
})();
