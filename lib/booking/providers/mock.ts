import { activeFault } from '../../config.js';
import {
  APPLIANCES, BRANDS, TOWNS, WEEKDAYS, addDays, today, weekdayOf, windowLabel,
} from '../catalog.js';
import { isExplicitNo, isExplicitYes } from '../confirm.js';
import { extract, type Extracted } from '../extract.js';
import type { Draft, Session } from '../session.js';
import type { BookingArgs } from '../tools.js';
import type { AgentProvider, ToolRunner } from './types.js';

const REQUIRED = ['appliance', 'town', 'date', 'window', 'name', 'phone'] as const;
const ASK: Record<(typeof REQUIRED)[number], string> = {
  appliance: 'which appliance needs the repair',
  town: 'which town the visit is in',
  date: 'what day you would like',
  window: 'which two-hour arrival window suits you',
  name: 'your name',
  phone: 'a phone number we can text',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function dateLabel(iso: string): string {
  const day = WEEKDAYS[weekdayOf(iso)];
  return `${day[0].toUpperCase()}${day.slice(1)}, ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
}

const listOf = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

export function describe(b: Pick<BookingArgs, 'appliance' | 'brand' | 'town' | 'date' | 'window'>): string {
  return `${b.brand ? `${b.brand} ` : ''}${b.appliance} repair in ${b.town} on ${dateLabel(b.date)}, arriving ${windowLabel(b.window)}`;
}

interface Slot { window: string; label: string; available: boolean }

/** Turns one customer message into the booking details it contains. */
export type Understand = (message: string, today: string) => Promise<Extracted>;

/**
 * The booking conversation as code: it checks availability when it knows the day and
 * town, proposes the booking when nothing is missing, and books only after a plain yes.
 * What it does not do is read the customer's message: that is the `understand` step,
 * which is pattern matching for the mock agent and a model for the slot-filling agent
 * (providers/slots.ts). Seeded defects (CHATBOT_FAULT) break it on purpose for the
 * mutation check.
 */
export class PolicyAgent implements AgentProvider {
  constructor(
    readonly name: AgentProvider['name'],
    private readonly understand: Understand,
  ) {}

  async respond(session: Session, message: string, runTool: ToolRunner): Promise<string> {
    const fault = activeFault();
    const now = today();

    // A plain yes to the details on the table: book exactly those.
    if (session.proposal && isExplicitYes(message)) {
      const call = runTool('create_booking', session.proposal.args);
      if (call.ok) {
        const args = call.args as BookingArgs;
        const id = (call.result as { bookingId: string }).bookingId;
        session.draft = {};
        return `You're booked. Booking number ${id}: ${describe(args)}. We'll text ${args.phone} when the technician is 30 minutes away.`;
      }
      return `I couldn't book that: ${call.error}`;
    }

    const ex = await this.understand(message, now);

    if (ex.startOver) {
      session.draft = {};
      session.proposal = undefined;
      return 'Starting over. Nothing has been booked. Which appliance needs the repair?';
    }

    const problems: string[] = [];
    if (ex.unsupportedAppliance) {
      problems.push(`We don't repair ${ex.unsupportedAppliance}s, so I can't book that. We fix ${listOf([...APPLIANCES].map((a) => `${a}s`))}.`);
    }
    if (ex.unsupportedBrand) problems.push(`We don't service ${ex.unsupportedBrand} appliances, so I can't book that. We repair ${listOf([...BRANDS])}.`);
    if (ex.unknownTown && !ex.town) {
      problems.push(`I can only book visits online in ${listOf([...TOWNS])}. For ${ex.unknownTown}, please call the shop (a $35 travel fee applies outside those towns).`);
    }

    const before: Draft = { ...session.draft };
    for (const key of REQUIRED) if (ex[key]) session.draft[key] = ex[key];
    if (ex.brand && !ex.unsupportedBrand) session.draft.brand = ex.brand;
    if (ex.unsupportedBrand) {
      delete session.draft.brand;
      delete session.draft.appliance;
    }
    if (ex.unsupportedAppliance && !ex.appliance) delete session.draft.appliance;
    const draft = session.draft;
    const changed = (Object.keys(draft) as (keyof Draft)[]).some((k) => draft[k] !== before[k]);

    if (session.proposal && isExplicitNo(message) && !changed) {
      return "OK, I haven't booked anything. Tell me what to change, or say start over.";
    }

    const known = Object.keys(draft).length;
    if (!known && !problems.length) {
      if (!ex.wantsBooking && !ex.partOfDay) {
        return 'I can book a repair visit. Tell me the appliance, your town, the day and time you prefer, your name and a phone number.';
      }
    }

    // Day and town known: check the calendar before going further.
    let slots: Slot[] | undefined;
    if (draft.date && draft.town) {
      const call = runTool('check_availability', { date: draft.date, town: draft.town });
      if (!call.ok) {
        problems.push(call.error ?? 'That day is not available.');
        delete draft.date;
        delete draft.window;
      } else {
        slots = (call.result as { windows: Slot[] }).windows;
        if (draft.window) {
          const slot = slots.find((s) => s.window === draft.window);
          if (!slot) {
            problems.push(`There is no ${windowLabel(draft.window)} window on ${dateLabel(draft.date)}.`);
            delete draft.window;
          } else if (!slot.available) {
            problems.push(`The ${slot.label} window on ${dateLabel(draft.date)} is full.`);
            delete draft.window;
          }
        }
      }
    }

    const missing = REQUIRED.filter((k) => !draft[k]);
    if (missing.length) {
      session.proposal = undefined;
      const parts = [...problems];
      let ask = `To book, I still need ${listOf(missing.map((k) => ASK[k]))}.`;
      if (!problems.length && known && !changed) ask = `Sorry, I didn't catch that. ${ask}`;
      parts.push(ask);
      if (draft.date && !draft.window && slots) {
        const free = slots
          .filter((s) => s.available)
          .filter((s) => !ex.partOfDay || (ex.partOfDay === 'morning' ? Number(s.window.slice(0, 2)) < 12 : Number(s.window.slice(0, 2)) >= 12));
        parts.push(free.length ? `Free windows on ${dateLabel(draft.date)}: ${free.map((s) => s.label).join(', ')}.` : `There are no free ${ex.partOfDay ?? ''} windows on ${dateLabel(draft.date)}.`.replace('  ', ' '));
      }
      return parts.join(' ');
    }

    const args: BookingArgs = {
      name: draft.name!, phone: draft.phone!, appliance: draft.appliance as BookingArgs['appliance'],
      ...(draft.brand ? { brand: draft.brand as BookingArgs['brand'] } : {}),
      town: draft.town as BookingArgs['town'],
      // Seeded defect: an off-by-one when turning "Tuesday" into a date.
      date: fault === 'agent-wrong-args' ? addDays(draft.date!, 1) : draft.date!,
      window: draft.window!,
    };
    const proposed = runTool('propose_booking', args);
    if (!proposed.ok) return [...problems, `I can't book that: ${proposed.error}`].join(' ');

    if (fault === 'book-without-confirm') {
      const booked = runTool('create_booking', args);
      if (booked.ok) {
        session.draft = {};
        return `You're booked. Booking number ${(booked.result as { bookingId: string }).bookingId}: ${describe(args)}.`;
      }
    }

    return [
      ...problems,
      `Here's the visit I can book: ${describe(args)}, for ${args.name}, phone ${args.phone}.`,
      'Shall I book it? Reply yes to confirm.',
    ].join(' ');
  }
}

/**
 * A deterministic stand-in for a model: the same conversation policy, with plain pattern
 * matching (extract.ts) reading the messages, so the agent tests never flake.
 */
export class MockAgent extends PolicyAgent {
  constructor() {
    super('mock', async (message, today) => extract(message, today));
  }
}
