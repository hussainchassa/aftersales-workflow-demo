# Live voice agent: decisions so far

Date: 2026-12-02
Status: brainstorm done. The design is [2026-12-03-live-voice-agent-design.md](2026-12-03-live-voice-agent-design.md); these notes keep the research and sources. It resumed on 2026-12-03, after the [US conversion](2026-12-02-us-conversion-design.md) was merged; that came first because the agent reads out prices, plates and times from the prototype's data.

## Why

A demo at **NADA in February 2027**, if we choose to do it. An ElevenLabs voice agent (free Enterprise access) is connected to the prototype through MCP. It answers and makes real phone calls, and it changes the prototype live as it talks. Chad also wants to learn how to build MCP servers for future work. The deliverables include a step-by-step setup guide in the repo.

## Decided

- **Real phone calls both ways,** through a Twilio US number imported into ElevenLabs.
  - **Incoming:** Chad calls in as himself, about his own car.
  - **Outgoing:** after the advisor approves a swap, the agent phones **Hussain** to move his appointment. This replaces the Patel and Hughes swap story in the live version.
  - **Outgoing, brake approval (2026-12-03):** Ms. Shaw's call goes live too. The agent asks the customer to approve the technician's finding, orders the parts and books the return visit. Today's script only has the "yes" path; a live caller can say no or ask questions, so the live version needs a decline too. A **third person** answers it, so nobody gets two calls about two different cars.
  - **A volunteer from the audience (demo moment).** At the booth, someone (a dealer, say) agrees to take the call. The advisor types their name and mobile number on screen, and the agent phones them about the car in the shop. Claude's call: they take over the Volvo XC40's repair order under their own name, so the finding and the $720 price stay as tested. Ms. Shaw stays the default when nobody is entered.
  - **Their details are never saved.** They live in the page's memory only: not in the repo, not in the private settings file, not in browser storage. They go when the call ends or the page reloads.
  - **The number is masked on screen** once entered (last four digits only), since the screen faces the audience.
  - **They agree first.** The form has a "They've agreed to take this call" box, and the call can't start until it's checked. AI-voice calls fall under the TCPA's consent rules (FCC ruling, February 2024). The agent already says it's an AI assistant in its first line. Worth a check with whoever handles legal before NADA.
  - **US and Canadian numbers only** (Claude's call), since the Twilio number is American.
  - **If nobody answers,** people don't always pick up unknown numbers. The advisor tells them to expect a call from a 407 number. ElevenLabs' voicemail detection hangs up instead of leaving a message, the screen shows "No answer", and the advisor can try again.
  - **The Twilio account must be upgraded** (Chad's step, it costs money). Trial accounts can only call up to five numbers verified in advance.
- **A live transcript on screen.** It comes from ElevenLabs' real-time monitoring stream (Enterprise). Lines feed the existing transcript view, and tool calls show as its action markers.
- **A cloud-hosted switchboard,** developed locally first. It's a small Node.js server (Claude's call) that:
  - is the MCP server ElevenLabs calls for tools
  - opens the monitoring stream with the API key, which stays server-side
  - holds a live connection to the prototype tab and passes tool calls in
  - asks ElevenLabs to dial out when the advisor approves

  It goes on an always-on host, not a free tier that sleeps. Options considered: a laptop with a tunnel (used for development only), and moving the prototype's data server-side (rejected as too big).
- **Local until hosting is ready (2026-12-03).** Chad has no access to the hosting platform yet, so the switchboard runs on his laptop for now. The laptop setup is for development only: the NADA demo runs on the host, so hosting must be ready before February.
  - **Tunnel: no new accounts (Chad, 2026-12-03).** Not ngrok.
    - **Chosen: Cloudflare quick tunnel, no sign-up.** It doesn't carry SSE, so the switchboard answers MCP requests as plain JSON. The MCP spec allows this and requires clients to accept it; the TypeScript SDK's `enableJsonResponse` turns it on. The address changes every run, so the start script updates the MCP server URL and the webhook URL (`PATCH /v1/convai/settings`) through ElevenLabs' API. (Later: an MCP server's URL can't be changed, so it's kept in a workspace secret that can. See the plan, step 3.) Needs a quick test that ElevenLabs accepts JSON replies.
    - **Fallback if that test fails: Microsoft Dev Tunnels,** signed in with Chad's existing GitHub account. The address stays fixed, but the login expires every few days, and how it handles SSE isn't documented.
  - Because it's development only, a start script is enough; no auto-restart or monitoring.
  - **Only two endpoints need a public URL,** because ElevenLabs' cloud calls them: the MCP server and the call-start webhook (below). Both are on the same server, behind the same tunnel. Opening the monitoring stream and asking ElevenLabs to dial out are outgoing requests, and the prototype tab is on the same laptop.
  - **SSE through the tunnel:** ElevenLabs talks to MCP servers over SSE or streamable HTTP. Cloudflare's quick tunnels buffer SSE, which rules them out unless the switchboard replies in plain JSON (above).
  - **Both endpoints are protected by a secret,** sent by ElevenLabs as a request header (the MCP Secret Token becomes the Authorization header; the webhook takes header secrets).
  - **Moving to the host later only changes the URL** set in ElevenLabs. The server code stays the same.
  - **Node.js isn't installed on the laptop yet.**
- **How the switchboard finds each call (researched 2026-12-03).** It needs each call's conversation id to open the right monitoring stream (which only works once the conversation has started).
  - **Incoming:** turn on the agent's conversation initiation webhook. When Twilio receives a call, ElevenLabs posts `caller_id`, `called_number`, `call_sid`, `agent_id` and `conversation_id` to the switchboard, in parallel with the ringing. The switchboard can also answer with dynamic variables, such as the caller's name and car from the prototype, so the agent greets them by name in its first line. The docs give no timeout, only "respond within a reasonable timeout period", so the reply must be fast.
  - **Outgoing:** the switchboard starts the call itself (`POST /v1/convai/twilio/outbound-call` with `agent_id`, `agent_phone_number_id`, `to_number`), and the reply carries `conversation_id` and `callSid`. The docs disagree on whether those can be missing, so handle both. The person's name, car and finding go in as dynamic variables in `conversation_initiation_client_data`.
  - **Inside tools:** ElevenLabs also has system variables (`system__conversation_id`, `system__caller_id`). Whether MCP tool calls can carry them isn't documented, so the switchboard shouldn't rely on it.
- **Guardrails:** the caller can only do what the prototype has built.
  - **Tools for:** looking up the caller and car, booking (the five job types, with matching and alternatives), offering extras for cars with history, logging a taken preferred time as a swap request, and approving or declining a technician's finding on a repair order (ordering its parts and booking the return visit when approved).
  - **No tools for anything else.** Anything outside that gets a plain "I can't do that on this line, the service team will call you back".
  - **The swap call stays advisor-approved.** The acquisition check still runs silently after bookings.
- **Unknown callers:** the agent takes their name, plate, make and model, and creates a customer and car record, so a repeat call is recognised. No extras are offered, since there's no history. Records last until the page reloads.
- **Private data stays out of the public repo.** Real names, phone numbers and plates for Chad and Hussain go in a private settings file on the demo machine. The volunteer's details are typed in at the booth and never saved. Invented customers remain the defaults.
- **Texts stay simulated.** Real SMS from a US number needs carrier registration, so only calls are real.
- **The scripted calls stay** as a one-click fallback.

## Still open

- Which cloud host to use, once Chad has access.
- **Chad's steps, when the build needs them:** install Node.js; install the tunnel tool; upgrade the Twilio account and buy the number (Chad will do it when needed); create the ElevenLabs API key; check the consent wording with legal.
- Approaches, then the full design and builder check.

## Sources checked (2026-12-02)

- [ElevenLabs: Model Context Protocol](https://elevenlabs.io/docs/eleven-agents/customization/tools/mcp)
- [ElevenLabs: MCP approval policies](https://elevenlabs.io/docs/eleven-agents/api-reference/mcp/approval-policies/create)
- [ElevenLabs: Twilio native integration](https://elevenlabs.io/docs/eleven-agents/phone-numbers/twilio-integration/native-integration)
- [ElevenLabs: Outbound call via Twilio](https://elevenlabs.io/docs/api-reference/conversations/twilio-outbound-call)
- [ElevenLabs: Real-time monitoring](https://elevenlabs.io/docs/eleven-agents/guides/realtime-monitoring)
- [Cloudflare: Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) (checked 2026-12-03: no SSE, new hostname each run)
- [ngrok: Using ngrok with MCP](https://ngrok.com/docs/using-ngrok-with/using-mcp) (checked 2026-12-03)
- [ElevenLabs: Twilio personalization](https://elevenlabs.io/docs/eleven-agents/phone-numbers/twilio-integration/customising-calls) (checked 2026-12-03: webhook fields include `conversation_id`)
- [ElevenLabs: Dynamic variables](https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables) (checked 2026-12-03)
- [ElevenLabs: Outbound call via Twilio](https://elevenlabs.io/docs/eleven-agents/api-reference/twilio/outbound-call) (checked 2026-12-03, through search results; the page refused a direct fetch)
- [ElevenLabs: Voicemail detection](https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/voicemail-detection) (checked 2026-12-03)
- [Twilio: Free trial limits](https://www.twilio.com/docs/usage/trials) (checked 2026-12-03: trial calls only to verified numbers)
- [MCP spec: Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports/streamable-http) (checked 2026-12-03: servers may reply with plain JSON)
- [ElevenLabs: Update MCP server](https://elevenlabs.io/docs/api-reference/mcp/update) and [Update settings](https://elevenlabs.io/docs/eleven-agents/api-reference/workspace/update) (checked 2026-12-03)
- [Microsoft: Dev tunnels CLI](https://learn.microsoft.com/en-us/azure/developer/dev-tunnels/cli-commands) (checked 2026-12-03)
- [FCC: AI-generated voices in robocalls](https://www.fcc.gov/document/fcc-makes-ai-generated-voices-robocalls-illegal) (February 2024 ruling, checked 2026-12-03)
