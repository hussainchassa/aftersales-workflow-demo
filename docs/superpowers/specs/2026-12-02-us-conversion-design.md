# US conversion: design

Date: 2026-12-02
Status: approved 2026-12-02
Comes before: [the live voice agent](2026-12-02-live-voice-agent-notes.md)

## Intent

The prototype may be demoed at **NADA in Orlando in February 2027**, to US dealers. Today it's British throughout: pounds, 20% VAT, UK registrations, MOTs, "tyres", "Ramp 3", UK phone numbers and UK-only car models. A US dealer would notice straight away. The live voice agent comes next and reads prices, plates and times out loud, so the data needs to be American first.

**The goal:** every screen, story and scripted call reads naturally to a US service manager, set at a fictional dealer group around Orlando, Florida. Behaviour doesn't change. Every story works as it does now, with American words, numbers and cars.

## Goals

- **One shared locale file, `js/locale.js`.** It holds the formatting rules every screen uses: money, tax, dates, 12-hour times, phone numbers and plates. Scattered `£` signs, `toLocaleString('en-GB')` calls and hand-written formats are replaced with calls to it.
- **US data and wording** across Service, BI, the scripted calls, the README and the tests.
- **The British version kept:** before any change, today's `main` is tagged **`uk-version`**, so it can still be checked out and run.

## Non-goals

- A UK/US switch. That was rejected: it doubles the data and tests, and every future feature would have to support both.
- Changing what any feature does, or adding features.
- Real tax compliance. 6.5% on the whole invoice is a believable stand-in, not tax advice.

## Anti-goals

- **Anything British left showing**, such as a stray "£", "tyre", "MOT", "VAT" or 24-hour time, especially in the stories presenters walk through.
- **Breaking a story's logic** while converting. A story's numbers can change, but each story must still make sense: the swap still frees the requested slot, the parts still arrive the day before, the acquisition car is still wanted, and so on.
- **Fictional phone numbers that could ring a real person.** Use only the 555-0100 to 555-0199 range, which is reserved for fiction.

## Constraints

- Static vanilla JS on `window`, no build step, as now.
- `tests/scenarios.html` must pass at the end. Expected figures and wording are updated to the new data, with the same number of checks or more.
- The demo clock stays Wed Nov 4, 2026, 9:42 AM.

## Approaches

- **A. Convert in place, with one shared locale file (chosen).** Formats are defined once, the data is converted directly, and the `uk-version` tag keeps the British copy. It's the most careful upfront work, but future features (the voice agent first) get US formatting for free.
- **B. A switchable UK/US locale.** Rejected: double the data and tests, and every future feature has to work both ways.
- **C. Find-and-replace with no shared helpers.** Rejected: formats stay scattered, and the next feature quietly brings back a "£" or a 24-hour time.

## What was decided

### The setting

- **The dealer group:** a fictional three-store group around **Orlando, Florida**. Stores replace "Branch 1/2/3" and are named after places: **Orlando** (the main store, which Service shows), **Winter Park** and **Kissimmee**.
- **The top bar,** currently "UK - Branch 1 - Workshop - Main Diary", becomes something like "Orlando · Service · Main Schedule".
- **BI's dealer name** stays fictional.

### Money and tax

- **Dollars everywhere,** with thousands separators. Large figures read like "$2.13M".
- **Tax:** Florida taxes the whole repair invoice, labor and parts together, when the shop supplies parts. Orange County's combined rate is **6.5%**. So the tax line becomes **"Tax" at 6.5%** on the whole invoice, wherever VAT at 20% applies today:
  - repair order totals
  - prices of extras and recommended work
  - the Recommended Work totals table

  Sources: [FL Dept of Revenue GT-800010](https://www.floridarevenue.com/Forms_library/current/gt800010.pdf), [TAA 25A-007](https://floridarevenue.com/TaxLaw/Documents/25A-007.pdf), [Avalara: Orange County](https://www.avalara.com/us/en/taxrates/state-rates/florida/counties/orange.html).
- **Labor rate:** about **$165 an hour**, replacing `Optimiser.rules.LABOUR_RATE` (£144.71).
- **Parts prices:** believable dollar prices.
- **BI's dataset:** the same generated numbers, with `$` instead of `£`, so BI's narrative and its fixed figures keep their meaning (e.g. "Sales are down 4.2% to $2.13M", "$5,900").
- **The acquisition offer:** believable US used-car figures for a **2023** Kia Sportage Hybrid (see Cars for why not 2022), with prep, reconditioning and trade value in dollars.

### Dates and times

- **12-hour times** with AM/PM ("9:30 AM") wherever a time is shown or spoken. The planner's hour grid may stay compact ("7a", "8a"… or "7", "8"…), builder's call, as long as it reads as US.
- **US dates:** "Fri, Nov 6" style for short dates, month-first for full dates.
- **Nothing depends on the demo laptop's own settings.** Every format in `locale.js` names `en-US` explicitly. The planner's From and To boxes are native date inputs, which the browser formats in the laptop's own locale: a UK-set laptop would show "04/11/2026" above "Wednesday, November 4, 2026". So each box shows a US-formatted date ("Nov 4, 2026") and still opens the same native date picker when clicked. *(Claude's call, after the builder check.)*

### Cars

- **Florida-style plates,** like "LKW T47", replace UK registrations in sample data, planner cards and stories. VINs stay or are added where the screens show them.
- **Car age comes from data, not the plate.** Generated sample cars currently work out their age from the UK plate format (`registeredFrom` in `js/vehicles.js`), and that gets replaced.
- **The year shown is the model year.** Screens take a car's year from its in-service date (`car.registered`). That stays: each car's in-service date is set in a year that matches a real US model year for that car.
- **Mr. Okafor's car becomes a 2023 Kia Sportage Hybrid EX, in service March 2023.** The Sportage Hybrid first went on sale in the US as a 2023 model; the US 2022 Sportage was the older model with no hybrid, and a Kia dealer would notice. GT-Line isn't a US hybrid trim. Moving the date into 2023 means no new field is needed. It does change the car's age, expected mileage (about 49,500 at 13,500 a year), the `Acquisition.GUIDE` year key, the retail and trade figures, and the test's offer range. The three yearly visits (Nov 2023, 2024, 2025) still fit. *(Claude's call, after the builder check.)* Source: [Kia America: 2023 Sportage Hybrid pricing](https://www.kiamedia.com/us/en/media/pressreleases/18677/kia-america-announces-2023-sportage-hybrid-pricing).
- **US-market models only.** UK-only models are replaced, for example the Vauxhall Meriva, Skoda Octavia, Ford Transit Custom, Audi A4 Avant and VW Golf Estate. Use US-market models such as a Ford F-150, Toyota RAV4, Honda CR-V or Chevrolet Silverado. **Diesel jobs go on trucks** (for example an F-250 Power Stroke).
- **Mileage stays in miles,** but US driving is about **13,500 miles a year**, not 7,500. Service intervals, mileage estimates and the acquisition check's "average mileage" are adjusted. Each scenario car's story must still hold: what's due or turned down, Mr Okafor's car still reading as average mileage, and so on.

### Words

| British | US |
| --- | --- |
| tyres | tires |
| labour | labor |
| VHC / vehicle health check | multi-point inspection (MPI) |
| MOT | removed (see below) |
| Ramp 1–7, MOT lane, Tyre bay | Bay 1–7, Express lane, Tire bay |
| valet | detail |
| kerbed | curbed |
| Mr, Mrs | Mr., Ms. (Mrs. where the story needs it) |
| workshop diary | service schedule (where it reads naturally) |
| branch (in BI) | store |
| O/S, N/S (offside, nearside) | right, left (e.g. "Tread depth, right rear") |

Plus US spellings (color, organize and so on) wherever British ones show.

**Units** *(Claude's calls, after the builder check)*:
- **Fluids** in US quantities, e.g. "Engine oil, 5 qt" and "Coolant, 1 gal".
- **Tire tread** in 32nds of an inch ("3/32 in"), as on US multi-point inspection sheets.
- **Brake pads** stay in millimetres ("4 mm"), which US inspection sheets commonly use.

**No MOT.** Florida has no state safety inspection. So:
- **The job type** "MOT" in BI's data becomes "Maintenance".
- **Mrs. Hughes's booking,** "MOT and minor service", becomes "Oil change and tire rotation".
- **The acquisition prep,** "valet, MOT, warranty", becomes "detail, safety inspection, warranty".
- **The job types:** "Major service" stays a booking job type, renamed if a US term reads better (e.g. "Major maintenance"). Builder's call, used consistently.

**BI questions** keep working with the new words:
- "add mpi" alongside the old "add vhc"
- "Just Winter Park" alongside "Just Branch 2"
- "Compare my stores" alongside "Compare my branches"

Suggestion chips and starters use the new words.

### People and phones

- **Customers keep their names** (Patel, Hughes, Shaw, Okafor), with US titles.
- **Phone numbers:** fictional, as **(407) 555-01xx**.
- **Technicians and advisors keep their names.** Planner cards lose UK place names (e.g. "London Borough Of Croydon").
- **The scripted calls are reworded to sound American:** greetings, "Friday at 8 AM", dollars, "tires". They keep the same steps and tools.

### The README

- **Converted to match.** The presenter links and scenario tables use the new plates and figures.
- **It mentions the `uk-version` tag** and how to run it.
- **Older design docs and plans stay as written.** They're a record of what was decided at the time, so they keep their British wording. *(Claude's call.)*
- **The `uk-version` tag is pushed** with the branch, but only when Chad says to push.

## Left to the builder

- `locale.js`'s exact API, and which helpers each file uses.
- Exact dollar prices, the labor rate within about $150–$180, part prices, and the acquisition's retail and trade figures, as long as they're believable and every story still holds.
- The exact Florida plates, VINs, US models for each sample car, and fictional names for the generated planner customers.
- Store and dealer group names, if better ones fit.
- How the planner's hour labels look.
- Updating test expectations to the new figures and wording. Add a check that no rendered screen in the main stories contains "£", "VAT", "MOT", "tyre" or "labour".
