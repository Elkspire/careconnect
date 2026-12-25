import type {
  CreateClinicalNoteInput,
  CurrentMedicine,
  DiagnosisCode,
  NoteTemplateInput,
  PainPoint,
  PrescriptionItemInput,
  RepeatedMedicine,
  ReturnPrescriptionInput,
  SavePrescriptionInput,
  SendVisitSummaryInput,
  SummaryChannel,
  UpdateClinicalNoteInput,
  VisitHistory,
} from "@careconnect/validation";
import type { PreVisitForm } from "./booking";
import { savedEitherWay } from "./audit";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface ClinicalNote {
  id: string;
  appointmentId: string;
  patientId: string;
  familyMemberId: string | null;
  practitionerId: string;
  notes: string;
  diagnosis: string | null;
  /** ICD-10. */
  diagnosisCodes: DiagnosisCode[];
  painPoints: PainPoint[];
  /** History of present illness, as picked. */
  history: VisitHistory;
  /** Goes up with each change; a change names the one it's changing. */
  revision: number;
  /** Null while it's a draft. A signed note can't be changed. */
  signedAt: string | null;
  /** Null on a signed note from before signing, or if their account is gone. */
  signedByName?: string | null;
  /** Who saved the current prescription, and their name at this branch. */
  prescribedBy: string | null;
  prescribedByName?: string | null;
  /** Saved without "Sign without co-sign": the patient can't see it until the owner co-signs. */
  prescriptionAwaitingCosign: boolean;
  prescriptionCosignedAt: string | null;
  /** Sent back by the owner; still waiting. */
  prescriptionReturnedAt: string | null;
  prescriptionReturnedByName?: string | null;
  prescriptionReturnReason: string | null;
}

export async function getClinicalNote(
  clinicId: string,
  appointmentId: string,
): Promise<ClinicalNote | null> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}`);
  if (res.status === 404) {
    return null;
  }
  return parseJsonOrThrow(res, "Get clinical note");
}

export async function createClinicalNote(
  clinicId: string,
  input: CreateClinicalNoteInput,
): Promise<ClinicalNote> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Create clinical note");
}

export async function updateClinicalNote(
  clinicId: string,
  appointmentId: string,
  input: UpdateClinicalNoteInput,
): Promise<ClinicalNote> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Update clinical note");
}

/** Signs the note as it stands at this revision; it can't change after. */
export async function signClinicalNote(
  clinicId: string,
  appointmentId: string,
  revision: number,
): Promise<{ signedAt: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/sign`, {
    method: "POST",
    body: JSON.stringify({ revision }),
  });
  return parseJsonOrThrow(res, "Sign clinical note");
}

/** A ready-made note, shared across the practice. */
export interface NoteTemplate {
  id: string;
  name: string;
  notes: string;
  diagnosis: string | null;
  diagnosisCodes: DiagnosisCode[];
  history: VisitHistory;
  /** Theirs, or they own the practice. */
  canEdit: boolean;
}

export async function listNoteTemplates(clinicId: string): Promise<NoteTemplate[]> {
  return parseJsonOrThrow(await authedFetch(`/clinics/${clinicId}/note-templates`), "List note templates");
}

/** Adds a template, or changes the one with this id. */
export async function saveNoteTemplate(
  clinicId: string,
  templateId: string | undefined,
  input: NoteTemplateInput,
): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/note-templates${templateId ? `/${templateId}` : ""}`, {
    method: templateId ? "PUT" : "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save note template");
}

export async function deleteNoteTemplate(clinicId: string, templateId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/note-templates/${templateId}`, { method: "DELETE" });
  await parseJsonOrThrow(res, "Delete note template");
}

export interface PrescriptionItem {
  drugName: string;
  dosage: string | null;
  frequency: string | null;
  duration: string | null;
  instructions: string | null;
  /** The directions in Urdu, as the prescriber approved them. */
  directionsUr: string | null;
}

/** A saved line. Its id changes whenever the prescription is saved. */
export interface PrescriptionLine extends PrescriptionItem {
  id: string;
}

export interface MyClinicalHistoryEntry {
  appointmentId: string;
  /** Null, like the rest of the note, until the doctor signs it. */
  notes: string | null;
  diagnosis: string | null;
  diagnosisCodes: DiagnosisCode[] | null;
  painPoints: PainPoint[] | null;
  history: VisitHistory | null;
  createdAt: string;
  subjectType: string;
  familyMemberFullName: string | null;
  practitionerFullName: string;
  clinicName: string;
  scheduledStart: string;
  /** Written, but waiting for the clinic owner's co-sign; the items come once it has gone out. */
  prescriptionAwaitingCosign: boolean;
  prescriptionItems: PrescriptionItem[];
  /** The doctor sent a summary: /patient/visits/:appointmentId. */
  hasSummary: boolean;
}

/** A patient's own doctor-authored visit history, across every clinic they've visited. */
export async function listMyClinicalHistory(): Promise<MyClinicalHistoryEntry[]> {
  const res = await authedFetch("/patients/me/clinical-history");
  return parseJsonOrThrow(res, "List clinical history");
}

/** The patient's (or family member's) recorded allergies for this appointment, shown before writing a note/prescription. */
export async function getAppointmentAllergies(
  clinicId: string,
  appointmentId: string,
): Promise<string[]> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/allergies`);
  return parseJsonOrThrow(res, "Get appointment allergies");
}

export async function getPrescription(
  clinicId: string,
  appointmentId: string,
): Promise<PrescriptionLine[]> {
  const res = await authedFetch(
    `/clinics/${clinicId}/clinical-notes/${appointmentId}/prescription`,
  );
  // A prescription belongs to a note; before the first one is saved there is none.
  if (res.status === 404) {
    return [];
  }
  return parseJsonOrThrow(res, "Get prescription");
}

export async function savePrescription(
  clinicId: string,
  appointmentId: string,
  items: PrescriptionItemInput[],
  /** The repeated medicines the prescriber has seen; the API refuses any others. */
  repeatsSeen: SavePrescriptionInput["repeatsSeen"],
): Promise<{ allergyWarnings: string[]; recorded: boolean }> {
  const res = await authedFetch(
    `/clinics/${clinicId}/clinical-notes/${appointmentId}/prescription`,
    { method: "POST", body: JSON.stringify({ items, repeatsSeen }) },
  );
  const { result, recorded } = await savedEitherWay(
    parseJsonOrThrow<{ allergyWarnings: string[] }>(res, "Save prescription"),
    // The API sends these even when it couldn't record the save.
    (body) => ({ allergyWarnings: (body.allergyWarnings as string[] | undefined) ?? [] }),
  );
  return { allergyWarnings: result.allergyWarnings, recorded };
}

/**
 * The owner approves a prescription that was waiting for them; the patient
 * gets it now. `itemIds` are the lines they read: refused if those changed.
 */
export async function cosignPrescription(
  clinicId: string,
  appointmentId: string,
  itemIds: string[],
): Promise<object> {
  const res = await authedFetch(
    `/clinics/${clinicId}/clinical-notes/${appointmentId}/prescription/cosign`,
    { method: "POST", body: JSON.stringify({ itemIds }) },
  );
  return parseJsonOrThrow(res, "Co-sign prescription");
}

/** Back to whoever wrote it, with a reason. */
export async function returnPrescription(
  clinicId: string,
  appointmentId: string,
  input: ReturnPrescriptionInput,
): Promise<object> {
  const res = await authedFetch(
    `/clinics/${clinicId}/clinical-notes/${appointmentId}/prescription/return`,
    { method: "POST", body: JSON.stringify(input) },
  );
  return parseJsonOrThrow(res, "Send prescription back");
}

/** A prescription waiting for the owner, with what they need to decide. */
export interface QueuedPrescription {
  appointmentId: string;
  patientId: string;
  familyMemberId: string | null;
  scheduledStart: string;
  patientFullName: string;
  mrn: string;
  dob: string | null;
  gender: string | null;
  diagnosis: string | null;
  diagnosisCodes: DiagnosisCode[];
  prescribedByName: string | null;
  writtenAt: string;
  returnedAt: string | null;
  returnedByName: string | null;
  returnReason: string | null;
  items: PrescriptionLine[];
  allergies: string[];
  /** The drugs that match a recorded allergy. */
  allergyWarnings: string[];
  repeats: RepeatedMedicine[];
}

/** Everyone's for the owner (`canDecide`), their own for anyone else. Oldest first. */
export async function listCosignQueue(
  clinicId: string,
): Promise<{ canDecide: boolean; prescriptions: QueuedPrescription[] }> {
  return parseJsonOrThrow(await authedFetch(`/clinics/${clinicId}/clinical-notes/cosign-queue`), "List co-sign queue");
}

/** Where a visit's summary can go, and how the last one went. */
export interface SentVisitSummary {
  hasAccount: boolean;
  /** With the middle hidden, like the phone: enough to check it's the right one. */
  email: string | null;
  phone: string | null;
  asksBirthYear: boolean;
  sent: {
    advice: string | null;
    followUpOn: string | null;
    deliveries: Partial<Record<SummaryChannel, SummaryDelivery>>;
    sentAt: string;
    sentByName: string | null;
    openedAt: string | null;
  } | null;
}
export interface SummaryDelivery {
  status: "sent" | "failed";
  error?: string;
  at: string;
}

/** What the patient sent before the visit; null if nothing. */
export async function getPreVisitForm(clinicId: string, appointmentId: string): Promise<PreVisitForm | null> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/pre-visit-form`);
  return (await parseJsonOrThrow<{ form: PreVisitForm | null }>(res, "Get pre-visit form")).form;
}

export async function getSentVisitSummary(clinicId: string, appointmentId: string): Promise<SentVisitSummary> {
  return parseJsonOrThrow(
    await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/summary`),
    "Get visit summary",
  );
}

export async function sendVisitSummary(
  clinicId: string,
  appointmentId: string,
  input: SendVisitSummaryInput,
): Promise<{ deliveries: Partial<Record<SummaryChannel, SummaryDelivery>> }> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/summary`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Send visit summary");
}

export interface AwaitingCosign {
  appointmentId: string;
  scheduledStart: string;
  patientFullName: string;
  prescribedByName: string | null;
  updatedAt: string;
}

/** The owner's queue of prescriptions waiting for their co-sign at this branch. */
export async function listAwaitingCosign(clinicId: string): Promise<AwaitingCosign[]> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/awaiting-cosign`);
  return parseJsonOrThrow(res, "List prescriptions awaiting co-sign");
}

/** ICD-10 codes matching a name or code; everyday diagnoses for an empty search. */
export async function searchIcd10(clinicId: string, q: string): Promise<DiagnosisCode[]> {
  return parseJsonOrThrow(
    await authedFetch(`/clinics/${clinicId}/icd10?q=${encodeURIComponent(q)}`),
    "Search diagnosis codes",
  );
}

/** What the patient is already taking, to check a new prescription against. */
export async function listCurrentMedicines(clinicId: string, appointmentId: string): Promise<CurrentMedicine[]> {
  const res = await authedFetch(`/clinics/${clinicId}/clinical-notes/${appointmentId}/current-medicines`);
  // Like the prescription, there's nothing to ask about before there's a note.
  if (res.status === 404) return [];
  return parseJsonOrThrow(res, "List current medicines");
}
