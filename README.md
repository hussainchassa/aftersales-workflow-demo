# Aftersales Workflow Demo

A demo project showcasing an aftersales workflow for automotive retail — covering the customer journey after a vehicle purchase, such as service bookings, maintenance reminders, and follow-up communication.

## Status

🚧 Work in progress — initial setup.

## Getting Started

Clone the repository:

```bash
git clone https://github.com/hussainchassa/aftersales-workflow-demo.git
```

Open `index.html` in a browser. There is nothing to install or build, and no API key is needed.

The demo uses US conventions: dollars with Florida sales tax, 12-hour times, US dates and spelling, and three stores around Orlando (Orlando, Winter Park and Kissimmee). Formats live in one place, `js/locale.js`. For the British version, run `git checkout uk-version`.

## What's in the demo

The prototype opens on an **Applications** screen, like the Pinewood DMS. Two of the tiles open, and each app is separate, with its own menu and its own AI Assistance conversation. The Pinewood logo in the top bar goes back to Applications.

- **BI: agentic reporting.** BI opens with AI Assistance ready. Ask "How is my aftersales performing?" and it builds a dashboard in the main area, which you can refine by chatting ("Just Winter Park", "last 30 days"). Each report is listed under Reports. BI only reports. It doesn't change or link to the schedule.
- **Service: the technician planner.** A rebuild of the Pinewood technician planner, with the date range, scale slider, filters and unallocated jobs working. Its AI Assistance books appointments, offers extras, plans improvements ("Fix my bays and technicians"), answers "What's coming up in the planner?" and runs the simulated AI agent call.

A question for the other app gets a short reply saying where to ask it.

### In Service

- **Booking with technician matching:** "Book an appointment" in the copilot opens a booking form. It suggests a time and technician from each technician's job history, explains why, and offers alternatives. Booking puts the job on the planner.
- **Extras on the booking call:** after the booking form, "Next" looks the car up and lists extra work worth offering:
  - what the service schedule says is due or coming up, from the estimated mileage
  - what the customer turned down on a multi-point inspection in the last 12 months

  Only extras whose parts can be in Orlando by the end of the working day before the appointment are offered, whether from the shelf, a transfer from another store, or the supplier. The top three are checked, and the job gets longer to fit them. One "Book and order" confirmation holds the parts and places any transfers or orders, and undo reverses the lot.
- **An AI agent taking a booking call (simulated):** "Simulate incoming call" in the copilot, or `index.html?call=1`, rings in a call from Mr. Patel (LKW T47). The AI agent answers, and a live transcript plays in the main area while the agent works the real booking flow in the copilot, beside it:
  - it fills in the booking
  - it offers the extras, which the customer accepts
  - it finds a technician and books it once the customer says yes

  Each action is marked in the transcript as it happens. When the job is booked, the planner shows it, and a strip follows the rest of the call. The copilot then posts a call summary.

  Pause and Restart sit under the transcript. Restart puts the schedule and parts back as they were when the phone rang. The call is scripted and silent, and plays at a brisk demo pace (about 90 seconds; tune `PACE` in `js/call.js`); in a live demo, a voice provider would drive the same screens.
- **Swapping into a preferred time:** this is part of the same call story.
  1. Mr. Patel asks for Friday at 8 AM, but it's taken by Ms. Hughes's oil change and tire rotation.
  2. The agent books the earliest good fit (9:30 AM with John) and logs 8 AM as his first choice.
  3. After the call, a **swap request** appears in Service's AI Assistance for the advisor. It shows who holds the slot, what would move, the times that would suit Ms. Hughes, and a reply deadline. It has **Preview on planner**, **Approve and call Ms. Hughes** and **Decline** buttons. Nothing is sent until the advisor approves.
  4. On approval, the AI agent phones Ms. Hughes on an outgoing call, using the same transcript view. She picks one of the times, and both appointments move as one change, with one Undo.
  5. Mr. Patel is sent a message with his new time.

  Only the "yes" path is shown. If the other customer said no or didn't answer, nothing would move and nobody would be told. If 8 AM happens to be free already, the agent simply books it.
- **One-click parts order from the job card:** Service has simple copies of the DMS **Repair Order Progress (Detailed)** board and the **repair order** page (Repair Details and Recommended Work tabs). In the real system, adding and ordering a part takes 7–8 clicks. Here it takes one.
  1. Under Work In Progress, expand **Work In Progress** and open Ms. Shaw's Volvo XC40 (repair order 71512). It's marked "Recommended work".

     Or ask Service's AI Assistance, e.g. "Any unapproved part requests or work recommendations?". It lists what's waiting for the customer's approval, with **Open Recommended Work** to go straight there. After approval, the same card shows it as approved.
  2. Recommended Work is laid out like the DMS: a totals table, the linked account, then **Awaiting Parts**, **Awaiting Labor** and **Awaiting Approval**. The technician's finding, front pads and rotors at 2 mm, sits in Awaiting Parts, not yet priced.
  3. Click **Get approval and order** on that row. The agent first prices it (parts from the catalog, 2.2 hours of labor, $720 including tax), so it moves to Awaiting Approval. Then it phones Ms. Shaw. She approves, can't leave the car, and asks for Monday morning.
  4. The agent adds the work to Repair Details as an approved requirement (parts "On order"), orders the parts, and books the return visit on Monday with a brakes technician from matching, all as one change with one Undo.
  5. She's sent a confirmation text. The item leaves the Awaiting sections and a green note links to Repair Details and the planner.

  Undo puts the item back in Awaiting Approval, still priced. Restart on the call goes back to Awaiting Parts.

  Restart on any call now replays just that call, and leaves the other stories' messages in the chat.
- **Service line acquisition:** service customers' cars are a good source of used stock. When an advisor books a service, the agent checks the car against what the used car team needs. If it's wanted, it flags it to the advisor with a suggested offer. Nothing is said to the customer.
  1. In AI Assistance, click **Book an appointment**. Enter Mr. D. Okafor, license plate **KSV R23** (a 2023 Kia Sportage Hybrid EX), and **Major service** on Friday. Click **Next**, leave the front pads and wipers checked, then **Find a technician** and **Book**.
  2. An **Acquisition opportunity** card appears under the booking. It's kept short: the car, a suggested offer of $21,300, and one line on why ("High need: none in stock, 3 buyers waiting"). **View details** opens the full reasons (high need, good condition, average mileage), the range ($20,650–$21,800, $1,400 above trade value) and the breakdown:
     - the retail price
     - cosmetic reconditioning (a curbed wheel and a bumper scuff)
     - mechanical reconditioning (nothing, because the pads and wipers are being fixed on this visit)
     - standard prep
     - a 9% margin, thinner than the normal 14% because the car is badly needed

     Uncheck the pads and wipers before booking, and they're added to reconditioning, so the offer drops to $21,000.
  3. Click **Refer to used car team**. The card records the referral as yours (Service keeps the credit), and Friday's planner card shows **Offer prepared** for the salesperson. Undo reverses it. **Dismiss** drops the flag.

  The used car manager sets the final price, subject to inspection. Other cars aren't flagged, because the used car team isn't short of them.

In the chat, Enter sends and Shift+Enter starts a new line. Up and down step through earlier questions, and Esc closes the panel. In the booking form, Enter moves to the next step.

Presenter links:
- `index.html?app=service` or `index.html?app=bi` opens an app directly.
- `index.html?ask=How%20is%20my%20aftersales%20performing%3F` opens BI on that answer.
- `index.html?call=1` opens Service on the simulated call.
- `index.html?app=service&ro=71512` opens Ms. Shaw's repair order, ready for the one-click parts order.

### Booking scenarios

Each job type is set up to show something different. Book "As soon as possible" today unless stated.

| Job type | What it shows |
| --- | --- |
| Brakes | One clear best technician, free today |
| Diesel | The best diesel technician is away until Friday, so the next best is suggested and Friday is offered |
| Diagnostics (tomorrow, morning) | The fastest technician has the most comebacks. The best is fully booked, so a close second who's less busy gets it |
| Major service | Four equals, so work is spread: book twice and two different people get it |
| Tires | A newer technician gets the job, with a stronger one named as backup |

### Extras scenarios

Type the license plate in the booking form, then click "Next".

| License plate | Job and day | What it shows |
| --- | --- | --- |
| LKW T47 | Major service, Friday | The full story: brake fluid and front pads on the shelf, the battery by transfer from Winter Park, coolant from the supplier, rear tires grayed out (can't arrive in time), and the air filter included in the service |
| QFT K70 | Tires, today | Everything on the shelf, so it can all be done today |
| GNH D19, then WRN M69 | Any job, Friday | Both want Orlando's only set of rear rotors. Book the first, and the second shows them grayed out |
| KYB L72 | Any job | Nothing due or outstanding |
| Anything else, e.g. ABC D12 | Any job | No history, so it goes straight to finding a technician |

Open `tests/scenarios.html` to check the matching and extras scenarios still behave after other copilot actions. It also plays the AI agent call at high speed and checks the booking matches what the agent said. It also plays the swap: it approves the request from code, plays Ms. Hughes's call and checks both moves landed without clashes, and checks the agent simply books 8 AM when it is free. It also plays the one-click parts order, from a fresh load and after the Patel story, checks the repair order, parts, return visit and the agent's words, and checks Undo reverses it all. Before that, it asks the copilot for unapproved work and checks its button opens the same Recommended Work screen. It books Mr. Okafor's Kia through the booking form with and without the extras, checks the offer, refers it and undoes it, and checks other cars aren't flagged. Last, it checks the US formats, the planner's date boxes, and that no British words show on the main screens or in any call. It should say "67 of 67 passed".

### Questions to try

In BI:
- How is my aftersales performing?
- Why is efficiency down at Winter Park?
- Which technicians are under-utilized?
- Compare my stores
- Where am I losing money?
- Follow-ups: "Just Winter Park", "last 30 days", "Break this down by technician", "Compare with last year", "add mpi", "hide scorecard", "reset filters"

In Service:
- Simulate incoming call
- Book an appointment
- What's coming up in the planner?
- Any recommended work waiting for approval?
- Fix my bays and technicians (then "do it" to approve, "undo" to reverse)

## How it works

| File | Job |
| --- | --- |
| `js/locale.js` | US formats in one place: money, tax, times, dates and the store names |
| `js/aftersales-data.js` | Generates seeded sample job cards and calculates every metric |
| `js/intent.js` | Turns a question into a state object, then a list of widgets |
| `js/dashboard.js` | Renders the widgets and writes the narrative from the data |
| `js/optimiser.js` | Plans schedule changes, checks them for clashes and shows them for approval |
| `js/matching.js` | Scores technicians per job type from their history and suggests who and when for a new appointment |
| `js/parts.js` | Parts stock by store, holds, transfers and supplier orders, and whether a part can arrive in time |
| `js/vehicles.js` | Sample cars with mileage and inspection history, the service schedule, and what each job already covers |
| `js/upsell.js` | Works out the extras worth offering for a car and appointment day, in the order to raise them |
| `js/acquisition.js` | Whether the used car team would want a service customer's car, and a suggested offer from its condition and how badly it's needed |
| `js/call.js` | The simulated call: call events, the agent's tools over the copilot's booking flow, the script and its player. A voice provider adapter would replace the script and emit the same events |
| `js/call-view.js` | The incoming and outgoing call cards, the call transcript view and the call strip over the planner |
| `js/swap.js` | Works out whose appointment blocks a preferred time, what would move and which times suit the other customer, and builds the swap as one change |
| `js/repair-orders.js` | Sample repair orders (job cards) with their lines and recommended work, totals, and approving work as part of one undoable change |
| `js/repair-order-view.js` | The Repair Order Progress (Detailed) board and the repair order page |
| `tests/scenarios.html` | Runs the matching, extras and AI agent call scenarios after different demo orders |
| `js/charts.js` | SVG and HTML charts, with tooltips |
| `js/copilot.js` | The chat panel, which updates in place so focus and animations carry through |
| `css/chat.css` | The chat panel's styling and motion |
| `js/workshop-planner.js` | The planner screen |
| `js/app.js` | Navigation and view switching |

Question parsing is rule-based, so unusual phrasing can fall back to a "can't answer that yet" reply. To use a real model, replace the body of `plan()` in `js/copilot.js` with a call that returns the same object as `Intent.interpret`. To use real data, replace `generate()` in `js/aftersales-data.js`.

The schedule only changes when someone approves a plan, and the whole plan can be undone. Changes last until the page is reloaded.

All aftersales figures, targets and the technicians at Winter Park and Kissimmee are invented sample data. So is the technician job history used for matching, and the three Thursday bookings added to the planner for the diagnostics scenario. The cars, service schedule, parts, stock, lead times and prices used for extras are invented too. The schedule is sample guidance, not real manufacturer data. Extras prices include 6.5% Florida sales tax; dashboard figures don't. Mr. Patel, Ms. Hughes, Ms. Shaw, the calls, the repair orders and the Friday bookings that set up the swap are invented as well, as are Mr. Okafor, his car, the used car team's stock needs and the retail and trade prices; the Repair Order Progress counts are sample figures. Service uses Orlando's posted labor rate of $165 an hour (in `js/optimiser.js`), so it never reads BI's figures. Phone numbers use the 555-01xx range set aside for fiction.

Chad made this edit
