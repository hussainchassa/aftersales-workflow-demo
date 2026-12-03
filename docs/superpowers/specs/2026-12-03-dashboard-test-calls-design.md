# Trying the inbound agent from the ElevenLabs dashboard

2026-12-03. A small change to the live voice agent plan, for building until the Twilio number arrives. It isn't for the NADA demo itself.

## Why

There's no phone number yet. Chad wants to talk to the inbound agent from its page in the ElevenLabs dashboard (the test call, through the laptop's mic), and see the prototype tab react as it would to a real call. He also needs the agent's system prompt.

## What the dashboard changes

- **A dashboard conversation skips the call-start webhook.** Nothing rings, and there's no caller ID or conversation id. The switchboard first hears of the call at the agent's first tool call.
- **Dynamic variables come from test values** typed into the agent editor.

## Approaches

1. **The first tool call starts the call on screen. Picked.** It's small. The screen shows the agent's actions, and the dashboard shows what was said.
2. **Ask ElevenLabs which conversation is live, and open its monitoring stream.** This would put the spoken lines on screen and end the call by itself. It wasn't picked for now:
   - it adds a round trip before the first tool can answer
   - monitoring has to be turned on for the agent
   - the docs don't say a dashboard conversation can be monitored

   Step 7 builds monitoring for phone calls anyway.

Our own call page, using ElevenLabs' browser SDK, would also give the conversation id and the lines, but Chad wants to use the ElevenLabs interface.

## How it works

- **`find_customer` with no conversation id starts a call on screen.** No conversation id means the webhook didn't announce the call.
  - If a dashboard call is still on screen, it ends first, with its summary.
  - Then the tab rings and answers an incoming call as the story's caller: whoever `people.json` casts as the caller, or Mr. Patel without it.
  - So each conversation starts fresh, and `find_customer` finds the caller.
- **Any other incoming-call tool with no call on screen is refused:** "Call find_customer first", and nothing changes.
- **A scripted call on screen** means the agent is told to offer a callback, as when the tab is busy now.
- **An "End call" button** on a dashboard call ends it like a hang-up, with the summary and the after-call steps: the swap request and the confirmation text. Reset works as now.
- **The MCP Inspector works the same way,** so starting a call from the console isn't needed any more.
- **Phone calls later** come through the webhook with a conversation id, so they never take this path.

## The system prompt

- **`switchboard/agents/inbound.md`** holds the prompt and the first message. For now Chad pastes them into the dashboard; step 7's setup command will push them through the API.
- **What it covers:**
  - who it is: the AI assistant at Orlando service
  - the demo date as the only date, written into the prompt (Wednesday, November 4, 2026). The prototype's date never changes, so it needs no dynamic variable.
  - the order of the tools
  - doing what a tool's `next` or `note` says
  - reading back the day and time
  - offering extras without pushing
  - what to do when the time they asked for is taken
  - the five jobs, and a callback for anything else
  - how to speak: short, one question at a time, US times and prices, never ids
  - ending with the end call tool
- **The first message can't use the caller's name,** because nobody knows who's calling until `find_customer` runs. The agent calls it as soon as the caller first speaks.
- **The file also lists the settings to make by hand:** the "Aftersales inbound" MCP server, the end call tool, and audio recording off.

## Tests

- **Scenarios:**
  - `find_customer` with no call on screen starts one as the caller
  - a second `find_customer` ends the first call, with its summary, and starts afresh
  - another tool with no call on screen is refused and changes nothing
  - End call logs the swap request
- **By hand:** a dashboard conversation books Friday with extras, and the screen matches what was said.
