import {
  flagOf,
  rangesFor,
  VITAL_FIELDS,
  VITAL_MEASURES,
  type VitalTargets,
} from '@careconnect/validation';
import type { OutOfRangeReading } from '../../common/database/schema';

/** A saved vitals check: numerics (weight, temperature) come back as text. */
export type SavedVitals = {
  [F in (typeof VITAL_FIELDS)[keyof typeof VITAL_FIELDS]]:
    number | string | null;
};

/** 18 or over on this clinic-local day; unknown age counts as a child. */
export function isAdultOn(dob: string | null, today: string): boolean {
  if (!dob) return false;
  const [y, m, d] = dob.split('-');
  return `${Number(y) + 18}-${m}-${d}` <= today;
}

/**
 * Whether two alerts say the same: the same measures, values and flags.
 * Not JSON text: jsonb gives keys back in its own order.
 */
export function sameReadings(
  a: OutOfRangeReading[],
  b: OutOfRangeReading[],
): boolean {
  const key = (rs: OutOfRangeReading[]) =>
    rs
      .map((r) => `${r.measure}:${r.value}:${r.flag}`)
      .sort()
      .join(',');
  return key(a) === key(b);
}

/**
 * The readings of a vitals check outside the patient's own targets, or the
 * usual ranges where they have none: what a high-acuity alert says. The
 * web app judges the record's charts by the same rules.
 */
export function outOfRange(
  saved: SavedVitals,
  targets: VitalTargets,
  adult: boolean,
): OutOfRangeReading[] {
  const ranges = rangesFor(targets, adult);
  return VITAL_MEASURES.flatMap((measure) => {
    const raw = saved[VITAL_FIELDS[measure]];
    const value = raw === null ? null : Number(raw);
    const flag = flagOf(value, ranges[measure]);
    return value !== null && (flag === 'high' || flag === 'low')
      ? [{ measure, value, flag }]
      : [];
  });
}
