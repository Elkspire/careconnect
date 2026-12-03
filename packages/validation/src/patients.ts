import { z } from "zod";
import {
  FAMILY_RELATIONSHIP,
  GENDER,
  PATIENT_ACUITY,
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
  email: z.string().email().optional(),
  /** Their CNIC. Left out: unchanged. */
  nationalId: optionalNationalId,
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
  nationalId: z
    .union([z.literal(""), z.null(), nationalIdSchema])
    .transform((v) => (v ? v : null)),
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
