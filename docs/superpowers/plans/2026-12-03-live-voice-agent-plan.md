# Live voice agent: build plan

Design: [2026-12-03-live-voice-agent-design.md](../specs/2026-12-03-live-voice-agent-design.md)
Research and sources: [2026-12-02-live-voice-agent-notes.md](../specs/2026-12-02-live-voice-agent-notes.md)
Branch: `feature/live-voice-agent`, from `main`.

**Checks:**
- `tests/scenarios.html`, for the prototype.
- `npm test` in `switchboard/`, for the server.
- From step 7, real calls.

Each step leaves the prototype working with the scripted calls unchanged, and the tests passing. Opening `index.html` directly must keep working throughout.

**Chad's steps** are marked ★. They're the accounts, keys and installs only Chad can do. The build stops and asks when it reaches one.

## 0. Before building ★

- Install **Node.js** (the current LTS) and **cloudflared**.
- Create an **ElevenLabs API key** with Agents Write, which monitoring needs.
- Twilio can wait until step 7. A trial account is fine until step 9.
- **Done when:** `node --version` and `cloudflared --version` both print a version, and the key is ready to paste into `switchboard/.env`.

## 1. The tunnel test

This step proves the riskiest assumption before anything is built on it: that ElevenLabs accepts plain JSON replies through a quick tunnel.

- **`switchboard/`**, with `package.json` (the official `@modelcontextprotocol/sdk`) and a minimal server:
  - one MCP endpoint, `/mcp/test`, using streamable HTTP, stateless, with `enableJsonResponse: true`
  - it requires a Bearer secret
  - one tool, `get_demo_date`, returns "Wednesday, November 4, 2026"
- **By hand:**
  - Run `cloudflared tunnel --url http://localhost:8787`.
  - In the ElevenLabs dashboard, add the MCP server (the URL, plus the secret as its Secret Token) to a scratch agent.
  - Ask it the date in the dashboard's test chat.
- **If it fails,** switch to Dev Tunnels and SSE (`enableJsonResponse: false`), and record that in the design.
- **Done when:** the agent says "Wednesday, November 4", and the server log shows the `tools/call` request and its JSON reply.
- **Done 2026-12-03. What we learned:**
  - **JSON replies work.** ElevenLabs negotiated MCP version 2025-11-25, ran `initialize`, `notifications/initialized` and `tools/list`, then `tools/call`. Every reply was `application/json`, and it never opened a GET stream.
  - **Authentication is a workspace auth connection, not a Secret Token field** (the dashboard changed in February 2026). The secret is stored as the workspace secret `MCP_Secret`, and a **Bearer** auth connection uses it. It arrives as `Authorization: Bearer …`.
  - **Turn "Mock tools" off** in the dashboard's test chat, or tool calls never reach the server.
  - **The model knows the real date** and won't call a date tool unless the prompt tells it to. Every agent's prompt has to say the demo date is the only date that counts.
  - **The call-start webhook can be set per agent** on its Security tab, as well as for the whole workspace.

## 2. The switchboard's core

- **Settings:**
  - `switchboard/.env` and `switchboard/people.json`, with committed `.env.example` and `people.example.json`
  - all four are listed in `.gitignore`, along with `node_modules`
  - nothing starts if a secret is missing, and the error names the missing setting
- **Static files:** it serves the repo root, so `http://localhost:8787/` is the prototype.
- **The tab connection** (`/tab`, a WebSocket):
  - It needs the tab key.
  - It sends the people list once connected.
  - It relays requests to the tab and back, matched by id.
  - If no reply comes within 5 seconds, the request fails with a polite error.
  - One tab at a time; a newer tab replaces the older one.
- **Logs** mask phone numbers to their last four digits.
- **`npm test`** (Node's built-in runner) covers:
  - missing or wrong secrets refused
  - MCP replies as JSON
  - a relay to a stand-in tab
  - a timeout when no tab is connected
- **Done when:** `npm test` passes, and the prototype opens from the switchboard's address.
- **Done 2026-12-03.**
  - **18 switchboard tests pass.** They also cover a wrong tab key, a newer tab replacing the older one, events from the tab, the static allowlist (`.env`, `people.json`, `.git` and encoded `..` all get 404) and the settings checks.
  - **The prototype opens from `http://localhost:8787/`** with no console errors, and `tests/scenarios.html` passes 67 of 67 from there.
  - **`npm test` names its folder** (`test/**/*.test.js`). Left to find files on its own, Node's runner also ran `tunnel-test.js`, whose name matches its `*-test.js` pattern, and hung on that server.
  - **Phone masking covers a leading bracket or +.** `(407) 555-0191` was logging as `(•••0191`.

## 3. `npm start` and the ElevenLabs setup

- **Changed while building:** ElevenLabs can't change an MCP server's URL (`PATCH /v1/convai/mcp-servers/{id}` has no `url`). But a URL can be a workspace secret (`url: { secret_id }`), and secrets can be updated. So there's no separate `npm run setup`: `npm start` finds everything by name and makes what's missing, and nothing is saved to `.env`.
- **`npm start`:**
  - starts the server and a quick tunnel, trying again if Cloudflare answers 429
  - waits for the `trycloudflare.com` address and a registered connection in cloudflared's output
  - finds the Bearer auth connection (`GET /v1/workspace/auth-connections`) and the `MCP_Secret` workspace secret
  - finds or makes a URL secret (`aftersales_mcp_url_inbound`, …) and an MCP server (`Aftersales inbound`, …) for each agent: streamable HTTP, auto-approved tools, the Bearer auth connection
  - updates the three URL secrets (`PATCH /v1/convai/secrets/{id}`) and the call-start webhook (`PATCH /v1/convai/settings`, with `MCP_Secret` as its Authorization header)
  - asks ElevenLabs for each server's tools (`GET /v1/convai/mcp-servers/{id}/tools`), which proves it can reach us
  - prints the link to open, with the tab key
  - Ctrl-C stops both
- **Until step 6,** `/mcp/inbound`, `/mcp/swap` and `/mcp/approval` each have only `get_demo_date`.
- **Done when:** `npm start` reports ElevenLabs reaching all three endpoints, the dashboard shows the three servers and the webhook, and the link opens the prototype.
- **Done 2026-12-03.**
  - **38 tests pass,** including the tunnel with a stand-in cloudflared and the ElevenLabs calls against a stand-in API.
  - **The first real `npm start` made the three URL secrets and the three MCP servers,** set the webhook, and ElevenLabs listed `get_demo_date` on all three endpoints. Later runs found them by name and made nothing new.
  - **ElevenLabs accepts a secret as an MCP server's URL, and picks up a new value.** A second run with a new address was reached at that address.
  - **The API key needs ElevenAgents: Write and Workspace: Read,** and nothing else so far.
  - **Cloudflare sometimes refuses a new quick tunnel (429).** `npm start` waits 20 seconds and tries again, and the retry has worked each time so far.
  - **Don't let anyone look the new name up too early.** A new `trycloudflare.com` name takes a couple of seconds to appear in DNS, and a resolver that asks first caches "no such name" for 60 seconds (the SOA's minimum).
    - When `npm start` told ElevenLabs straight away, its workers kept failing for 30 seconds or more. Some requests got through `initialize` and failed on the next one.
    - When our own check looked too early, this laptop's DNS did the same thing for 23 seconds.
    - So `npm start` waits until Cloudflare's own DNS (1.1.1.1) knows the name, then until the address works from here three times in a row, and only then tells ElevenLabs. Now it takes about 15 seconds, and ElevenLabs reaches all three endpoints first time.
  - **Probing a new tunnel directly showed the tunnel itself is solid:** after the first 2 seconds, 57 of 57 rounds succeeded in about 100 ms.
  - **Stopping it leaves no `cloudflared` behind.**

## 4. The tab: live mode and the live call

- **`js/live.js`** (new), loaded after `call-view.js`. It only acts when the page was opened with a key from the switchboard. It:
  - connects, receives the people, and puts them into story roles: Chad as Mr. Patel (his car gets the Jaguar's history), Hussain as Ms. Hughes (Friday 8 AM)
  - shows a small "Live" marker in the top bar while connected
- **`js/call.js`** gets a live entry point beside the scripted ones. It emits the same events (`ringing`, `answered`, `line`, `action`, `update`, `ended`) from switchboard messages, so `call-view.js` and the copilot don't change.
- **Live calls:**
  - Pause is hidden.
  - Restart becomes **Reset**: it restores the snapshot taken when the call began, and doesn't replay.
  - Reset during a call asks the switchboard to end the call, using the monitoring stream's `end_call`.
- **Tests:** a live call driven by stand-in messages, with no switchboard. Lines appear, action markers update, Reset restores the schedule, and the scripted tests are unchanged.
- **Done when:** the tests pass, and opening the switchboard's link shows "Live" and the real people in their roles.
- **Done 2026-12-03.**
  - **71 of 71 pass on the scenarios page:** the 67 scripted checks unchanged, plus 4 live ones driven by stand-in messages (roles cast; a call from the cast caller; Reset during a call; a new caller who hangs up while it rings).
  - **Opened from the switchboard's link with the example people,** the top bar shows Live, Ms. B. Example has the Friday 8 AM card, and the scripted Patel call and swap play with the stand-ins in their roles. The real people need Chad's own `switchboard/people.json`.
  - **The messages step 7 must send** (written out at the top of `js/live.js`):
    - one request, `call-ringing` `{ conversationId, direction, number or role }`. It rings and replies with who it is (`{ accepted, caller }`), so the webhook needs no separate lookup first. It replies `accepted: false` if a call is already on.
    - events `call-answered`, `call-line` `{ speaker, text }` and `call-ended`, each with the `conversationId`. Events for any other conversation are ignored.
    - from the tab, the event `call-reset` `{ conversationId, wasOn }` when the advisor presses Reset. If `wasOn`, the switchboard ends the call.
  - **The key leaves the address bar** as soon as the page reads it, and is kept for that browser tab only, so a reload stays live. Pasting the link into a tab already showing the prototype works too, although only the part after `#` changes and the page doesn't reload.
  - **A second tab with the link takes over,** and the first shows "Live in another tab" and stops, rather than the two taking turns. If the switchboard stops, the marker shows Offline and the tab retries, backing off to every 10 seconds.
  - **Real numbers show only their last four digits** on screen, as `(•••) •••-0190`. The full number stays in the data, for matching and for the agent.
  - **A cast car keeps the story car's visit history** and shows its own model year.

## 5. The tools, in the tab

- **`js/live-tools.js`** (new): the task-sized tools from the design, built on the existing steps in `call.js`'s `TOOLS`, which `Call` exposes for this.
  - **Incoming:** `find_customer`, `add_customer`, `start_booking`, `find_slot`, `confirm_booking`
  - **Swap:** `get_swap_options`, `answer_swap`
  - **Approval:** `get_finding`, `find_return_slot`, `answer_finding`
- **Per conversation:**
  - Each call keeps its own state, keyed by conversation id.
  - A tool called out of turn returns what's needed first, and changes nothing.
- **Results are ready to say:**
  - prices from `L.money`
  - times from `L.spokenTime`
  - days as words, with the demo date
- **Guardrails in code:**
  - only the five job types
  - days within two weeks
  - outgoing tools only for a call the advisor started
  - each apply happens once
- **Each call shows its actions** as markers in the transcript ("Finding a technician…", then what happened), like the scripts. The copilot's form-filling runs faster in live mode, so each tool replies within about 3 seconds.
- **Tests:**
  - each call's tools in order
  - out-of-order calls refused with nothing changed
  - an unknown caller added
  - a wrong job type refused
  - the brake decline marks the finding and adds it to the car's history
- **Done when:** the tests pass, and calling the tools from the console fills in the booking on screen.
- **Done 2026-12-03.**
  - **79 of 79 pass on the scenarios page,** including 8 for the tools: a booking for the cast caller, wrong input, tools out of turn, a new caller, the swap call, the brake decline, the brake approval, and timing. Across 45 tool calls the slowest took 2.5 seconds.
  - **From the console,** `Live.tool('start_booking', …)` on a live call fills in the copilot's form on screen, and the rest of the tools book Mr. Patel with John on Friday at 9:30 AM, with the swap request after the call, as in the script.
  - **What step 6 lists** (names and inputs; the descriptions and schemas are step 6's):
    - incoming: `find_customer {}`, `add_customer { name, plate, make, model, year? }`, `start_booking { job_type, day, preferred_time? }`, `find_slot { accepted_extras: [ids] }`, `confirm_booking { log_preferred_time? }`
    - swap: `get_swap_options {}`, `answer_swap { option | decline }`
    - approval: `get_finding {}`, `find_return_slot { day, time_of_day? }`, `answer_finding { approve }`
    - `start_booking` takes no plate: it books the car of the customer found or added. `find_slot` takes the extras' ids from `start_booking`'s result.
    - A day can be a date (`2026-11-06`), "today", "tomorrow" or a weekday (the next one). A time can be "8 AM", "2 PM", "first thing" (8 AM), "morning", "afternoon" or "as soon as possible". Jobs start between 8 AM and 5 PM.
  - **The tab's side of a tool call:** the request `tool { conversationId, name, args }`. Its result is what the agent hears. A refusal comes back as the reply's error, so step 6 should return that message as an MCP tool error (`isError: true`), for the agent to read.
  - **Each call's state lives on its live call,** not in a separate table by conversation id: the tab has one call at a time, and the switchboard's `conversationId` already picks it out.
  - **Steps 8 and 9 pass what the call is about** when they start it: `context: { swap }` for the swap call, and `context: { ro, finding, price }` for the approval.
  - **After a live call,** the tab does what the scripts do in their last steps: logs the swap request, marks it done, and sends the confirmation text.
  - **A declined finding is a repair order change,** and the car's history reads declined work from the repair orders each time. So Reset takes the decline out of the history too.
  - **Tools on one call run one at a time,** because the copilot can only do one thing at a time.
  - **Live call summaries say they were real calls,** not "Simulated call".

## 6. The MCP endpoints

- **`/mcp/inbound`, `/mcp/swap`, `/mcp/approval`:** each lists only its own tools, with a name, a description and an input schema. Each call is relayed to the tab, which returns the tab's result as the reply.
- **Learn by Doing:** Chad writes `start_booking`'s description and input schema, marked `TODO(human)`. That text is all the model reads to decide when to call the tool and what to pass. It covers how it should ask for a missing day, what "first thing" means, and what to do if the job type isn't one of the five.
- **The MCP Inspector** (`npx @modelcontextprotocol/inspector`) is how this is tried without a phone.
- **Done when:**
  - the Inspector lists each endpoint's tools
  - `start_booking` called from the Inspector fills in the form in the open tab
  - `npm test` covers the tool lists
- **Done 2026-12-03.**
  - **`npm test`: 44 of 44.** Each endpoint lists only its own tools, and every tool and input has a description. A relay passes the conversation id and returns the tab's answer. A refusal comes back word for word as an MCP tool error. With no tab, the agent is told to offer a callback. The caller's name and plate never reach the log.
  - **From the Inspector,** `tools/list` shows each endpoint's tools. `find_customer`, then `start_booking` with "major service", "Thursday the 12th" and "first thing", fills in a booking for Thu, Nov 12, 8 AM in the open tab. "Bodywork" comes back with the tab's "offer to have the service team call back".
  - **The tools' text is in `switchboard/lib/tools.js`.** Chad handed the Learn by Doing back, so I wrote `start_booking`'s. It tells the agent to:
    - ask for a missing day before calling
    - read the day back
    - map what the caller says to the five jobs
    - treat "early" as "first thing"
  - **`job_type` is a string, not an enum,** so a job we don't do reaches the tab and its callback refusal, instead of the SDK's bare "Invalid arguments".
  - **The agent passes days as the caller said them,** not as dates it works out: the demo's calendar is November 2026, and the model's isn't. Trying this found that `whichDay` read "Thursday, November 12" as the next Thursday, a week early. That's how `get_finding` says return days, so it now reads days of the month first. 80 of 80 pass on the scenarios page.
  - **The live tab has to stay in front.** With the Browser pane hidden, the browser slowed the tab's timers and `start_booking` took over 10 seconds. The agent was told to offer a callback, and the tab still filled in the booking. On the day, a timeout during `confirm_booking` would book the car while the agent apologizes. This goes on step 10's checklist.
  - **For step 7:** `createSwitchboard()` returns `calls`, where `/call-start` records each agent's conversation id. While it's null, the tab uses the call on screen, which is how the Inspector works with no phone.

## Before 7: calls from the ElevenLabs dashboard

Until there's a phone number, the inbound agent is tried from its page in the ElevenLabs dashboard. This is for building only, not the demo. The design is in `docs/superpowers/specs/2026-12-03-dashboard-test-calls-design.md`.

- **A dashboard conversation skips the call-start webhook,** so the agent's first `find_customer` starts the call on screen, as the story's caller. A dashboard call still on screen ends first.
- **End call,** on the call view and on the strip over the planner, ends it like a hang-up. The dashboard doesn't say when its call ends.
- **The inbound agent's prompt, first message and dashboard settings** are in `switchboard/agents/inbound.md`, for Chad to paste in. Step 7's setup command will push the same file.
- **★ Chad:** make the agent in the dashboard from that file, and attach the "Aftersales inbound" MCP server.
- **Done when:** a dashboard conversation books Friday with extras, and the screen matches what was said.

## 7. Incoming calls, end to end

- **The agents:**
  - prompts and first messages in `switchboard/agents/` (inbound, swap, approval), plus their settings: voice, end call, no approval needed for MCP, audio recording off, the shortest history
  - `npm run setup-agents` creates or updates them through the API, and records their ids
  - anything only the dashboard can set goes in the guide
- **The call-start webhook** (`/call-start`). It:
  - asks the tab who the number belongs to (1-second timeout)
  - tells the tab to ring
  - replies with every dynamic variable the agent defines: demo date and time, store, caller name, title and car, or empty if unknown
  - if the tab is missing or a call is live, replies with the "service team will call back" variable instead
- **The monitoring stream:**
  - opened once the conversation starts, retrying briefly
  - spoken lines go to the tab in order
  - its end goes to the tab as the call's end
- **★ Chad:**
  - Import the Twilio number into ElevenLabs. A trial works if his phone is verified.
  - Turn on monitoring and the webhook in the dashboard.
- **Done when:**
  - Chad calls the number from his phone and is greeted by name.
  - He books Friday with extras, and the screens match what was said.
  - Asking for 8 AM logs the swap request.
  - With the tab closed, the agent ends the call politely.
- **Done 2026-12-04.** Chad called the Twilio number from his phone, and it all worked: Erin greeted him by name, and the call booked and logged the swap request.
  - **Found on that call:** it arrived while the prototype was on the Applications screen. The call view opened, but that screen's page style kept the copilot panel and the menu hidden. So the room would have seen the transcript, but not the copilot filling in the booking. **Fixed:** a live call that rings anywhere outside Service, on the Applications screen or in BI, opens Service first. The scenarios page checks it, and now has 84 checks.
  - **`/call-start`** (`switchboard/lib/callstart.js`) rings the tab and replies with two variables, `opening_question` and `call_note`:
    - A number on file hears "Am I speaking with Mr. Example?"
    - A number not on file hears "How can I help?"
    - With no tab, another call on screen, or no answer, the agent apologizes. Its call note says to use only `end_call`.
  - **Changed from the plan above:**
    - Only two variables are sent. The date is already in the prompt, and `find_customer` gives the name and car.
    - The tab gets 2 seconds, not 1. ElevenLabs waits anyway, and a background tab can be slow.
  - **The monitor** (`switchboard/lib/monitor.js`):
    - ElevenLabs accepts the socket first, then closes it with a reason. So a call counts as watched once its first event arrives.
    - It tries every second for 30 seconds, and stops at once if monitoring is off.
    - The socket closing is the end of the call. The lines are never logged.
  - **End call and Reset on screen hang up the phone,** through a `call-hung-up` event and ElevenLabs' `end_call` command. Phone calls offer End call too, in case monitoring doesn't work.
  - **`npm run setup-agents`** (`switchboard/lib/agents.js`) makes or updates the agents from `switchboard/agents/*.md`.
    - It sets only these:
      - the name, first message and prompt
      - the MCP server and End call
      - the variables' placeholders, for dashboard test calls
      - monitoring on, "fetch initiation data" on, and audio recording off
    - The voice and LLM stay as picked in the dashboard.
    - `--check` changes nothing and lists what would change.
    - After an update, it checks that ElevenLabs took every change and that nothing else moved.
    - It finds agents by name, so no ids are stored.
    - Only the inbound agent so far. Swap and approval come with steps 8 and 9.
  - **The first message names Erin as "the AI assistant" again.** The version pasted into the dashboard had dropped it.
  - **Monitoring works on this account,** though the docs say Enterprise. Before `setup-agents`, the monitor was refused as "not enabled for this agent". After it, the monitor connects, and its first message is `{"type":"connected","error":null}`. A call counts as watched from that message. Without monitoring, the call would still work, but its lines wouldn't show and End call would end it.
  - **`setup-agents` ran on 2026-12-04,** and a second `--check` found nothing to change.
  - **Tests:**
    - `npm test`: 75 of 75.
    - The scenarios page: 83 of 83.
    - A simulated call against the real tab: a throwaway switchboard with made-up secrets, and a stand-in for the monitor. It booked Friday 9:30 AM with extras, logged the 8 AM swap request, and ended from the phone's side.
  - **Chad's setup, all done:**
    - `setup-agents` was run.
    - The Twilio number is imported and assigned to "NADA Aftersales Inbound".
    - `people.json` has his details, with `spoken` set so Erin says his name the way he does.

## 8. The swap call

- **The advisor's Approve**, in live mode, has the switchboard place the outbound call (`POST /v1/convai/twilio/outbound-call`) with the swap agent and the swap's details as dynamic variables. It reads `conversation_id` and handles it being missing.
- **The ring card** reads "Calling Hussain…", then the call plays as an incoming one does.
- **No answer, voicemail or busy:** "No answer" shows, nothing changes, and the swap card can be approved again.
- **★ Chad:** add Hussain's number as a verified caller ID while on the Twilio trial.
- **Done when:**
  - Hussain's phone rings.
  - Agreeing moves both appointments as one change.
  - Saying no changes nothing.
  - An unanswered call shows "No answer".
- **Done 2026-12-04.** The roles in `people.json` have swapped since this was written. The swap customer is now the person whose number the Twilio trial was set up with, so it's already verified.
  - **The real call:** the advisor approved the swap in live mode, and the swap customer's phone rang. Erin offered the two free times, and the customer chose Saturday at 8 AM. Both bookings moved as one change, and the swap card was marked done. The call lasted 54 seconds, and all 8 lines showed on screen.
  - **Seen on that call:** the monitor connected as soon as the call was dialed, before anyone picked up. That confirms the choice below: an outgoing call counts as answered when its first line is spoken, not when the monitor connects.
  - **Not tried on a real phone yet:** saying no, and a call nobody answers. Both are checked on the scenarios page and in a simulated call through the real tab.
  - **Who places the call.** The tab owns the call:
    - Approve shows "Calling …" at once.
    - It then asks the switchboard for the call, with a new tab-to-switchboard request, `place-call`.
    - The switchboard dials only the `swap` number in `people.json`, never a number the tab sends.
  - **The switchboard** (`switchboard/lib/outbound.js`):
    - It finds the swap agent by its name in `agents/swap.md`.
    - It calls from the Twilio number: the only one imported, or `ELEVENLABS_PHONE_NUMBER_ID` if there are several.
    - The phone rings for 30 seconds.
    - Its variables are `customer_title` (the `spoken` name if there is one) and `car`.
  - **Following the call:**
    - The monitor shows its lines, as for an incoming call. It's started again if it gives up while the phone rings.
    - The conversation is checked every 2 seconds for its end and `call_result`.
    - The first line said answers the call on screen. The monitor connecting doesn't, because it can connect while the phone still rings.
  - **No answer, busy, voicemail or failed** end the call as "No answer":
    - It shows on the ring card for 4 seconds, and on the call's badge.
    - Nothing runs after the call.
    - The swap card goes back to waiting, with a note saying why, so it can be approved again.
    - A call that can't be placed (no swap agent yet, say) shows "Couldn't call", the same way.
  - **The swap agent** hangs up on voicemail without leaving a message, through ElevenLabs' voicemail detection tool.
  - **Reset or End call while it rings,** before ElevenLabs has said which conversation it is: the call is hung up as soon as the switchboard replies. Reset also puts the swap card back to waiting.
  - **Saying no** finishes the swap card ("The swap didn't go ahead, so nothing moved"), as in the scripted call.
  - **`setup-agents`** now reads per-agent settings:
    - "fetch initiation data" is on for the inbound agent only.
    - Voicemail detection is on for the swap agent only.
    - A new agent can start with another's voice and LLM (`voice_from`), so the swap call sounds like the same Erin.
  - **Tests:**
    - `npm test`: 98 of 98.
    - The scenarios page: 86 checks. Two are new: the live swap call answered with a yes, then no answer, a call that couldn't be placed, voicemail, Reset while ringing, and a no.
  - **`setup-agents` ran on 2026-12-04** and made "NADA Aftersales Swap". A second `--check` found nothing to change on either agent. Read back from ElevenLabs:
    - The swap agent has the inbound agent's voice, voice model, LLM and language.
    - Voicemail detection is on, with no message.
    - Monitoring is on, "fetch initiation data" is off, and audio recording is off.
    - The Twilio number supports outgoing calls, and stays assigned to the inbound agent. The outgoing call names the swap agent itself.
  - **The real call was made on the Twilio trial,** so Twilio's trial message played first and asked for a key press before Erin spoke.
  - **Chad's setup, all done:**
    - `setup-agents` was run.
    - Both agents keep conversations for 1 day, set under **Privacy**. `setup-agents` doesn't own that setting, so a later run leaves it alone.
    - The Twilio account was upgraded from the trial on 2026-12-04. Outgoing calls no longer play the trial message, and the numbers called no longer need verifying.

## 9. The brake approval call, with a volunteer

- **The form** (live mode only), opened by the repair order's approve button:
  - name, mobile number (US or Canadian only) and the "They've agreed to take this call" box
  - the Call button only works once the box is checked
  - the number shows its last four digits once entered
  - leaving it empty plays the scripted Ms. Shaw call
- **The call:**
  - outbound, with the approval agent
  - the volunteer's name goes onto Ms. Shaw's repair order in memory
  - yes or no runs through `answer_finding`
- **After hang-up:**
  - the number is dropped from the tab
  - the switchboard deletes the ElevenLabs conversation through the API
  - the name stays on screen until Reset or reload
- **★ Chad:** upgrade the Twilio account before calling an unverified number. **Done 2026-12-04,** with step 8.
- **Tests:**
  - the form's rules: consent required, number masked, US and Canadian numbers only
  - the number dropped at hang-up
  - the name gone after Reset
  - nothing of the volunteer's in `localStorage` or `sessionStorage`
- **Done when:**
  - a volunteer's phone rings
  - yes orders the parts and books the return visit; no records the decline
  - the conversation no longer appears in ElevenLabs' history
  - the tests pass
- **Built 2026-12-04. The real call is still to do.**
  - **The form** (`js/volunteer.js`):
    - Empty, its button says "Play the scripted call". With a name, it says "Call Jordan", and works once the number is a US or Canadian one and the box is checked.
    - The number is checked and masked as soon as the field is left: `(•••) •••-0177`.
    - Until Call is pressed, the full number is kept only inside the form's code. It isn't in the page, the app's state or browser storage.
    - The fields have autocomplete off and aren't in a `<form>`, so the browser doesn't offer to save them.
    - "US or Canadian" means 10 digits, or 11 starting with 1. The area code and the exchange start with 2 to 9. Caribbean and Bermuda area codes share +1 but are international calls, so they're refused, as is 900.
    - For a second try, the form keeps the name until Reset, but the number must be typed again.
  - **The number is dropped earlier than planned:** as soon as the switchboard has it, not at hang-up.
  - **The call** (`Live.callVolunteer`):
    - "Calling Jordan Lee…" shows at once.
    - The tab asks the switchboard with `place-call`: the number, and the name and car as the agent's variables.
    - While the call is on, the volunteer takes over Ms. Shaw's repair order and planner card, with their name and the masked number. The tools then treat them as the customer: they approve or decline, and get the text.
    - **No answer, or a call that can't be placed:** Ms. Shaw is put back at once. Otherwise a second try would save the volunteer as the call's starting point, and Reset would keep their name.
    - **Reset** puts Ms. Shaw back and forgets the volunteer. The call's context and its hang-up are cleared too, so the name isn't kept in memory either.
  - **The switchboard:**
    - It checks the number again, US or Canadian only. Its error messages show only a number's last four digits.
    - Its log says "Calling the volunteer for the approval call", with no name and no number.
    - Once the call ends, answered or not, it deletes the conversation with `DELETE /v1/convai/conversations/{id}`. It waits until ElevenLabs has finished processing the call, then reads it back to make sure it's gone.
    - The log then says "Deleted the volunteer's conversation from ElevenLabs". If that fails, or the switchboard is stopped first, it says to delete it in the dashboard, under **Conversations**.
    - Swap and incoming conversations aren't deleted: they're kept for the 1 day set under **Privacy**.
  - **The approval agent** (`switchboard/agents/approval.md`):
    - named "NADA Aftersales Approval", with the "Aftersales approval" MCP server, End call, and voicemail detection with no message
    - it starts with the inbound agent's voice and LLM
    - The live switchboard serves `/mcp/approval`, and ElevenLabs reaches its three tools.
  - **`setup-agents` ran on 2026-12-04** and made "NADA Aftersales Approval". It left the inbound and swap agents alone, and a second `--check` found nothing to change on any of the three. Read back from ElevenLabs:
    - It has the same voice, voice model, LLM and language as the other two.
    - End call and voicemail detection are on, with no voicemail message.
    - Monitoring is on, "fetch initiation data" is off, and audio recording is off.
    - It started by keeping conversations forever, ElevenLabs' default. With Chad's go-ahead, they're now kept for 1 day, like the other two. This was set through the API, sending the agent's privacy settings back with only `retention_days` changed. A read-back showed nothing else on the agent had changed.
    - The Twilio number stays assigned to the inbound agent. Each outgoing call names its own agent.
    - The running switchboard didn't need restarting: it looks an agent up on its first call.
  - **Tests:**
    - `npm test`: 106 of 106. New:
      - which numbers count as US or Canadian
      - deleting a volunteer's conversation: it waits for processing, deletes anyway if processing never finishes, and reports a refusal
      - an approval call dials the volunteer, logs nothing of theirs, and is deleted afterwards, answered or not; a swap call isn't deleted
      - a refused number shows only its last four digits
    - The scenarios page: 89 checks. Three are new:
      - the form's rules
      - a yes, with the number nowhere and the name gone after Reset
      - busy, a second try, a call that couldn't be placed, then Reset
    - A simulated call through the real tab, with a stand-in switchboard: busy, then a no, then Reset and a yes. Each conversation was deleted afterwards. After Reset, nothing of the volunteer's was left in the tab.
  - **★ Chad, still to do:**
    - Make the real call, to a volunteer or to your own phone. Then check that ElevenLabs' history no longer shows it.

## 10. The guide, the README, a walkthrough

- **`docs/voice-agent-setup.md`:** the steps from the design, each saying what it's for. It also covers:
  - one real `tools/list` and `tools/call` exchange, with the request and reply
  - the MCP Inspector
  - what changes when moving to a host
  - a day-of-demo checklist, including clearing Twilio's call log afterwards and the legal check
- **README:**
  - a "Live calls" section linking to the guide
  - the new files in the file table
  - the new test count
- **A walkthrough:** all three live calls, the scripted fallback, Reset, and the tab-closed failure. No console errors.
- **Commit on the branch.** Push only when asked.
