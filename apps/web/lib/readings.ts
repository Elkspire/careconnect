import { flagOf, type ReadingFlag, type VitalMeasure, type VitalRanges, type VitalTarget } from "@careconnect/validation";
import type { TimelineReading } from "@/lib/api/clinic";

// The ranges, and how a reading is judged by them, are shared with the API,
// which raises an alert for a reading out of range.
export { flagOf, rangesFor, usualTargets, type ReadingFlag } from "@careconnect/validation";
export type { VitalMeasure, VitalTarget };

/** The range each measure is judged by, if any. */
export type Ranges = VitalRanges;

export const MEASURE_UNIT: Record<VitalMeasure, string> = {
  systolic: "mmHg",
  diastolic: "mmHg",
  pulse: "bpm",
  glucose: "mg/dL",
  spo2: "%",
  temperature: "°F",
  weight: "kg",
};

const num = (v: string | number | null) => (v === null ? null : Number(v));

/** A reading's value for one measure, as a number. */
export const valueOf: Record<VitalMeasure, (r: TimelineReading) => number | null> = {
  systolic: (r) => r.systolicMmhg,
  diastolic: (r) => r.diastolicMmhg,
  pulse: (r) => r.pulseBpm,
  glucose: (r) => r.glucoseMgDl,
  spo2: (r) => r.spo2Percent,
  temperature: (r) => num(r.temperatureF),
  weight: (r) => num(r.weightKg),
};

export function bloodPressureFlag(
  ranges: Ranges,
  r: Pick<TimelineReading, "systolicMmhg" | "diastolicMmhg">,
): ReadingFlag | null {
  const flags = [flagOf(r.systolicMmhg, ranges.systolic), flagOf(r.diastolicMmhg, ranges.diastolic)];
  if (flags.includes("high")) return "high";
  if (flags.includes("low")) return "low";
  // Half a blood pressure can be out of range, but not called normal.
  return flags.includes(null) ? null : "normal";
}

/** A reading's flags, high first: what its timeline entry warns about. */
export function readingFlag(ranges: Ranges, r: TimelineReading): "high" | "low" | null {
  const flags = (Object.keys(valueOf) as VitalMeasure[]).map((m) => flagOf(valueOf[m](r), ranges[m]));
  return flags.includes("high") ? "high" : flags.includes("low") ? "low" : null;
}

export const bloodPressure = (r: Pick<TimelineReading, "systolicMmhg" | "diastolicMmhg">) =>
  r.systolicMmhg === null && r.diastolicMmhg === null
    ? null
    : `${r.systolicMmhg ?? "—"}/${r.diastolicMmhg ?? "—"}`;
