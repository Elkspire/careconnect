import type { VitalMeasure, VitalTarget, VitalTargets } from "@careconnect/validation";
import type { TimelineReading } from "@/lib/api/clinic";

export type ReadingFlag = "high" | "low" | "normal";
export type { VitalMeasure, VitalTarget };

/**
 * The usual ranges for a resting adult, both ends included: what a reading
 * is judged by unless the patient has their own target for it. They don't
 * hold for children, so nobody under 18 (or of unknown age) gets them.
 * Glucose is a random (non-fasting) reading. There is no usual weight.
 */
export const ADULT_TARGETS: Partial<Record<VitalMeasure, VitalTarget>> = {
  systolic: { low: 90, high: 139 },
  diastolic: { low: 60, high: 89 },
  pulse: { low: 60, high: 100 },
  glucose: { low: 70, high: 180 },
  spo2: { low: 95, high: null },
  temperature: { low: 95, high: 100.3 },
};

/** The range each measure is judged by, if any. */
export type Ranges = Partial<Record<VitalMeasure, VitalTarget>>;

export const rangesFor = (own: VitalTargets, adult: boolean): Ranges =>
  adult ? { ...ADULT_TARGETS, ...own } : { ...own };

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

export function flagOf(value: number | null, range: VitalTarget | undefined): ReadingFlag | null {
  if (value === null || !range) return null;
  if (range.high !== null && value > range.high) return "high";
  if (range.low !== null && value < range.low) return "low";
  return "normal";
}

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
