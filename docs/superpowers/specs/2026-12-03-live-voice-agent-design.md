# Live voice agent: design

Date: 2026-12-03
Status: approved 2026-12-03
Builds on: [the decisions so far](2026-12-02-live-voice-agent-notes.md), which has the research and sources, and [the US conversion](2026-12-02-us-conversion-design.md)

## Intent

The prototype may be demoed at **NADA in Orlando in February 2027**. Today its AI phone calls are scripted: the screens play a call, and the copilot books, swaps and orders as the script goes. The live version makes that real. An **ElevenLabs voice agent** answers and makes real phone calls, and the prototype changes as it talks: the booking form fills in, a technician is matched, parts are held or ordered, and appointments move. The room sees the same screens as the scripted calls, with a live transcript.

There's a second reason: **Chad wants to learn how to build MCP servers**, for this demo and for later work. So the server is small and written to be read, and a setup guide explains each step and what goes over the wire.

## What success looks like

At the booth:

1. **Chad phones the store's number from his own phone.** The ring card shows his name and car. The agent greets him by name, books his car's service for Friday, and offers extras from its history, and the room watches the booking fill in. He asks for 8 AM, which Hussain has, so the agent books the earliest good slot and logs a swap request.
2. **The advisor approves the swap.** Hussain's phone rings. He agrees to move, and both appointments move on the planner.
3. **A volunteer from the audience gets a call.** The presenter asks someone for their name and mobile number. The advisor types them in, checks the consent box and starts the call. The volunteer's phone rings about "their" Volvo XC40 in the shop: worn brakes, $720. They say yes (parts ordered, return visit booked) or no (the decline is recorded).
4. **If anything fails,** a one-click scripted call tells the same story.

## Goals

- **Real calls both ways,** through one Twilio US number imported into ElevenLabs.
- **The agent only says what the tools return,** so the call never contradicts the screen.
- **A live transcript** in the existing call view, with tool actions shown as they happen.
- **A switchboard server** on Chad's laptop for now, behind a Cloudflare quick tunnel. Moving it to a host later changes only where it runs and the address ElevenLabs uses.
- **A step-by-step setup guide** in the repo, and code that teaches MCP.

## Non-goals

- Real text messages. They stay simulated, since US SMS needs carrier registration.
- A person taking over a live call. "Take the call myself" stays as it is.
- More than one call at a time.
- Keeping anything between page reloads, as now.
- Choosing the host. That waits until Chad has access.
- Changing the scripted calls or the stories' logic.

## Anti-goals

- **The agent stating anything the screen doesn't show,** or changing anything without a tool.
- **A volunteer's details outlasting the page.** Nothing of theirs goes in the repo, files, browser storage or logs. Their number is dropped when the call ends.
- **Secrets, or Chad's and Hussain's real names, numbers and plates, in the public repo.**
- **A call that goes quiet or hangs** when the tab or laptop drops. It must end politely with "the service team will call you back".
- **Anyone on the internet able to use the tools,** or to receive the private data.

## Constraints

- **The prototype stays static vanilla JS with no build step.** Opening `index.html` directly still works, with scripted calls only. `tests/scenarios.html` keeps passing.
- **The prototype's data stays in the browser tab.** Moving it into the server was rejected as too big. So the tab must be open and connected for a live call.
- **The demo clock stays Wednesday, November 4, 2026, 9:42 AM.** The agent is told this date, never the real one, so "Friday" means November 6.
- **The switchboard runs on Node.js,** using the official MCP TypeScript SDK in plain JavaScript to match the prototype.
- **The ElevenLabs workspace is Chad's alone, for this demo.** The call-start webhook is a workspace-wide setting, so the start command can repoint it at the laptop without affecting anyone else. *(Chad, after the builder check.)*
- **No new accounts.** ElevenLabs (Enterprise, already there), Twilio (Chad upgrades it when needed so it can call any number), and cloudflared (no account needed).
- **ElevenLabs talks to MCP servers over SSE or streamable HTTP,** and the quick tunnel can't carry SSE. So the switchboard uses streamable HTTP and replies in plain JSON, which the MCP spec allows.
- **The repo is public.**

## Approaches

The bigger architecture was settled earlier: a switchboard between ElevenLabs and the prototype tab, with the data kept in the tab. Webhook-style "server tools" instead of MCP were ruled out, because learning MCP is a goal. The choice made here is **what the agent's tools look like**:

- **A. Task-sized tools on top of the scripted calls' steps (chosen).** Each tool is one decision the caller makes, such as "start a booking" or "accept a slot". Inside, it runs the existing steps from `TOOLS` in `js/call.js` in order. The order is enforced in code, so the model can't skip a step. There are fewer trips across the internet while the caller waits, and results come back ready to say. The cost is a new layer of a few hundred lines.
- **B. Give the agent the 14 script steps directly. Rejected.** It's less new code, but the model has to call them in the right order. That rule would live in the prompt, where it can go wrong, and each extra step adds a pause the caller hears.

## What was decided

### The pieces

- **ElevenLabs:** three agents, one per kind of call (incoming service line, swap call, brake approval call), sharing the Twilio number. ElevenLabs runs the voice, the speech recognition and the language model.
- **The switchboard:** a small Node server in a new `switchboard/` folder. It is the MCP server, receives the call-start webhook, opens each call's monitoring stream, places outgoing calls, serves the prototype's files, and holds the live connection to the tab.
- **The tunnel:** a Cloudflare quick tunnel gives the switchboard a public HTTPS address while it runs on the laptop.
- **The tab:** a new `js/live.js` in the prototype. It connects to the switchboard, runs tool calls on the prototype's data through the same copilot flow the scripts use, and turns the call into the same `Call` events the screens already listen to. The header of `js/call.js` already describes this seam.

### The switchboard

What ElevenLabs calls, through the tunnel:

- **The MCP endpoints:** one per agent (`/mcp/inbound`, `/mcp/swap`, `/mcp/approval`), so each agent sees only its own tools without relying on ElevenLabs to filter them. Each one requires the MCP secret, which ElevenLabs sends as `Authorization: Bearer …` through a workspace **Bearer auth connection** that reads the workspace secret `MCP_Secret` (confirmed in the tunnel test, 2026-12-03). Tool calls go to the tab, and the result comes back as the reply.
- **The call-start webhook** (`/call-start`). It requires the webhook secret, sent as a header. ElevenLabs posts it while an incoming call is ringing, with `caller_id`, `called_number`, `call_sid`, `agent_id` and `conversation_id`.

What the switchboard calls itself:

- **The monitoring stream** for each call (`wss://api.elevenlabs.io/v1/convai/conversations/{conversation_id}/monitor`). It only works once the conversation has started, so the switchboard retries briefly. The spoken lines go to the tab.
- **The outbound call API** (`POST /v1/convai/twilio/outbound-call`) when the advisor starts a swap or approval call. The reply carries the `conversation_id`. The docs disagree on whether it can be missing, so that case is handled.
- **ElevenLabs' settings API** at startup, to point the three agents' MCP server URLs and the webhook at the tunnel's new address.

What the browser uses:

- **The prototype's files.** The switchboard serves the repo's static files, so the page and the live connection share an address.
- **The tab connection** (a WebSocket at `/tab`). It requires the tab key, which is part of the link the start command prints. Only a tab with the key receives tool calls or the private people list.

**Private settings stay out of the repo.** `switchboard/.env` holds the secrets: the ElevenLabs API key, agent ids, phone number id, MCP secret, webhook secret and tab key. `switchboard/people.json` holds Chad's and Hussain's names, numbers and cars. Both are gitignored, with example files committed. On a host, the same values become environment variables.

### The tab

- **Live mode only turns on** when the page is opened from the switchboard's link with the key. Otherwise nothing changes.
- **When it connects,** the tab receives the people list and puts each real person into a story role (Claude's call):
  - **Chad takes Mr. Patel's role:** his name, number, plate, make and model. His car takes over the Jaguar's service history and due items, so the extras story still works.
  - **Hussain takes Ms. Hughes's role:** his car's booking is the one on Friday at 8 AM.
  - **The volunteer takes Ms. Shaw's repair order,** once their details are typed in at the booth.
  - **Without `people.json`,** the invented customers stay as they are.
- **Tool calls run through the same copilot flow as the scripts,** so the room sees the form fill in and the planner change. Each tool call appears in the transcript as an action marker ("Finding a technician…", then what happened), as the scripted calls do now.
- **Spoken lines from the monitoring stream become `line` events,** shown in the call view and in the strip over the planner.
- **Live calls can't be paused or replayed.** Pause is hidden. Restart becomes **Reset**, which puts the schedule, parts and repair orders back as they were when the call began, without replaying the call.
- **Undo and the summary work as now:** at the end, the call summary goes into the copilot, and a logged swap request appears for the advisor.

### The tools

Each tool is one decision the caller makes. Tools check their own order: one called out of turn returns a short error saying what's needed first, and changes nothing. Results come back ready to say, with prices from `L.money`, times from `L.spokenTime` and days as words. The names below show the shape; the builder may merge or split tools, as long as each matches one caller decision and the order lives in code.

**Incoming (service line):**
- `find_customer(plate?)`: who's calling (pre-filled from the caller's number when it's known), their cars, and upcoming bookings.
- `add_customer(name, plate, make, model, year?)`: for unknown callers. Their car has no history, so no extras are offered.
- `start_booking(plate, job_type, day, preferred_time?)`: the job type is one of the five the prototype knows (Brakes, Tires, Major service, Diesel, Diagnostics), and the day falls within the next two weeks. It fills in the booking form and returns what's due and the extras worth offering: name, reason, price including tax, and whether the parts are in stock. If there are none, it says so.
- `find_slot(accepted_extras)`: the best technician and time, when it'll be ready, whether the preferred time was free, whether a swap could free it, and the extras' total.
- `confirm_booking(log_preferred_time)`: books the job and holds or orders the parts. If asked, and a swap is possible, it logs the preferred time as a swap request for the advisor. The acquisition check runs silently afterwards, as it does now.

**Outgoing, swap (to Hussain):**
- `get_swap_options()`: his current booking, and the alternatives that are still free.
- `answer_swap(choice or decline)`: moves both appointments as one change, or changes nothing.

**Outgoing, brake approval (to the volunteer):**
- `get_finding()`: what the technician found, the price including tax, the parts, and when they'd arrive.
- `find_return_slot(day, time_of_day)`: a matched slot after the parts arrive.
- `answer_finding(approve with slot, or decline)`. Approve adds the work to the repair order, orders the parts, books the return visit and sends the (simulated) confirmation text, as one change. Decline marks the finding as declined, so it shows up in the car's history like a past inspection's declined item.

**Built-in ElevenLabs tools:** end call on every agent, and voicemail detection on the outgoing ones, set to hang up without leaving a message.

**Anything else:** the agent says "I can't do that on this line; the service team will call you back."

### The agents

- **Three agents, one per call type,** each connected only to its own MCP endpoint.
- **Their prompts, first messages and settings live in the repo,** in `switchboard/agents/`. A setup command pushes them to ElevenLabs through its API, so they're versioned and reviewable. Settings that can only be set in the dashboard are listed in the setup guide.
- **Dynamic variables** carry the demo's date and time, the store name, and who the call is with: the caller's name and car on incoming calls (from the webhook's reply), and the purpose details on outgoing calls (from the dial request). ElevenLabs requires every variable the agent defines to be sent, so unknown values are sent empty.
- **MCP approval policy: no approval.** The guardrails are in the tools.
- **Every first line says it's the AI assistant** from Orlando service, as the scripts already do.
- **Every prompt says the demo date is the only date.** The model knows the real date and uses it unless told otherwise; the tunnel test showed it won't even call a date tool unprompted.

### An incoming call, step by step

1. Twilio passes the call to ElevenLabs, which posts to `/call-start` while the phone rings.
2. The switchboard asks the tab who the number belongs to, with a short timeout, and tells it to show the ring card.
3. It replies with dynamic variables: the caller's name and car, or empty for an unknown caller.
4. Once the conversation starts, it opens the monitoring stream, and the lines go to the tab.
5. Tool calls arrive at `/mcp/inbound`, go to the tab, and the results come back.
6. When the call ends, the tab ends the call on screen and posts the summary in the copilot, as now.

**If the tab isn't connected, or a call is already live,** the webhook still replies straight away, with a variable telling the agent to apologize, say the service team will call back, and end the call.

### Outgoing calls

- **The swap call:** the advisor's existing Approve button, in live mode, has the switchboard dial Hussain with the swap agent and the swap's details. The ring card reads "Calling Hussain…".
- **The brake approval call:** in live mode, the repair order's existing approve button opens a small form first.
  - The form asks for the volunteer's name and mobile number. Only US and Canadian numbers are accepted.
  - A **"They've agreed to take this call"** box must be checked before the Call button works.
  - Once entered, the number shows only its last four digits.
  - Leaving the form empty plays the scripted Ms. Shaw call instead.
- **No answer, voicemail or busy:** the screen shows "No answer", nothing changes, and the advisor can try again.

### Privacy, consent and recording

- **The volunteer's details live only in the tab's memory.** They're never written to the repo, `people.json`, browser storage or the switchboard's logs. The switchboard's logs mask phone numbers.
  - **Their number is used to dial, then dropped** from the tab when the call ends.
  - **Their name stays on screen until Reset or a reload,** so the room sees the result: the approved repair order ("approved by…"), the return visit on the planner, the transcript and the call summary. Reset and the undo history hold it only in memory too. *(Chad, after the builder check.)*
- **ElevenLabs and Twilio keep call records by default.** So audio recording is turned off for these agents, and conversation history is kept for the shortest time available.
  - **A volunteer's ElevenLabs conversation is deleted by the switchboard through the API** as soon as their call ends, using the API key it already has. Chad's and Hussain's calls are kept, for debugging. *(Claude's call, after the builder check.)*
  - **Twilio's call log, which keeps the number dialled, is cleared after the show,** as a step in the day-of-demo checklist. That way no Twilio credentials need to live on the laptop. *(Claude's call, after the builder check.)*
- **Florida requires everyone's consent to record a call,** and AI-voice calls fall under the TCPA's consent rules (FCC ruling, February 2024). The consent box and the agent's first line cover this for the demo. **Chad checks the wording with legal before NADA.**

### Starting it on the laptop

- **One command** (`npm start` in `switchboard/`) does it all:
  - starts the server on localhost
  - starts the quick tunnel
  - reads the tunnel's new address
  - points the three agents' MCP URLs and the webhook at it
  - checks that ElevenLabs can reach each MCP endpoint
  - prints the link to open, with the tab key

  Ctrl-C stops both. This is development only, so there's no auto-restart.
- **ElevenLabs can't change an MCP server's URL once it's made,** so each server's URL is a workspace secret, and each run updates the secrets. The servers and the agents linked to them never change. The first run makes the secrets and servers; later runs find them by name. *(Found while building step 3.)*
- **The first build step was a small test:** a one-tool MCP server replying in plain JSON through the quick tunnel, called by an ElevenLabs agent. **It passed on 2026-12-03,** so the Dev Tunnels fallback isn't needed.

### Moving to the host

- **The code stays the same.** The settings become environment variables.
- **The host serves the prototype,** and the demo opens the hosted link.
- **There's no tunnel,** and the address is set in ElevenLabs once.
- **The host must be always on,** serve HTTPS, accept incoming WebSockets, and allow outgoing ones.

### Learning MCP

- **The switchboard's code is commented to teach:** what each MCP message is for, and why the replies are plain JSON.
- **The setup guide shows one real exchange:** a `tools/list` and a `tools/call` for one tool, with the request and reply.
- **The guide covers the MCP Inspector** (`npx @modelcontextprotocol/inspector`), for trying the tools without making a phone call.

### The setup guide

The guide goes in `docs/voice-agent-setup.md`. Each step says what it's for:

1. Install Node.js and cloudflared.
2. Create the ElevenLabs API key. Monitoring needs the Agents Write scope.
3. Upgrade Twilio, buy the number, and import it into ElevenLabs.
4. Fill in `.env` and `people.json`.
5. Push the agents.
6. Turn on monitoring and the webhook.
7. Run `npm start` and open the link.
8. Try the tools in the MCP Inspector.
9. Make a test call.

It ends with a checklist for the day of the demo.

### Testing

- **In `tests/scenarios.html`,** the tab's tool layer is called directly, with no switchboard. Checks cover:
  - each call's tools in order
  - out-of-order calls refused with nothing changed
  - the brake decline
  - an unknown caller added
  - the volunteer's number dropped when the call ends, their name gone after Reset, and nothing of theirs in browser storage
  - the scripted stories unchanged
- **In the switchboard,** Node's built-in test runner covers:
  - requests without the right secret are refused
  - MCP replies come back as plain JSON
  - tool calls reach a stand-in tab
  - a missing tab times out into the polite ending
- **The real calls** are tested with a checklist in the setup guide.

## Claude's calls

- Three agents with one MCP endpoint each, rather than one agent with a purpose variable.
- Real people take over story roles, with Chad's car getting the Jaguar's history.
- The switchboard serves the prototype's files, and the tab needs a key to connect.
- Agent prompts and settings live in the repo and are pushed by a setup command.
- Pause hidden and Reset instead of Restart for live calls.
- Real people's numbers show on screen as their last four digits only, as `(•••) •••-0190`. The full number stays in the data for matching.
- A cast car keeps the story car's visit history and shows its own model year. Numbers match with or without the leading `+1`.
- Roles are cast once per page load, so a reconnect doesn't recast them. A second tab with the link takes over, and the first stops rather than taking turns.
- `start_booking` takes no plate: it books the car of the customer `find_customer` or `add_customer` found. A refused tool's message always names the tool to call instead.
- A declined finding is read into the car's history from the repair order each time, so Reset takes it out of the history too.
- A declined finding goes into the car's history.
- Recording off and history kept as briefly as possible.
- A volunteer's ElevenLabs conversation deleted automatically at hang-up; Twilio's log cleared by hand after the show.

## Left to the builder

- Exact tool names, inputs and outputs, within the shape above.
- How monitoring events map to lines, and how to keep lines in order.
- How fast the copilot's form-filling runs in live mode. Each tool call should come back within about 3 seconds.
- File names inside `switchboard/`, and the port.
- How a call that wasn't answered is detected: the monitoring stream's end reason or Twilio's call status.
- Ending a live call from the screen, for Reset during a call or switching to the scripted fallback. The monitoring stream accepts an `end_call` command, so no new credentials are needed.
- Which ElevenLabs settings are set through the API and which in the dashboard.

## Chad's steps

When the build reaches them:

- Install Node.js and cloudflared.
- Create the ElevenLabs API key.
- Upgrade Twilio and buy the number.
- Fill in the private settings.
- Check the consent and recording wording with legal before NADA.
