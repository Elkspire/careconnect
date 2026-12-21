import { LAB_ANALYTES } from "@careconnect/shared-types";
import { z } from "zod";

const text = (max: number) => z.string().trim().max(max);
/** The date in Pakistan (UTC+5, no daylight saving). */
const today = () => new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const MAX_LAB_RESULTS = 60;

export const labResultSchema = z
  .object({
    /** The heading it's under on the printout. */
    section: text(80).optional(),
    /** One the app can explain in plain words; left out for anything else. */
    analyte: z.enum(LAB_ANALYTES).optional(),
    name: text(80).min(1),
    /** As printed: "13.2", "Negative", "<5". */
    value: text(40).min(1),
    unit: text(30).optional(),
    /** The lab's own range, from the printout. */
    refLow: z.number().finite().optional(),
    refHigh: z.number().finite().optional(),
    /** A range that isn't two numbers, e.g. "Negative". */
    refText: text(60).optional(),
    /** Outside the normal range, for a value that can't be compared with numbers. */
    abnormal: z.boolean().optional(),
  })
  .refine((r) => r.refLow === undefined || r.refHigh === undefined || r.refLow <= r.refHigh, {
    message: "The range's low end can't be above its high end",
    path: ["refHigh"],
  });
export type LabResultInput = z.infer<typeof labResultSchema>;

/** A lab report typed in from its printout. Saving again replaces all its results. */
export const saveLabReportSchema = z.object({
  testName: text(120).min(1),
  labName: text(120).optional(),
  reportedOn: z
    .string()
    .date()
    .refine((d) => d <= today(), "The report can't be from the future"),
  /** From the clinic to the patient. */
  note: text(2000).optional(),
  results: z.array(labResultSchema).min(1).max(MAX_LAB_RESULTS),
});
export type SaveLabReportInput = z.infer<typeof saveLabReportSchema>;

export type LabFlag = "low" | "high" | "normal" | "abnormal";

/**
 * Where a value sits against the lab's own printed range. Null when it can't
 * be told: no range, or a value that isn't a plain number and wasn't ticked.
 */
export function labFlag(r: {
  value: string;
  refLow?: number | null;
  refHigh?: number | null;
  abnormal?: boolean;
}): LabFlag | null {
  const plain = r.value.trim().replace(/,(?=\d{3}(\D|$))/g, "");
  const low = r.refLow ?? null;
  const high = r.refHigh ?? null;
  if (/^-?\d+(\.\d+)?$/.test(plain) && (low !== null || high !== null)) {
    const n = Number(plain);
    if (low !== null && n < low) return "low";
    if (high !== null && n > high) return "high";
    return "normal";
  }
  return r.abnormal ? "abnormal" : null;
}

/** "normal" only when every value is known to be; one that can't be told leaves it unsaid. */
export function labReportStatus(flags: Array<LabFlag | null>): "review" | "normal" | "unknown" {
  if (flags.some((f) => f !== null && f !== "normal")) return "review";
  return flags.length > 0 && flags.every((f) => f === "normal") ? "normal" : "unknown";
}
