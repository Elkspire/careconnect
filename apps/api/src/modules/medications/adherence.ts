import type { MedicationFrequency } from '@careconnect/shared-types';

/** Adherence looks back this many whole days, not counting today. */
export const ADHERENCE_DAYS = 30;

export interface DoseSchedule {
  frequency: MedicationFrequency;
  timesPerDay: number | null;
  /** Weekdays, 0 = Sunday, for specific_days. */
  days: number[] | null;
  startDate: string;
  endDate: string | null;
  /** The clinic-local day it was stopped on. */
  stoppedOn: string | null;
}

export type Adherence =
  | { status: 'as_needed' }
  /** Nobody has checked off any of this person's doses yet. */
  | { status: 'no_check_ins' }
  /** Checking in, but no whole day of this medicine to judge yet. */
  | { status: 'too_soon' }
  | { status: 'measured'; percent: number; taken: number; due: number };

const DAY_MS = 24 * 60 * 60 * 1000;
export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
export const weekdayOf = (date: string) =>
  new Date(`${date}T00:00:00Z`).getUTCDay();

/** Doses due on a clinic-local day (0 if none, or before it started or after it ended). */
export function dosesDueOn(m: DoseSchedule, date: string): number {
  if (m.frequency === 'as_needed' || !m.timesPerDay) return 0;
  if (date < m.startDate) return 0;
  if (m.endDate && date > m.endDate) return 0;
  if (m.stoppedOn && date >= m.stoppedOn) return 0;
  if (m.frequency === 'specific_days' && !m.days?.includes(weekdayOf(date)))
    return 0;
  return m.timesPerDay;
}

/**
 * Doses checked off ÷ doses due over the last ADHERENCE_DAYS whole days.
 * Counted only from the day the person first checked a dose off: before
 * that, a missing check-in says nothing about whether they took it.
 */
export function adherenceOf(
  m: DoseSchedule,
  taken: Array<{ dueOn: string; slot: number }>,
  firstCheckIn: string | null,
  today: string,
): Adherence {
  if (m.frequency === 'as_needed') return { status: 'as_needed' };
  if (!firstCheckIn) return { status: 'no_check_ins' };
  const from = [m.startDate, addDays(today, -ADHERENCE_DAYS), firstCheckIn]
    .sort()
    .at(-1)!;
  const to = addDays(today, -1);
  let due = 0;
  const dueOn = new Map<string, number>();
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const n = dosesDueOn(m, day);
    if (n) dueOn.set(day, n);
    due += n;
  }
  if (due === 0) return { status: 'too_soon' };
  const took = taken.filter((d) => d.slot <= (dueOn.get(d.dueOn) ?? 0)).length;
  return {
    status: 'measured',
    percent: Math.round((took / due) * 100),
    taken: took,
    due,
  };
}
