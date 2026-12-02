# Live voice agent: decisions so far

Date: 2026-12-02
Status: brainstorm paused, not a design yet. It resumes after the [US conversion](2026-12-02-us-conversion-design.md), which comes first because the agent reads out prices, plates and times from the prototype's data.

## Why

A demo at **NADA in February 2027**, if we choose to do it. An ElevenLabs voice agent (free Enterprise access) is connected to the prototype through MCP. It answers and makes real phone calls, and it changes the prototype live as it talks. Chad also wants to learn how to build MCP servers for future work. The deliverables include a step-by-step setup guide in the repo.

## Decided

- **Real phone calls both ways,** through a Twilio US number imported into ElevenLabs.
  - **Incoming:** Chad calls in as himself, about his own car.
  - **Outgoing:** after the advisor approves a swap, the agent phones **Hussain** to move his appointment. This replaces the Patel and Hughes swap story in the live version.
- **A live transcript on screen.** It comes from ElevenLabs' real-time monitoring stream (Enterprise). Lines feed the existing transcript view, and tool calls show as its action markers.
- **A cloud-hosted switchboard,** developed locally first. It's a small Node.js server (Claude's call) that:
  - is the MCP server ElevenLabs calls for tools
  - opens the monitoring stream with the API key, which stays server-side
  - holds a live connection to the prototype tab and passes tool calls in
  - asks ElevenLabs to dial out when the advisor approves

  It goes on an always-on host, not a free tier that sleeps. Options considered: a laptop with a tunnel (used for development only), and moving the prototype's data server-side (rejected as too big).
- **Guardrails:** the caller can only do what the prototype has built.
  - **Tools for:** looking up the caller and car, booking (the five job types, with matching and alternatives), offering extras for cars with history, and logging a taken preferred time as a swap request.
  - **No tools for anything else.** Anything outside that gets a plain "I can't do that on this line, the service team will call you back".
  - **The swap call stays advisor-approved.** The acquisition check still runs silently after bookings.
- **Unknown callers:** the agent takes their name, plate, make and model, and creates a customer and car record, so a repeat call is recognised. No extras are offered, since there's no history. Records last until the page reloads.
- **Private data stays out of the public repo.** Real names, phone numbers and plates for Chad and Hussain go in a private settings file on the demo machine. Invented customers remain the defaults.
- **Texts stay simulated.** Real SMS from a US number needs carrier registration, so only calls are real.
- **The scripted calls stay** as a one-click fallback.

## Still open

- Whether Mrs Shaw's parts-approval call also goes live, or stays scripted.
- How the switchboard learns an incoming call's conversation id, so it can open the right monitoring stream. Check ElevenLabs' hooks.
- Which cloud host to use.
- Approaches, then the full design and builder check.

## Sources checked (2026-12-02)

- [ElevenLabs: Model Context Protocol](https://elevenlabs.io/docs/eleven-agents/customization/tools/mcp)
- [ElevenLabs: MCP approval policies](https://elevenlabs.io/docs/eleven-agents/api-reference/mcp/approval-policies/create)
- [ElevenLabs: Twilio native integration](https://elevenlabs.io/docs/eleven-agents/phone-numbers/twilio-integration/native-integration)
- [ElevenLabs: Outbound call via Twilio](https://elevenlabs.io/docs/api-reference/conversations/twilio-outbound-call)
- [ElevenLabs: Real-time monitoring](https://elevenlabs.io/docs/eleven-agents/guides/realtime-monitoring)
