import type { VisitType } from '@careconnect/shared-types';

/**
 * Pure availability computation: practitioner_clinic.timings minus existing
 * appointments, weekly breaks, one-off blocks and practitioner_leave,
 * computed at query time (no
 * persisted slots table — see the Phase 1 plan's booking schema notes).
 *
 * v1 assumes Asia/Karachi (UTC+5, no DST) since the product targets
 * Pakistan only (product doc: single-city v1). Revisit with a real
 * timezone library if the product ever expands beyond Pakistan.
 */

const CLINIC_UTC_OFFSET = '+05:00';
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
type DayKey = (typeof DAY_KEYS)[number];

export interface TimeRange {
  start: string; // "HH:mm"
  end: string; // "HH:mm"
  /** Only these visit types in this sitting; left out, any. */
  visitTypes?: VisitType[];
}

/** A weekly break, e.g. lunch & prayer 13:00-14:00 Mon-Sat. */
export interface WeeklyBreak {
  days: string[]; // "mon".."sun"
  start: string; // "HH:mm"
  end: string; // "HH:mm"
}

export type WeeklyTimings = Partial<Record<DayKey, TimeRange[]>>;

export interface LeaveRange {
  startsOn: string; // "YYYY-MM-DD"
  endsOn: string; // "YYYY-MM-DD"
}

export interface BusyRange {
  start: Date;
  end: Date;
}

export interface DayAvailability {
  date: string;
  slots: Array<{ start: string; end: string }>;
}

/** dateStr is always a validated "YYYY-MM-DD" string (see availabilityQuerySchema). */
function parseDateParts(dateStr: string): {
  year: number;
  month: number;
  day: number;
} {
  const [y, m, d] = dateStr.split('-', 3);
  return { year: Number(y), month: Number(m), day: Number(d) };
}

function dateStringToUtcDayIndex(dateStr: string): number {
  const { year, month, day } = parseDateParts(dateStr);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function combineDateAndTime(dateStr: string, hhmm: string): Date {
  return new Date(`${dateStr}T${hhmm}:00${CLINIC_UTC_OFFSET}`);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(dateStr: string, days: number): string {
  const { year, month, day } = parseDateParts(dateStr);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

/** Whole days from one date to another; negative when `to` is earlier. */
function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS;
}

/** The "YYYY-MM-DD" an instant falls on in clinic-local time. */
export function toClinicDateString(date: Date): string {
  return new Date(date.getTime() + 5 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

/** Midnight in the clinic's timezone at the start of the day `date` falls on. */
export function startOfClinicDay(date: Date): Date {
  return combineDateAndTime(toClinicDateString(date), '00:00');
}

/** The weekday key ("mon") a clinic calendar date falls on, as timings use. */
export function weekdayKeyOf(dateStr: string): DayKey {
  return DAY_KEYS[dateStringToUtcDayIndex(dateStr)] as DayKey;
}

/** The instant a clinic-local "HH:mm" on a calendar date happens. */
export function clinicDateTime(dateStr: string, hhmm: string): Date {
  return combineDateAndTime(dateStr, hhmm);
}

export function isOnLeave(dateStr: string, leaveRanges: LeaveRange[]): boolean {
  return leaveRanges.some(
    (leave) => dateStr >= leave.startsOn && dateStr <= leave.endsOn,
  );
}

function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function computeAvailableSlots(params: {
  timings: WeeklyTimings;
  slotLengthMinutes: number;
  dailyPatientCap: number | null;
  fromDate: string;
  toDate: string;
  busyRanges: BusyRange[];
  leaveRanges: LeaveRange[];
  /** Weekly breaks: nothing is booked across one. */
  breaks?: WeeklyBreak[];
  /** One-off blocks. Unlike busyRanges, they don't count towards the cap. */
  blockedRanges?: BusyRange[];
  /** Only sittings open to this visit type; left out, every sitting. */
  visitType?: VisitType;
  now?: Date;
}): DayAvailability[] {
  const {
    timings,
    slotLengthMinutes,
    dailyPatientCap,
    fromDate,
    toDate,
    busyRanges,
    leaveRanges,
    breaks = [],
    blockedRanges = [],
    visitType,
  } = params;
  const now = params.now ?? new Date();
  const days: DayAvailability[] = [];

  // Counted rather than compared as strings: the day after 9999-12-31 is
  // "+010000-01-01", which sorts before it.
  const dayCount = daysBetween(fromDate, toDate) + 1;
  for (let i = 0; i < dayCount; i++) {
    const dateStr = addDays(fromDate, i);
    if (isOnLeave(dateStr, leaveRanges)) {
      days.push({ date: dateStr, slots: [] });
      continue;
    }

    const dayKey = weekdayKeyOf(dateStr);
    const ranges = (timings[dayKey] ?? []).filter(
      (r) => !visitType || !r.visitTypes || r.visitTypes.includes(visitType),
    );

    const dayStart = combineDateAndTime(dateStr, '00:00');
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);
    const dayBusy = busyRanges.filter(
      (b) => b.start >= dayStart && b.start < dayEnd,
    );

    if (dailyPatientCap !== null && dayBusy.length >= dailyPatientCap) {
      days.push({ date: dateStr, slots: [] });
      continue;
    }

    // Breaks and blocks: a slot that touches one is skipped, and the next
    // slot starts where it ends (so after a 13:00-14:00 lunch, at 14:00).
    const offLimits: BusyRange[] = [
      ...breaks
        .filter((b) => b.days.includes(dayKey))
        .map((b) => ({
          start: combineDateAndTime(dateStr, b.start),
          end: combineDateAndTime(dateStr, b.end),
        })),
      ...blockedRanges.filter((b) => b.start < dayEnd && b.end > dayStart),
    ];

    const slots: Array<{ start: string; end: string }> = [];
    for (const range of ranges) {
      let cursor = combineDateAndTime(dateStr, range.start);
      const rangeEnd = combineDateAndTime(dateStr, range.end);

      while (
        cursor.getTime() + slotLengthMinutes * 60_000 <=
        rangeEnd.getTime()
      ) {
        const slotEnd = new Date(cursor.getTime() + slotLengthMinutes * 60_000);

        const clashes = offLimits.filter((o) =>
          overlaps(cursor, slotEnd, o.start, o.end),
        );
        if (clashes.length > 0) {
          cursor = new Date(Math.max(...clashes.map((o) => o.end.getTime())));
          continue;
        }

        const isPast = cursor <= now;
        const isBusy = dayBusy.some((b) =>
          overlaps(cursor, slotEnd, b.start, b.end),
        );

        if (!isPast && !isBusy) {
          slots.push({
            start: cursor.toISOString(),
            end: slotEnd.toISOString(),
          });
        }

        cursor = slotEnd;
      }
    }

    days.push({ date: dateStr, slots });
  }

  return days;
}

function minutesOf(time: string): number {
  const [h, m] = time.split(':');
  return Number(h) * 60 + Number(m);
}

export function quietUntil(
  quietStart: string | null,
  quietEnd: string | null,
  now: Date,
): Date | null {
  if (!quietStart || !quietEnd) return null;
  const start = minutesOf(quietStart);
  const end = minutesOf(quietEnd);
  if (start === end) return null;
  const local = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
  const quiet =
    start < end
      ? nowMin >= start && nowMin < end
      : nowMin >= start || nowMin < end;
  if (!quiet) return null;
  const endToday = combineDateAndTime(
    toClinicDateString(now),
    quietEnd.slice(0, 5),
  );
  return endToday > now ? endToday : new Date(endToday.getTime() + DAY_MS);
}
