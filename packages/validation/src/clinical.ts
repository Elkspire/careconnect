import { SYMPTOM_ONSET, SYMPTOM_TIMING, VISIT_SYMPTOM } from "@careconnect/shared-types";
import { z } from "zod";

/** "History of present illness" chips: any number of symptoms and timings, one onset. */
export const visitHistorySchema = z.object({
  symptoms: z.array(z.enum(VISIT_SYMPTOM)).max(VISIT_SYMPTOM.length),
  onset: z.enum(SYMPTOM_ONSET).nullable(),
  timing: z.array(z.enum(SYMPTOM_TIMING)).max(SYMPTOM_TIMING.length),
});
export type VisitHistory = z.infer<typeof visitHistorySchema>;

/** Nothing written or picked: not worth keeping as a template, or signing. */
export function isEmptyNote(note: {
  notes: string;
  diagnosis?: string | null;
  history: VisitHistory;
}): boolean {
  const { symptoms, onset, timing } = note.history;
  return !note.notes.trim() && !note.diagnosis?.trim() && symptoms.length === 0 && !onset && timing.length === 0;
}

/**
 * Only ever reachable via ClinicalModule, guarded to clinic_staff role='owner'.
 * See apps/api/src/modules/clinical and the Phase 1 plan's RLS/RBAC notes.
 */
const NOTE_LIMIT = 10_000;
const DIAGNOSIS_LIMIT = 2000;

/** Starts a visit's note as a draft. The text can be empty: it may begin with a chip. */
export const createClinicalNoteSchema = z.object({
  appointmentId: z.string().uuid(),
  notes: z.string().max(NOTE_LIMIT),
  diagnosis: z.string().max(DIAGNOSIS_LIMIT).optional(),
  history: visitHistorySchema.optional(),
});
export type CreateClinicalNoteInput = z.infer<typeof createClinicalNoteSchema>;

export const updateClinicalNoteSchema = createClinicalNoteSchema
  .omit({ appointmentId: true })
  .partial()
  // The revision being changed: refused if someone else has saved since.
  .extend({ revision: z.number().int().positive().optional() });
export type UpdateClinicalNoteInput = z.infer<typeof updateClinicalNoteSchema>;

/** Signs the note exactly as the doctor saw it. */
export const signClinicalNoteSchema = z.object({ revision: z.number().int().positive() });
export type SignClinicalNoteInput = z.infer<typeof signClinicalNoteSchema>;

export const noteTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    notes: z.string().max(NOTE_LIMIT),
    diagnosis: z.string().trim().max(DIAGNOSIS_LIMIT).optional(),
    history: visitHistorySchema,
  })
  .refine((t) => !isEmptyNote(t), { message: "A template needs some content", path: ["notes"] });
export type NoteTemplateInput = z.infer<typeof noteTemplateSchema>;

/**
 * A single Rx pad line. drugName is the only required field — dosage/
 * frequency/duration/instructions stay free text (real prescriber
 * shorthand, e.g. "1×0×0", varies too much for a rigid format) rather
 * than structured enums.
 */
export const prescriptionItemSchema = z.object({
  drugName: z.string().min(1).max(200),
  dosage: z.string().max(100).optional(),
  frequency: z.string().max(100).optional(),
  duration: z.string().max(100).optional(),
  instructions: z.string().max(300).optional(),
});
export type PrescriptionItemInput = z.infer<typeof prescriptionItemSchema>;

/**
 * Replaces the whole prescription for a visit — not a per-line add/edit/
 * delete API. The response flags drug names that keyword-match the
 * patient's recorded allergies (ClinicalService.savePrescription) as an
 * informational warning, not a save-blocking check — it's not a real
 * drug-interaction/cross-reactivity check, just a plain string match, so
 * the web form's human-review confirmation (not this schema) is the real
 * safety gate.
 */
export const savePrescriptionSchema = z.object({
  items: z.array(prescriptionItemSchema).max(20),
});
export type SavePrescriptionInput = z.infer<typeof savePrescriptionSchema>;
