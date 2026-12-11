import { z } from "zod";

/**
 * What a vitals check can measure, and the values each will take: the
 * bounds of what a device could plausibly read, not what is healthy.
 * Blood pressure is two measures, each with its own target.
 */
export const VITAL_MEASURES = [
  "systolic",
  "diastolic",
  "pulse",
  "glucose",
  "spo2",
  "temperature",
  "weight",
] as const;
export type VitalMeasure = (typeof VITAL_MEASURES)[number];

export const VITAL_BOUNDS: Record<VitalMeasure, { min: number; max: number; whole: boolean }> = {
  systolic: { min: 40, max: 300, whole: true },
  diastolic: { min: 20, max: 200, whole: true },
  pulse: { min: 20, max: 250, whole: true },
  glucose: { min: 10, max: 900, whole: true },
  spo2: { min: 50, max: 100, whole: true },
  temperature: { min: 80, max: 115, whole: false },
  weight: { min: 0.5, max: 400, whole: false },
};

const measured = (measure: VitalMeasure) => {
  const { min, max, whole } = VITAL_BOUNDS[measure];
  const n = z.number().min(min).max(max);
  return whole ? n.int() : n;
};

/**
 * The pre-consult measurements (journeys.html, Assistant · Step 01).
 * All individually optional — a busy assistant may not always capture
 * every one — but at least one is required, so an empty "save" can't
 * silently create a blank row.
 */
export const recordVitalsSchema = z
  .object({
    systolicMmhg: measured("systolic").optional(),
    diastolicMmhg: measured("diastolic").optional(),
    pulseBpm: measured("pulse").optional(),
    weightKg: measured("weight").optional(),
    temperatureF: measured("temperature").optional(),
    glucoseMgDl: measured("glucose").optional(),
    spo2Percent: measured("spo2").optional(),
  })
  .refine((input) => Object.values(input).some((v) => v !== undefined), {
    message: "At least one measurement is required",
  });
export type RecordVitalsInput = z.infer<typeof recordVitalsSchema>;

/** A target range, both ends included. Either end may be open. */
const targetRange = (measure: VitalMeasure) =>
  z
    .object({ low: measured(measure).nullable(), high: measured(measure).nullable() })
    .refine((r) => r.low !== null || r.high !== null, { message: "A target needs a low or a high" })
    .refine((r) => r.low === null || r.high === null || r.low <= r.high, {
      message: "The low end must not be above the high end",
    });

/**
 * A patient's own targets, by measure. Saving replaces them all: a
 * measure left out goes back to the usual adult range.
 */
export const vitalTargetsSchema = z
  .object(
    Object.fromEntries(VITAL_MEASURES.map((m) => [m, targetRange(m).optional()])) as {
      [M in VitalMeasure]: z.ZodOptional<ReturnType<typeof targetRange>>;
    },
  )
  .strict();
export type VitalTargets = z.infer<typeof vitalTargetsSchema>;
export type VitalTarget = { low: number | null; high: number | null };
