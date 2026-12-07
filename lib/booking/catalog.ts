/**
 * What the demo shop can book, and its fake calendar.
 * Everything here is invented. No real business, customer or calendar.
 */

export const TOWNS = ['Riverton', 'Oak Hollow', 'Pine Ridge', 'Lakeside'] as const;
export type Town = (typeof TOWNS)[number];

export const APPLIANCES = ['refrigerator', 'washer', 'dryer', 'dishwasher', 'oven', 'cooktop', 'microwave'] as const;
export type Appliance = (typeof APPLIANCES)[number];

/** Words customers use, mapped to the appliance the shop books. */
export const APPLIANCE_WORDS: Record<string, Appliance> = {
  refrigerator: 'refrigerator', fridge: 'refrigerator', freezer: 'refrigerator',
  washer: 'washer', 'washing machine': 'washer',
  dryer: 'dryer',
  dishwasher: 'dishwasher',
  oven: 'oven', stove: 'oven', range: 'oven',
  cooktop: 'cooktop', stovetop: 'cooktop', hob: 'cooktop',
  microwave: 'microwave',
};

/** Things the shop does not repair (see app/knowledge/appliances.md). */
export const UNSUPPORTED_APPLIANCES = ['air conditioner', 'water heater', 'blender', 'toaster', 'coffee maker'] as const;

export const BRANDS = ['Whirlpool', 'GE', 'Samsung', 'LG', 'Bosch', 'Maytag', 'Frigidaire'] as const;
export type Brand = (typeof BRANDS)[number];

/** Brands the shop does not service (see app/knowledge/brands.md). */
export const UNSUPPORTED_BRANDS = ['Sub-Zero', 'Viking', 'Wolf'] as const;

/** Two-hour arrival windows (see app/knowledge/booking.md and hours.md). */
export const WEEKDAY_WINDOWS = ['08-10', '10-12', '12-14', '14-16', '16-18'] as const;
export const SATURDAY_WINDOWS = ['09-11', '11-13'] as const;
export const ALL_WINDOWS = [...WEEKDAY_WINDOWS, ...SATURDAY_WINDOWS] as const;
export type Window = (typeof ALL_WINDOWS)[number];

const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;
/** "08-10" becomes "8 AM to 10 AM". */
export function windowLabel(w: string): string {
  const [a, b] = w.split('-').map(Number);
  return `${hourLabel(a)} to ${hourLabel(b)}`;
}

/** Bookings open from tomorrow up to this many days ahead. */
export const BOOKING_HORIZON_DAYS = 30;

/**
 * "Today" for the fake calendar. BOOKING_TODAY (YYYY-MM-DD) pins it so tests
 * that say "Tuesday" always mean the same date.
 */
export function today(): string {
  const pinned = process.env.BOOKING_TODAY;
  if (pinned && /^\d{4}-\d{2}-\d{2}$/.test(pinned)) return pinned;
  return new Date().toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

export function weekdayOf(isoDate: string): number {
  return new Date(`${isoDate}T12:00:00Z`).getUTCDay();
}

/** A real calendar date in YYYY-MM-DD form (rejects 2027-02-30). */
export function isRealDate(isoDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  return new Date(`${isoDate}T12:00:00Z`).toISOString().slice(0, 10) === isoDate;
}

export function windowsFor(isoDate: string): readonly Window[] {
  const day = weekdayOf(isoDate);
  if (day === 0) return [];
  return day === 6 ? SATURDAY_WINDOWS : WEEKDAY_WINDOWS;
}

/**
 * The fake calendar's existing bookings, so "that window is full" can be tested:
 * Friday 4 to 6 PM is always full, and so is Saturday 11 AM to 1 PM.
 */
export function isFull(isoDate: string, window: string): boolean {
  const day = weekdayOf(isoDate);
  return (day === 5 && window === '16-18') || (day === 6 && window === '11-13');
}
