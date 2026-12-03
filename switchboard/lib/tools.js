/*
 * What each agent's MCP endpoint offers: the tools' names, descriptions and input
 * schemas. The tools themselves run in the prototype tab (js/live-tools.js); the
 * switchboard only relays each call there and passes the answer back.
 *
 * The description and the inputs' descriptions are all the model reads when it decides
 * whether to call a tool and what to pass, so they say when to call it, in what order,
 * and what each input looks like. The tab still checks everything, so a bad value gets
 * a reply the agent can act on rather than a crash.
 */
import * as z from 'zod';
import { said, failed } from './mcp.js';

// The forms the tab understands (js/live-tools.js, whichDay and whichTime). The shop's
// calendar isn't the model's (the demo runs on its own dates), so the model passes what
// the caller said and the tab works out the date, then says it back in words.
const DAY = 'The day as they said it: "today", "tomorrow", a weekday such as "Friday" (the next one), or a date such as "the 12th" or "Thursday, November 12". Pass their words, or a day a tool gave you, rather than working out a date yourself: the shop\'s calendar may not match yours. Only the next two weeks, and never a Sunday.';
const TIME = 'A time like "8 AM" or "2 PM", "first thing" for 8 AM, "morning", "afternoon", or "as soon as possible". Jobs start between 8 AM and 5 PM.';

export const TOOLS = {
  inbound: {
    find_customer: {
      title: 'Find the caller',
      description: "Look up who's calling, from their phone number. Call it first on every call, before anything else. Returns their name, how to address them, their cars and any upcoming bookings, or found: false if the number isn't on file.",
      inputSchema: {},
    },
    add_customer: {
      title: 'Add a new customer',
      description: "Add a caller who isn't on file, after find_customer said found: false. Ask for their name and their car's license plate, make and model first. A new car has no service history, so there won't be extras to offer.",
      inputSchema: {
        name: z.string().describe('Their full name, as they said it'),
        plate: z.string().describe('The license plate, e.g. "ABC D12"'),
        make: z.string().describe('e.g. "Honda"'),
        model: z.string().describe('e.g. "Civic"'),
        year: z.number().int().optional().describe('The model year, if they said it'),
      },
    },
    // job_type is a string, not an enum: a job we don't do then reaches the tab, whose refusal
    // tells the agent to offer a callback, rather than the SDK's bare "Invalid arguments".
    start_booking: {
      title: 'Start a booking',
      description: "Fill in the booking form for the caller's car, once you know the job and the day. Call it after find_customer or add_customer. If they haven't said a day, ask which day suits before calling: \"next week\" isn't a day yet. Returns the day in words, to read back so you both mean the same one, and the extras worth offering on this car, with why each is due and its price. Offer those, then call find_slot. If the caller changes the job, day or time before it's booked, call it again to start over.",
      inputSchema: {
        job_type: z.string().describe('One of: Brakes, Tires, Major service, Diesel or Diagnostics. Pick the closest: a squeal or grinding when braking is Brakes, a warning light or a noise nobody has tracked down is Diagnostics, a yearly or mileage service is Major service. For anything else, such as bodywork or a recall, pass what they asked for, and the tool will say what to offer instead.'),
        day: z.string().describe(DAY),
        preferred_time: z.string().optional().describe(`${TIME} "Early" or "when you open" means "first thing". Leave it out if they don't mind, which books the earliest time free that day.`),
      },
    },
    find_slot: {
      title: 'Find a technician and time',
      description: "Find the best technician and time for the booking, with the extras the caller agreed to. Call it after start_booking, once the caller has said yes or no to each extra. Returns the technician, day and time, when the car will be ready, whether the time they asked for was free, and whether another customer might move to free it.",
      inputSchema: {
        accepted_extras: z.array(z.string()).default([]).describe("The ids, from start_booking's extras_worth_offering, of the extras the caller said yes to. Empty if none."),
      },
    },
    confirm_booking: {
      title: 'Book it',
      description: 'Book the time find_slot found, once the caller agrees to it. Holds or orders the parts. Calling it again just repeats what was booked.',
      inputSchema: {
        log_preferred_time: z.boolean().default(false).describe("True if find_slot said swap_possible and the caller would still rather have the time they asked for. An advisor then decides whether to ask the other customer to move. Nobody is contacted on this call."),
      },
    },
  },

  swap: {
    get_swap_options: {
      title: 'The times on offer',
      description: "Call it once the customer has confirmed who they are. Returns their current booking and the other times you can offer them, numbered. They don't have to move.",
      inputSchema: {},
    },
    answer_swap: {
      title: "Record the customer's answer",
      description: "Record the customer's answer, after get_swap_options. Pass the option they chose, which moves both bookings, or decline: true if they'd rather keep their time, which changes nothing.",
      inputSchema: {
        option: z.number().int().min(1).optional().describe('The number of the option they chose'),
        decline: z.boolean().optional().describe("True if they'd rather keep their time"),
      },
    },
  },

  approval: {
    get_finding: {
      title: 'What the technician found',
      description: 'Call it once the customer has confirmed who they are. Returns what the technician found, the price including tax, the parts, when they arrive, and the earliest day the car could come back for the work.',
      inputSchema: {},
    },
    find_return_slot: {
      title: 'Find a time to come back',
      description: 'Find a time for the car to come back for the work, on the day the customer asks for. The day must be after the parts arrive.',
      inputSchema: {
        day: z.string().describe(DAY),
        time_of_day: z.string().optional().describe(`${TIME} Morning if they didn't say.`),
      },
    },
    answer_finding: {
      title: "Record the customer's decision",
      description: "Record whether the customer approves the work. Approve only after find_return_slot found a time they agreed to: that adds the work to the repair order, orders the parts and books the return visit. If they say no, pass approve: false, and it's noted in the car's history for next time.",
      inputSchema: {
        approve: z.boolean().describe('True if they approve the work and the return time'),
      },
    },
  },
};

/**
 * Registers an endpoint's tools on a new McpServer, each relayed to the tab.
 *   relay(name, args): resolves with the tab's result, or rejects with a TabError
 */
export function registerRelayTools(server, endpoint, relay, log = () => {}) {
  for (const [name, def] of Object.entries(TOOLS[endpoint])) {
    server.registerTool(name, def, async (args) => {
      try {
        return said(JSON.stringify(await relay(name, args || {})));
      } catch (err) {
        // The tool said no (out of turn, a Sunday, a job we don't do): the agent reads why, and recovers.
        if (err.code === 'tab-error') return failed(err.message);
        // No tab, or it didn't answer: the agent apologizes and ends the call politely.
        log(`MCP ${endpoint}: ${name} failed, ${err.message}`);
        return failed();
      }
    });
  }
}
