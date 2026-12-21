import { z } from "zod";
import { emailSchema, phoneSchema } from "./auth";
import {
  FAMILY_RELATIONSHIP,
  GENDER,
  PATIENT_ACUITY,
  PATIENT_PAYER,
  PREFERRED_LANGUAGE,
} from "@careconnect/shared-types";

/**
 * A CNIC or B-Form number (both 13 digits) as people type it, with or
 * without dashes or spaces, stored as 00000-0000000-0.
 */
export function normalizeNationalId(value: string): string {
  const digits = value.replace(/[\s-]/g, "");
  return /^\d{13}$/.test(digits)
    ? `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`
    : value.trim();
}

export const nationalIdSchema = z
  .string()
  .transform(normalizeNationalId)
  .pipe(z.string().regex(/^\d{5}-\d{7}-\d$/, "Enter the 13 digits of the CNIC or B-Form"));

/** Optional on a form: empty clears it. */
const optionalNationalId = z
  .union([z.literal(""), z.null(), nationalIdSchema])
  .transform((v) => (v ? v : null))
  .optional();

export const updatePatientProfileSchema = z.object({
  fullName: z.string().min(1).max(120),
  gender: z.enum(GENDER).optional(),
  dob: z.string().date().optional(),
  preferredLanguage: z.enum(PREFERRED_LANGUAGE),
  /** Contact email, for slips and messages; the sign-in email is separate. Left out: unchanged; null clears. */
  email: z.string().trim().toLowerCase().email().nullable().optional(),
  /** Their CNIC. Left out: unchanged. */
  nationalId: optionalNationalId,
  /** Contact mobile (E.164). Not a sign-in. Left out: unchanged; null clears. */
  phone: phoneSchema.nullable().optional(),
});
export type UpdatePatientProfileInput = z.infer<typeof updatePatientProfileSchema>;

export const addFamilyMemberSchema = z.object({
  fullName: z.string().min(1).max(120),
  relationship: z.enum(FAMILY_RELATIONSHIP),
  dob: z.string().date().optional(),
  gender: z.enum(GENDER).optional(),
  /** Their B-Form (a child) or CNIC. */
  nationalId: optionalNationalId,
});
export type AddFamilyMemberInput = z.infer<typeof addFamilyMemberSchema>;

export const updateFamilyMemberSchema = addFamilyMemberSchema.partial();
export type UpdateFamilyMemberInput = z.infer<typeof updateFamilyMemberSchema>;

/** A practice's own notes on a patient: how closely to watch them, who their doctor is, discharged or not. */
export const updatePatientCareSchema = z.object({
  acuity: z.enum(PATIENT_ACUITY).nullable(),
  primaryDoctorId: z.string().uuid().nullable(),
  discharged: z.boolean(),
});
export type UpdatePatientCareInput = z.infer<typeof updatePatientCareSchema>;

/** Staff recording a patient's CNIC or B-Form, e.g. at the front desk. */
export const updatePatientIdentitySchema = z.object({
  /** Left out: unchanged (staff may see it masked, so can't retype it). Null clears. */
  nationalId: z
    .union([z.literal(""), z.null(), nationalIdSchema])
    .transform((v) => (v ? v : null))
    .optional(),
  /** Left out: unchanged. Null clears. */
  payer: z.enum(PATIENT_PAYER).nullable().optional(),
  /** The household's city; ignored for a family member. */
  city: z.string().trim().max(80).nullable().optional(),
});
export type UpdatePatientIdentityInput = z.infer<typeof updatePatientIdentitySchema>;

/** One person at a practice: an account holder (familyMemberId null) or one of their family members. */
export const patientSubjectSchema = z.object({
  patientId: z.string().uuid(),
  familyMemberId: z.string().uuid().nullable(),
});
export type PatientSubject = z.infer<typeof patientSubjectSchema>;

/** Merge `merged` into `kept` inside the practice (a link; nothing moves between accounts). */
export const mergePatientsSchema = z.object({
  kept: patientSubjectSchema,
  merged: patientSubjectSchema,
});
export type MergePatientsInput = z.infer<typeof mergePatientsSchema>;

/** Two records staff say are different people. */
export const dismissDuplicateSchema = z.object({
  a: patientSubjectSchema,
  b: patientSubjectSchema,
});
export type DismissDuplicateInput = z.infer<typeof dismissDuplicateSchema>;

/** "a,b" in an address, or an array: each value once, empty ones dropped. */
const listOf = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z.preprocess(
    (v) =>
      v === undefined || v === ""
        ? undefined
        : [...new Set((Array.isArray(v) ? v : String(v).split(",")).map((s: unknown) => String(s).trim()).filter(Boolean))],
    z.array(item).min(1).max(max).optional(),
  );

const days = z.coerce.number().int().min(1).max(3650).optional();
const clinicalText = z.string().trim().min(2).max(80).optional();

/**
 * Criteria about health: only for staff who read records, and each search
 * with one is on the audit trail.
 */
export const CLINICAL_SEARCH_KEYS = ["condition", "medicine", "allergy"] as const;

/** The patients list's filters (Patients page, its CSV export and saved searches). */
export const patientListQuerySchema = z.object({
  q: z.string().max(100).optional(),
  tab: z.enum(["all", "current", "new", "discharged", "highPriority"]).optional(),
  acuity: z.enum(PATIENT_ACUITY).optional(),
  /** Primary doctor. */
  doctorId: z.string().uuid().optional(),
  /** Any of these. */
  payer: listOf(z.enum(PATIENT_PAYER), PATIENT_PAYER.length),
  /** Any of these (the household's city). */
  city: listOf(z.string().max(80), 20),
  ageMin: z.coerce.number().int().min(0).max(130).optional(),
  ageMax: z.coerce.number().int().min(0).max(130).optional(),
  /** "1": only the caller's starred patients. */
  favorites: z.enum(["1"]).optional(),
  gender: z.enum(GENDER).optional(),
  /** Seen at this branch in the last so many days. */
  visitedWithin: days,
  /** Not seen at this branch for at least so many days (or never). */
  notVisitedFor: days,
  /** "yes": a visit booked at this branch from now on; "no": none. */
  upcoming: z.enum(["yes", "no"]).optional(),
  /** "1": leave out discharged patients. */
  excludeDischarged: z.enum(["1"]).optional(),
  /** A chronic condition on their summary, or a diagnosis (words or ICD-10 code) on a note here. */
  condition: clinicalText,
  /** On their medications list now, or on their summary. */
  medicine: clinicalText,
  allergy: clinicalText,
});
export type PatientListQuery = z.infer<typeof patientListQuerySchema>;

/**
 * Staff adding a patient (the plan's Add patient). A new household needs an
 * email: it becomes the patient's sign-in (they're emailed a link to set a
 * password). The mobile is a contact number. Linked to a family account
 * instead, they're added as a family member of that patient.
 */
export const addPatientSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120),
    nationalId: z
      .union([z.literal(""), z.null(), nationalIdSchema])
      .transform((v) => (v ? v : null))
      .optional(),
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    dob: z.string().date().optional(),
    gender: z.enum(GENDER).optional(),
    payer: z.enum(PATIENT_PAYER).optional(),
    city: z.string().trim().max(80).optional(),
    household: z
      .object({
        patientId: z.string().uuid(),
        relationship: z.enum(FAMILY_RELATIONSHIP),
      })
      .optional(),
  })
  .refine((v) => v.household || v.email, {
    message: "A new household needs an email address",
    path: ["email"],
  });
export type AddPatientInput = z.infer<typeof addPatientSchema>;

/** Whether any criterion is about health (see CLINICAL_SEARCH_KEYS). */
export function hasClinicalCriteria(query: Partial<PatientListQuery>): boolean {
  return CLINICAL_SEARCH_KEYS.some((key) => !!query[key]);
}

/** A search on the Patients page kept under a name, for the person who saved it at this branch. */
export const savePatientSearchSchema = z.object({
  name: z.string().trim().min(1).max(80),
  query: patientListQuerySchema.refine((q) => Object.values(q).some((v) => v !== undefined), "Nothing to save"),
});
export type SavePatientSearchInput = z.infer<typeof savePatientSearchSchema>;

/** Saved searches each person keeps, per branch. */
export const MAX_SAVED_SEARCHES = 20;

/** Who to call if the patient can't speak for themselves; null removes them. */
export const emergencyContactSchema = z.object({
  contact: z.object({ name: z.string().trim().min(1).max(120), phone: phoneSchema }).nullable(),
});
export type EmergencyContactInput = z.infer<typeof emergencyContactSchema>;
