import type {
  AddFamilyMemberInput,
  UpdateFamilyMemberInput,
  UpdatePatientProfileInput,
} from "@careconnect/validation";
import type { MedicationFrequency, MedicationTiming } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import type { Adherence } from "./clinic";

export interface PatientProfile {
  id: string;
  fullName: string;
  gender: string | null;
  dob: string | null;
  preferredLanguage: string;
  email: string | null;
  /** CC-#####, their CareConnect record number. */
  mrn: string;
  /** Their CNIC, 00000-0000000-0. */
  nationalId: string | null;
  /** Contact mobile (E.164), for reminders. */
  phone: string | null;
}

export interface FamilyMember {
  id: string;
  patientId: string;
  fullName: string;
  relationship: string;
  dob: string | null;
  gender: string | null;
  mrn: string;
  /** B-Form (a child) or CNIC. */
  nationalId: string | null;
}

export async function getMyProfile(): Promise<PatientProfile | null> {
  const res = await authedFetch("/patients/me");
  if (res.status === 404) {
    return null;
  }
  return parseJsonOrThrow(res, "Get patient profile");
}

export async function upsertMyProfile(input: UpdatePatientProfileInput): Promise<PatientProfile> {
  const res = await authedFetch("/patients/me", { method: "PUT", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Update patient profile");
}

export async function listFamilyMembers(): Promise<FamilyMember[]> {
  const res = await authedFetch("/patients/me/family-members");
  return parseJsonOrThrow(res, "List family members");
}

export async function updateFamilyMember(
  familyMemberId: string,
  input: UpdateFamilyMemberInput,
): Promise<FamilyMember> {
  const res = await authedFetch(`/patients/me/family-members/${familyMemberId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Update family member");
}

export async function addFamilyMember(input: AddFamilyMemberInput): Promise<FamilyMember> {
  const res = await authedFetch("/patients/me/family-members", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Add family member");
}

/** One of today's medicines for the patient or a family member, with today's doses. */
export interface TodaysMedicine {
  id: string;
  familyMemberId: string | null;
  /** Whose medicine: the patient or a family member. */
  forName: string;
  practiceName: string;
  drugName: string;
  dose: string | null;
  frequency: MedicationFrequency;
  timesPerDay: number | null;
  days: number[] | null;
  timing: MedicationTiming | null;
  startDate: string;
  endDate: string | null;
  /** The clinic-local date these doses are for. */
  today: string;
  /** Today's doses, in order; none for "as needed" or a day it isn't due. */
  slots: Array<{ slot: number; takenAt: string | null }>;
  adherence: Adherence;
  lastTakenAt: string | null;
}

export async function getTodaysMedicines(): Promise<TodaysMedicine[]> {
  const res = await authedFetch("/patients/me/medications/today");
  return parseJsonOrThrow(res, "Get today's medicines");
}

/** Checks off (taken) or un-checks one of today's doses. */
export async function setDoseTaken(medicationId: string, slot: number, taken: boolean): Promise<void> {
  const res = taken
    ? await authedFetch(`/patients/me/medications/${medicationId}/doses`, {
        method: "POST",
        body: JSON.stringify({ slot }),
      })
    : await authedFetch(`/patients/me/medications/${medicationId}/doses/${slot}`, { method: "DELETE" });
  await parseJsonOrThrow(res, "Record dose");
}
