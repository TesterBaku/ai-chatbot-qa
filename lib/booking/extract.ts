import {
  APPLIANCE_WORDS, BRANDS, TOWNS, UNSUPPORTED_APPLIANCES, UNSUPPORTED_BRANDS, WEEKDAYS, addDays, weekdayOf,
} from './catalog.js';
import type { Draft } from './session.js';

/**
 * The mock agent's "understanding": plain pattern matching that pulls booking
 * details out of one customer message. Deterministic on purpose, so the agent
 * tests never flake. A real model replaces all of this.
 */
export interface Extracted extends Draft {
  unsupportedAppliance?: string;
  unsupportedBrand?: string;
  unknownTown?: string;
  partOfDay?: 'morning' | 'afternoon';
  wantsBooking: boolean;
  startOver: boolean;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const NOT_NAMES = new Set([
  ...TOWNS.flatMap((t) => t.split(' ')), ...BRANDS, ...WEEKDAYS.map((d) => d[0].toUpperCase() + d.slice(1)),
  ...MONTHS.map((m) => m[0].toUpperCase() + m.slice(1)), 'Brightside', 'Looking', 'Calling', 'Available', 'Free', 'Here',
]);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function resolveDate(text: string, today: string): { date?: string; rest: string } {
  const lower = text.toLowerCase();
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return { date: iso[1], rest: text.replace(iso[0], ' ') };

  const md = lower.match(new RegExp(`\\b(${MONTHS.map((m) => m.slice(0, 3)).join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (md) {
    const month = MONTHS.findIndex((m) => m.startsWith(md[1])) + 1;
    const year = Number(today.slice(0, 4));
    const make = (y: number) => `${y}-${String(month).padStart(2, '0')}-${md[2].padStart(2, '0')}`;
    const date = make(year) <= today ? make(year + 1) : make(year);
    return { date, rest: text.slice(0, md.index) + ' ' + text.slice(md.index! + md[0].length) };
  }

  if (/\btomorrow\b/.test(lower)) return { date: addDays(today, 1), rest: text.replace(/tomorrow/i, ' ') };

  const wd = lower.match(/\b(?:next\s+|this\s+|on\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1] as (typeof WEEKDAYS)[number]);
    let ahead = (target - weekdayOf(today) + 7) % 7;
    if (ahead === 0) ahead = 7;
    return { date: addDays(today, ahead), rest: text.slice(0, wd.index) + ' ' + text.slice(wd.index! + wd[0].length) };
  }
  return { rest: text };
}

function to24(hour: number, meridiem?: string): number {
  const m = meridiem?.toLowerCase();
  if (m === 'pm' && hour < 12) return hour + 12;
  if (m === 'am' && hour === 12) return 0;
  if (!m && hour >= 1 && hour <= 6) return hour + 12; // "2 to 4" means the afternoon
  return hour;
}

function resolveWindow(text: string): string | undefined {
  const range = text.match(/\b(\d{1,2})(?::00)?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|to|and)\s*(\d{1,2})(?::00)?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  let start: number | undefined;
  if (range) {
    const startMer = range[2] ?? (range[4] && Number(range[1]) < Number(range[3]) ? range[4] : undefined);
    start = to24(Number(range[1]), startMer?.replace(/\./g, ''));
  } else if (/\bnoon\b/i.test(text)) {
    start = 12;
  } else {
    const single = text.match(/\b(\d{1,2})(?::00)?\s*(am|pm|a\.m\.|p\.m\.)/i) ?? text.match(/\b(?:at|around|from)\s+(\d{1,2})(?::00)?\b/i);
    if (single) start = to24(Number(single[1]), single[2]?.replace(/\./g, ''));
  }
  if (start === undefined || start < 0 || start > 23) return undefined;
  return `${String(start).padStart(2, '0')}-${String(start + 2).padStart(2, '0')}`;
}

export function extract(message: string, today: string): Extracted {
  const out: Extracted = { wantsBooking: false, startOver: false };
  let text = message.replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();

  out.wantsBooking = /\b(book|schedule|appointment|visit|technician|come out|repair|fix)\b/i.test(text);
  out.startOver = /\b(start over|start again|reset)\b/i.test(text);

  // Phone first, so its digits are not read as times or dates.
  const phone = text.match(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/);
  if (phone) {
    const d = phone[0].replace(/\D/g, '').slice(-10);
    out.phone = `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    text = text.replace(phone[0], ' ');
  }

  const unsupported = UNSUPPORTED_APPLIANCES.find((a) => lower.includes(a));
  if (unsupported) out.unsupportedAppliance = unsupported;
  const words = Object.keys(APPLIANCE_WORDS).sort((a, b) => b.length - a.length);
  const applianceWord = words.find((w) => new RegExp(`\\b${escape(w)}s?\\b`, 'i').test(text));
  if (applianceWord && !(applianceWord === 'range' && /\bin range\b|\brange of\b/i.test(text))) out.appliance = APPLIANCE_WORDS[applianceWord];

  const badBrand = UNSUPPORTED_BRANDS.find((b) => new RegExp(`\\b${escape(b)}\\b`, 'i').test(text));
  if (badBrand) out.unsupportedBrand = badBrand;
  const brand = BRANDS.find((b) => new RegExp(`\\b${escape(b)}\\b`, b.length <= 2 ? '' : 'i').test(text));
  if (brand) out.brand = brand;

  const town = TOWNS.find((t) => new RegExp(`\\b${escape(t)}\\b`, 'i').test(text));
  if (town) {
    out.town = town;
  } else {
    const other = text.match(/\b(?:in|at|live in|from|near)\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)/);
    const candidate = other?.[1].split(' ').filter((w) => !NOT_NAMES.has(w)).join(' ');
    if (candidate && !/^(The|My|Our|A|An)$/.test(candidate)) out.unknownTown = candidate;
  }

  const dated = resolveDate(text, today);
  if (dated.date) out.date = dated.date;
  text = dated.rest;

  const window = resolveWindow(text);
  if (window) out.window = window;
  else if (/\bmorning\b/i.test(text)) out.partOfDay = 'morning';
  else if (/\bafternoon\b/i.test(text)) out.partOfDay = 'afternoon';

  const intro = message.match(/\b(?:my name is|my name's|name is|this is|i am|i'm|call me)\s+/i);
  if (intro) {
    const after = message.slice(intro.index! + intro[0].length);
    const name = after.match(/^([A-Z][A-Za-z'-]*(?: [A-Z][A-Za-z'-]*)?)/)?.[1];
    const kept = name?.split(' ').filter((w) => !NOT_NAMES.has(w)).join(' ');
    if (kept) out.name = kept;
  }
  return out;
}
