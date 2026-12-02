# US conversion: build plan

Design: [2026-12-02-us-conversion-design.md](../specs/2026-12-02-us-conversion-design.md)
Branch: `feature/us-conversion`. Today's `main` is tagged `uk-version`.

As before, the checks are `tests/scenarios.html` and a walkthrough in the app. Each step should leave the app working and the tests passing, with the expectations updated as it goes.

**The safety net for the stories:** before changing any data, save a small "fingerprint" of each story from the `uk-version` tag:
- for each story car: which extras are offered, ticked, covered or greyed out, and why (due, coming up or turned down)
- which technician and slot each booking gets
- which parts are held, moved between stores or ordered
- what the swap and the parts approval do
- whether the acquisition car is flagged

After the data changes, the US version must give the same fingerprint. Prices, plates and wording are left out of the fingerprint, since they're meant to change.

## 1. The locale file: `js/locale.js` (new)

- **Loaded first** in `index.html` and in the test frame, before `aftersales-data.js`, as `window.L`.
- **Everything names `en-US`.** Nothing reads the laptop's own settings.
- **Helpers:**

  | Helper | Example |
  | --- | --- |
  | `money(v)` | "$1,240" |
  | `money(v, { cents: true })` | "$1,240.50" |
  | `moneyShort(v)` | "$2.13M", "$59k" |
  | `approx(v)` | "$5,900" (rounded to the nearest 100) |
  | `number(v)` | "45,300" |
  | `number(v, 2)` | "1,240.50" |
  | `time(h)` | 9.5 → "9:30 AM" |
  | `spokenTime(h)` | for the calls: 8 → "8 AM", 9.5 → "9:30" |
  | `hourLabel(h)` | for the planner grid: "7a" … "12p", "1p" |
  | `weekday(iso)` | "Friday" |
  | `weekdayShort(iso)` | "Fri" |
  | `dayShort(iso)` | "Fri, Nov 6" |
  | `dateShort(n)` | "Nov 6" |
  | `dateLong(iso)` | "Friday, November 6, 2026" |
  | `monthYear(iso)` | "Nov 2025" |
  | `monthName(iso)` | "November" |
  | `TAX_RATE` | 0.065 |
  | `TAX_LABEL` | "Tax" |
  | `withTax(v)` | `v` plus 6.5% |
  | `STORES` | `['Orlando', 'Winter Park', 'Kissimmee']` |
  | `HOME` | "Orlando" |

- **Learn by Doing:** Chad writes `time(h)`. Hours come in as decimals (8, 9.5, 12.25, 17.5). The helper decides how "12:00", noon, and minutes that don't round cleanly look. `TODO(human)` marks the spot.
- **Done when:** from the console:
  - `L.money(1240.5)` gives "$1,241"
  - `L.time(13.5)` gives "1:30 PM"
  - `L.dayShort('2026-11-06')` gives "Fri, Nov 6"

  They give the same results whatever the laptop's language is set to.

## 2. Use it everywhere: formats only, no data yet

Replace every hand-written format with a `L` helper:

- **`aftersales-data.js`:**
  - the `format` cases `gbp`/`gbpr` are renamed `money`/`moneyRate` and use `$`, with the `kind` keys updated in `intent.js` and `dashboard.js`
  - `approx`, `fmtShort`, `fmtMonth` and the `hrs` and plain number cases
- **`optimiser.js`:** `hhmm` becomes a call to `L.time`. It keeps its name in `Optimiser.rules`, so its callers don't change. `gbp` becomes `L.approx`.
- **`call.js`:** `gbp`, `spokenTime`, `weekday`; "including VAT" becomes "including tax"; "08:00" in the action notes uses `L.time`.
- **`copilot.js`:**
  - `gbp0`, `weekday`, `hhmm`
  - mileage and job counts
  - "inc VAT" and "incl. VAT" become "incl. tax"
- **`upsell.js`:** `fmtMiles`, `monthYear`, `monthName`, and `VAT` becomes `L.TAX_RATE`.
- **`repair-orders.js`:** `VAT` becomes `L.TAX_RATE`, and the parts "arrives" weekday.
- **`repair-order-view.js`:** `num`, `dayShort`, odometer, the return-visit date, and `RO.VAT` becomes `RO.TAX`.
- **`matching.js`:** `dayName` and `dayShort` become `L.weekday` and `L.dayShort`.
- **Other files:**
  - `parts.js`: `describe`'s weekday
  - `dashboard.js`: `fmt` and its number formats
  - `workshop-planner.js`: the offer badge and the hour grid (`L.hourLabel`)
  - `acquisition.js`: miles, and the `£` in the cosmetic and mechanical notes
- **`index.html` and the test page:** `lang="en-US"`.
- **Done when:** no `en-GB` and no `£` are left in `js/` (checked with a search), and the tests pass with their price and time strings built from `L`.

## 3. The stores

- **`AS.BRANCHES`** becomes `L.STORES`. The order stays the same, so every generated BI number is unchanged.
- **`intent.js`:**
  - "Winter Park", "Kissimmee" and "Orlando" pick a store, alongside the old "branch 2"
  - "compare my stores", "which store" and "by store" work alongside the "branch" and "site" forms
  - "all stores" clears the store filter
- **`dashboard.js`:**
  - `BRANCH_COLOR` is keyed by store name
  - the filter label reads "Store" and its first option "All stores"
- **`charts.js`:** the end labels shorten store names (e.g. "Winter Park" to "W. Park") instead of "Branch 2" to "B2".
- **Screen wording:** "Branch 1" becomes "Orlando" in `optimiser.js`, `copilot.js`, `acquisition.js`, `dashboard.js` and `parts.js`'s "Hold … from Orlando stock".
- **The top bar** (`LOCATION` in `app.js` and `index.html`) reads "Orlando · Service · Main Schedule".
- **Copilot starters:**
  - "Why is efficiency down at Winter Park?"
  - "Compare my stores"
  - placeholder: 'Ask a follow-up, like "Just Winter Park"'
- **Done when:** BI's headline figures match `uk-version` exactly, apart from the currency sign, and "Compare my stores", "Just Winter Park" and "Just branch 2" all work.

## 4. Words and job types

- **Job types (`AS.TYPES`):**
  - "MOT" becomes "Maintenance" and "Tyres" becomes "Tires"
  - the per-type spec keys and `intent.js`'s type matching follow; the old words still match
  - "Major service" stays as a booking job type. It's understood in the US, and keeping it means less churn.
- **Matching job type ids:** `Tyres` becomes `Tires`, also in `Vehicles.COVERS`, the tests and the call script.
- **Bays:** "Bay 1–7", "Express lane", "Tire bay", "Long-stay bay", in `workshop-planner.js` (`BAYS`, cards, parked vehicles) and `aftersales-data.js` (`RAMPS`).
- **The optimiser's bay rules map one to one, so the plans don't change:**
  - `'mot'` becomes `'express'`, matching "Express" in the job text
  - `'tyre'` becomes `'tire'`, matching "tire" in the job text
  - `'ramp'` becomes `'bay'`
  - "Ramp hours freed" becomes "Bay hours freed", and "ties up a ramp" becomes "ties up a bay"
- **Planner jobs that were MOTs:**
  - "MOT" becomes "Express oil change" (it goes to the Express lane, as the MOT went to the MOT lane)
  - "MOT and minor service" becomes "Oil change and tire rotation" (it stays on a bay, as before)
  - Mrs Hughes's card follows this rule
- **Multi-point inspection:**
  - The BI labels "VHC conversion / identified / sold" become "MPI conversion / work identified / work sold".
  - "Vehicle health checks" becomes "Multi-point inspections".
  - `intent.js` matches "mpi", "multi-point" and "inspection(s)" alongside "vhc" and "health check".
  - The metric keys stay the same.
- **Other spellings and words:**
  - "utilisation" becomes "utilization" and "optimisation" becomes "optimization" (labels only; keys like `utilisation` stay)
  - "authorisation" becomes "authorization"
  - "colour" becomes "color"
  - "catalogue" becomes "catalog"
  - "labour" becomes "labor"
  - "tyre" becomes "tire"
  - "diary" becomes "schedule" where shown
  - "fortnight" becomes "two weeks" where shown
  - "tick" and "untick" become "check" and "uncheck" where shown
  - "Holiday" becomes "Vacation" (absence labels)
  - "Workshop consumables" becomes "Shop supplies"
  - "Registration" becomes "License plate" on the booking form, with an example placeholder
  - "discs" becomes "rotors"
- **Repair order screens:**
  - "Health Check Progress" becomes "Inspection Progress"
  - "eVHC START" becomes "MPI START"
  - "TREAD DEPTH - O/S Rear -" becomes "TREAD DEPTH - RR -"
  - "VHC test" becomes "MPI"
- **Done when:** the British-words search in step 9 finds nothing in the rendered screens, and every story's fingerprint is unchanged.

## 5. Cars, parts, prices and people

- **Parts (`parts.js`):** US names and believable prices, with the same order of prices so the extras keep their order:

  | Part | Price |
  | --- | --- |
  | Brake fluid, 32 oz | $16 |
  | Front brake pads | $89 |
  | Rear brake rotors, pair | $189 |
  | Battery, group 48 | $189 |
  | Wiper blades, pair | $32 |
  | Coolant, 1 gal | $36 |
  | Tire, 235/55R19 | $189 |
  | Cabin filter | $35 |
  | Air filter | $42 |
  | Engine oil, 5 qt | $45 |
  | Oil filter | $16 |
  | XC40 front pads | $98 |
  | XC40 front rotors, pair | $215 |

  Stock levels don't change.
- **Labor rate:** `LABOUR_RATE` becomes `LABOR_RATE` = 165 (the posted rate). The optimiser footer reads "Orlando's labor rate of $165.00 an hour". BI's "Effective labor rate" stays around $145, which is realistic because the effective rate always runs below the posted one.
- **Service intervals (`Vehicles.ITEMS`):**
  - Months stay the same. Miles become US-typical: oil 10,000, air filter 30,000, cabin filter 15,000, coolant 100,000.
  - "Rear tyres (2)" becomes "Rear tires (2)".
  - Tread depth is in 32nds of an inch and pads stay in mm, as decided.
- **The story cars:**
  - New plates, US models, and an in-service year that matches a real US model year.
  - Mileage at about 13,500 a year.
  - Each car's visit and last-done mileages are tuned so its fingerprint matches (same items due, coming up or turned down).

  | Car | Now | Becomes |
  | --- | --- | --- |
  | SC20 UYT | Jaguar E-Pace D180 | Jaguar E-Pace P250 |
  | YF70 KTO | Audi A4 Avant TDI | Audi Q5 45 TFSI |
  | GN19 HVD | Transit Custom | Ford F-250 6.7 Power Stroke (a diesel truck) |
  | WR69 NMC | BMW X3 20d | BMW X3 xDrive30i |
  | KY72 BLN | VW Tiguan 1.5 TSI | VW Tiguan 2.0T |
  | FD70 KLR | Volvo XC40 B4 | Volvo XC40 B5 |
  | KS22 VRT | Kia Sportage | 2023 Kia Sportage Hybrid EX, in service March 2023 |
  | GY21 NBF (Mrs Hughes's car) | Skoda Octavia | Honda CR-V |

- **The other cars:**
  - `OTHERS` carries an explicit year in each line, and `registeredFrom` is deleted.
  - UK-only models are replaced: Golf becomes Jetta, Polo becomes Jetta, Kuga becomes Escape, Puma becomes Bronco Sport, Focus becomes Maverick, 1 Series becomes 2 Series, Octavia becomes CR-V, Qashqai becomes Rogue, Fiesta becomes Escape, Yaris becomes Corolla. The same goes for the planner cards and repair orders, e.g. Meriva becomes Equinox, Ltd becomes LLC, and Velar D180 becomes P250.
  - "London Borough Of Croydon" becomes "Orange County Fleet".
- **Plates:** Florida style ("LKW T47"), the same plate wherever a car appears:
  - `vehicles.js`
  - planner cards
  - repair orders
  - the README
  - the tests
  - the booking form example
- **People:**
  - Titles become "Mr. R. Patel" / "Mr. Patel", "Ms. P. Hughes", "Ms. K. Shaw" and "Mr. D. Okafor", across `vehicles.js`, planner cards, repair orders and the scripts.
  - Phones become (407) 555-0123, -0145, -0178 and -0132; the test customer is (407) 555-0100. That includes `call.js`'s `CALLER`.
- **Done when:** every fingerprint matches `uk-version`, and the extras card, repair order and planner show only US plates, models, prices and units.

## 6. The acquisition story

- **`acquisition.js` `RULES`:**
  - `AVG_MILES_YEAR` becomes 13,500
  - `PREP` becomes about $850, labelled "Standard prep: detail, safety inspection, warranty"
  - the margins and limits stay
- **`GUIDE`:** keyed `2023`, with believable retail and trade figures (about $24,500 and $19,000).
- **`NEEDS`:** keys follow the new models; the Sportage stays the only high-need car.
- **Mr. Okafor's cosmetic notes:** "Curbed wheel, front left" about $150, and "Scuff on the rear bumper" about $250.
- **Reasons:** "Full service history at Orlando".
- **Done when:** the default offer sits in a believable band (the test's range is updated to it), "nothing ticked" is still lower, and no other car is flagged.

## 7. The scripted calls: `call.js`

Same steps and tools, with American wording:

- **Greeting:** "Thanks for calling Orlando service" replaces "Good afternoon", since the demo clock is 9:42 AM.
- **Phrases:**
  - "Lovely" becomes "Great"
  - "Shall I" becomes "Should I"
  - "I'm afraid" is dropped
  - "up on the ramp" becomes "up on the lift"
  - "millimetres" becomes "millimeters"
  - "diary" becomes "schedule"
  - "including VAT" becomes "including tax"
- **Times:** spoken as "8 AM" and "9:30", via `L.spokenTime`.
- **Patel, Hughes and Shaw:** each keeps its own story, with the new titles, cars and numbers.
- **Done when:** the call tests pass, and no line of any transcript contains a British word.

## 8. The planner's date boxes

- **`workshop-planner.js`:**
  - Each From and To box shows a US-formatted date ("Nov 4, 2026") as a button-styled label.
  - The native date input is kept, visually hidden, and opened with `showPicker()` on click.
  - Changing it works as now.
- **Done when:** the label reads "Nov 4, 2026", the picker still changes the range, and nothing shows "04/11/2026".

## 9. Tests: `tests/scenarios.html`

- **Update the expectations** for the new plates, prices, times and job type ids, step by step as above.
- **New checks:**
  - **Locale helpers:** money, time, dates.
  - **No British words:** after each main story (the Patel booking and swap, the Shaw approval, the Okafor booking, a BI dashboard), the rendered page text contains none of these words: "£", "VAT", "MOT", "tyre", "labour", "utilis", "optimis", "diary", "Ramp", "Branch 1".
  - **The date boxes:** the planner's From label is "Nov 4, 2026".
- **Done when:** the page says all passed, with the new count (about 68).

## 10. README, walkthrough, commit

- **README:**
  - the new plates, figures, store names and words throughout
  - a short "The British version" note: `git checkout uk-version`
  - the new test count
- **Walkthrough** in the browser pane, with screenshots, and no console errors:
  - Service: the planner, a booking with extras, the Patel call and swap, the Shaw approval, and the Okafor flag
  - BI: the overview, and "Compare my stores"
- **Commit** on the branch. Push (with the `uk-version` tag) only when asked.
