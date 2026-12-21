import { MEDICATION_FREQUENCY, MEDICATION_TIMING } from "@careconnect/shared-types";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/** Most doses a medicine can be due in one day, and so the most check-offs. */
export const MAX_DOSES_PER_DAY = 4;

/**
 * Adding a medicine to a patient's list (the record's Medications tab).
 * "Every day" and "specific days" need how many doses a day; "as needed"
 * has none, so it has no adherence either.
 */
export const addMedicationSchema = z
  .object({
    drugName: z.string().trim().min(1).max(120),
    dose: z.string().trim().max(60).optional(),
    frequency: z.enum(MEDICATION_FREQUENCY),
    timesPerDay: z.number().int().min(1).max(MAX_DOSES_PER_DAY).optional(),
    /** Weekdays, 0 = Sunday. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    timing: z.enum(MEDICATION_TIMING).optional(),
    startDate: isoDate,
    endDate: isoDate.optional(),
  })
  .refine((m) => (m.frequency === "as_needed") === (m.timesPerDay === undefined), {
    message: "Say how many doses a day, unless it's taken as needed",
    path: ["timesPerDay"],
  })
  .refine((m) => (m.frequency === "specific_days") === (m.days !== undefined), {
    message: "Choose the days, for a medicine taken on specific days",
    path: ["days"],
  })
  .refine((m) => !m.days || new Set(m.days).size === m.days.length, {
    message: "A day can only be chosen once",
    path: ["days"],
  })
  .refine((m) => !m.endDate || m.endDate >= m.startDate, {
    message: "The end date can't be before the start",
    path: ["endDate"],
  });
export type AddMedicationInput = z.infer<typeof addMedicationSchema>;

export const stopMedicationSchema = z.object({
  reason: z.string().trim().max(200).optional(),
});
export type StopMedicationInput = z.infer<typeof stopMedicationSchema>;

/** Checking off (or un-checking) one of today's doses. */
export const medicationDoseSchema = z.object({
  slot: z.number().int().min(1).max(MAX_DOSES_PER_DAY),
});
export type MedicationDoseInput = z.infer<typeof medicationDoseSchema>;

/** What the patient has left, counted by them: whole or half units (tablets, puffs, ml). */
export const medicationSupplySchema = z.object({
  unitsLeft: z.number().min(0).max(5000).multipleOf(0.5),
  /** Units in one dose. */
  unitsPerDose: z.number().min(0.5).max(100).multipleOf(0.5),
});
export type MedicationSupplyInput = z.infer<typeof medicationSupplySchema>;
