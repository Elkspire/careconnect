import {
  PAIN_SITE,
  PAIN_TYPE,
  SOAP_SECTION_MAX,
  SYMPTOM_ONSET,
  SYMPTOM_TIMING,
  VISIT_SYMPTOM,
} from "@careconnect/shared-types";
import { z } from "zod";

/** "History of present illness" chips: any number of symptoms and timings, one onset. */
export const visitHistorySchema = z.object({
  symptoms: z.array(z.enum(VISIT_SYMPTOM)).max(VISIT_SYMPTOM.length),
  onset: z.enum(SYMPTOM_ONSET).nullable(),
  timing: z.array(z.enum(SYMPTOM_TIMING)).max(SYMPTOM_TIMING.length),
});
export type VisitHistory = z.infer<typeof visitHistorySchema>;

/** An ICD-10 code ("E119", without its dot) and its title as it was when picked. */
export const diagnosisCodeSchema = z.object({
  code: z.string().regex(/^[A-Z]\d[0-9A-Z]{1,2}$/),
  title: z.string().min(1).max(300),
});
export type DiagnosisCode = z.infer<typeof diagnosisCodeSchema>;
export const MAX_DIAGNOSIS_CODES = 12;
const diagnosisCodesSchema = z
  .array(diagnosisCodeSchema)
  .max(MAX_DIAGNOSIS_CODES)
  .refine((codes) => new Set(codes.map((c) => c.code)).size === codes.length, {
    message: "The same code twice",
  });
/** "E119" as people write it: "E11.9". */
export const icd10Display = (code: string) => (code.length > 3 ? `${code.slice(0, 3)}.${code.slice(3)}` : code);

/** One place on the pain map. A score of 0 is worth keeping: it no longer hurts. */
export const painPointSchema = z.object({
  site: z.enum(PAIN_SITE),
  score: z.number().int().min(0).max(10),
  types: z.array(z.enum(PAIN_TYPE)).max(PAIN_TYPE.length),
  note: z.string().max(200),
});
export type PainPoint = z.infer<typeof painPointSchema>;
const painPointsSchema = z
  .array(painPointSchema)
  .max(PAIN_SITE.length)
  .refine((points) => new Set(points.map((p) => p.site)).size === points.length, {
    message: "The same place twice",
  });

/** Nothing written or picked: not worth keeping as a template, or signing. */
export function isEmptyNote(note: {
  notes: string;
  diagnosis?: string | null;
  diagnosisCodes?: DiagnosisCode[];
  history: VisitHistory;
  painPoints?: PainPoint[];
}): boolean {
  const { symptoms, onset, timing } = note.history;
  return (
    !note.notes.trim() &&
    !note.diagnosis?.trim() &&
    !note.diagnosisCodes?.length &&
    !note.painPoints?.length &&
    symptoms.length === 0 &&
    !onset &&
    timing.length === 0
  );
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
  diagnosisCodes: diagnosisCodesSchema.optional(),
  history: visitHistorySchema.optional(),
  painPoints: painPointsSchema.optional(),
});
export type CreateClinicalNoteInput = z.infer<typeof createClinicalNoteSchema>;

export const updateClinicalNoteSchema = createClinicalNoteSchema
  .omit({ appointmentId: true })
  .partial()
  // The revision being changed: refused if someone else has saved since.
  .extend({ revision: z.number().int().positive().optional() });
export type UpdateClinicalNoteInput = z.infer<typeof updateClinicalNoteSchema>;

/** A drafted note's four sections, as the doctor left them (0082). */
const soapText = z.string().trim().max(SOAP_SECTION_MAX);
export const soapSectionsSchema = z.object({
  subjective: soapText,
  objective: soapText,
  assessment: soapText,
  plan: soapText,
});
export type SoapSectionsInput = z.infer<typeof soapSectionsSchema>;

/**
 * Drafting a note: "auto" by the drafter set up for the API; "manual" is
 * four empty sections (with the visit's vitals) for the doctor to write,
 * when drafting failed, ran out of time or isn't set up.
 */
export const draftSoapSchema = z.object({ mode: z.enum(["auto", "manual"]).default("auto") });
export type DraftSoapInput = z.infer<typeof draftSoapSchema>;

/** The owner's switch for AI notes at their branch. */
export const aiNotesSettingsSchema = z.object({ enabled: z.boolean() });
export type AiNotesSettingsInput = z.infer<typeof aiNotesSettingsSchema>;

/** Accepting the draft the doctor was looking at, with their changes, into the note. */
export const acceptSoapDraftSchema = z.object({
  draftId: z.string().uuid(),
  sections: soapSectionsSchema.refine((s) => Object.values(s).some((v) => v.length > 0), {
    message: "The note has nothing in it",
  }),
});
export type AcceptSoapDraftInput = z.infer<typeof acceptSoapDraftSchema>;

/** Signs the note exactly as the doctor saw it. */
export const signClinicalNoteSchema = z.object({ revision: z.number().int().positive() });
export type SignClinicalNoteInput = z.infer<typeof signClinicalNoteSchema>;

export const noteTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    notes: z.string().max(NOTE_LIMIT),
    diagnosis: z.string().trim().max(DIAGNOSIS_LIMIT).optional(),
    diagnosisCodes: diagnosisCodesSchema.optional(),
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
  /** The directions in Urdu, as the prescriber saw them (urduDirections, or their own words). */
  directionsUr: z.string().max(300).optional(),
});
export type PrescriptionItemInput = z.infer<typeof prescriptionItemSchema>;

/**
 * Replaces the whole prescription for a visit — not a per-line add/edit/
 * delete API. The response flags medicines that may not be safe with the
 * patient's recorded allergies (matchAllergies). That's a warning, not a
 * refusal: it knows common names only, so the prescriber's own check in the
 * web form is the real safety gate.
 *
 * A medicine the patient is already on, or one listed twice, is different:
 * the save is refused (code repeated_medicine) until the prescriber says
 * they've seen it. `repeatsSeen` names each one that was on their screen, so
 * one added to the patient's list since is still refused.
 */
export const savePrescriptionSchema = z.object({
  items: z.array(prescriptionItemSchema).max(20),
  repeatsSeen: z.array(z.object({ drugName: z.string().max(200), other: z.string().max(500) })).max(20).optional(),
});
export type SavePrescriptionInput = z.infer<typeof savePrescriptionSchema>;
