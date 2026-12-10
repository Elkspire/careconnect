import type { TimelineReading } from "@/lib/api/clinic";

export type ReadingFlag = "high" | "low" | "normal";

/**
 * Where a resting adult's reading falls. The usual adult ranges don't hold
 * for children, so callers flag nobody under 18 (or of unknown age).
 */
const flag = (value: number, low: number, high: number): ReadingFlag =>
  value >= high ? "high" : value < low ? "low" : "normal";

export function bloodPressureFlag(systolic: number | null, diastolic: number | null): ReadingFlag | null {
  const flags = [
    systolic !== null ? flag(systolic, 90, 140) : null,
    diastolic !== null ? flag(diastolic, 60, 90) : null,
  ];
  if (flags.includes("high")) return "high";
  if (flags.includes("low")) return "low";
  // Half a blood pressure can be out of range, but not called normal.
  return flags.includes(null) ? null : "normal";
}
export const pulseFlag = (bpm: number): ReadingFlag => flag(bpm, 60, 101);
export const temperatureFlag = (f: number): ReadingFlag => flag(f, 95, 100.4);

/** A reading's flags, high first: what its timeline entry warns about. */
export function readingFlag(r: TimelineReading): "high" | "low" | null {
  const flags = [
    bloodPressureFlag(r.systolicMmhg, r.diastolicMmhg),
    r.pulseBpm !== null ? pulseFlag(r.pulseBpm) : null,
    r.temperatureF !== null ? temperatureFlag(Number(r.temperatureF)) : null,
  ];
  return flags.includes("high") ? "high" : flags.includes("low") ? "low" : null;
}

export const bloodPressure = (r: Pick<TimelineReading, "systolicMmhg" | "diastolicMmhg">) =>
  r.systolicMmhg === null && r.diastolicMmhg === null
    ? null
    : `${r.systolicMmhg ?? "—"}/${r.diastolicMmhg ?? "—"}`;
