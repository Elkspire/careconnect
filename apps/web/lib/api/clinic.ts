import type {
  CheckInAppointmentInput,
  DeclineAppointmentRequestInput,
  StaffCreateAppointmentInput,
  CreateClinicInput,
  CreateScheduleBlockInput,
  ScheduleBreak,
  VisitTypeFee,
  InviteStaffInput,
  RecordVitalsInput,
  VitalMeasure,
  VitalTargets,
  AddMedicationInput,
  UpsertMedicalSummaryInput,
  AddPatientInput,
  PatientListQuery,
  UpdatePatientCareInput,
  UpdatePatientIdentityInput,
  UpdateSecuritySettingsInput,
  UpsertPractitionerClinicInput,
  UpdateQuietHoursInput,
  AlertRuleHit,
  AlertRuleInput,
  SaveAlertRuleInput,
  SaveDashboardInput,
  DashboardWidgetSetting,
  DiagnosisCode,
  PainPoint,
  VisitHistory,
  WeeklyTimings,
} from "@careconnect/validation";
import type {
  AppointmentStatus,
  ClinicStaffRole,
  PatientAcuity,
  PractitionerType,
  PatientPayer,
  PatientStatus,
  CollectPayment,
  DoctorStatus,
  TriageFlag,
  MedicationFrequency,
  MedicationTiming,
  VisitStage,
  VisitType,
} from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import type { MedicalSummary } from "./medical-summary";

/** A branch of a clinic organisation (see supabase 0027_organisations.sql). */
export interface Clinic {
  id: string;
  slug: string;
  organisationId: string;
  name: string;
  city: string;
  area: string;
  address: string;
  phone: string | null;
}

export async function createClinic(input: CreateClinicInput): Promise<Clinic> {
  const res = await authedFetch("/clinics", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Create clinic");
}

export interface TodayAppointment {
  appointmentId: string;
  scheduledStart: string;
  /** booked (still to arrive), checked_in or completed; on the desk's list also no_show or cancelled. */
  status: string;
  /** Where a checked-in patient is in the clinic; null otherwise. */
  visitStage: VisitStage | null;
  /** When they moved to that stage. */
  stageChangedAt: string | null;
  reason: string | null;
  /** The fee quoted at booking (PKR), as a decimal string. */
  fee: string | null;
  practitionerId: string;
  practitionerFullName: string;
  /** "A-012" once checked in. */
  token: string | null;
  /** The token's number (12 for "A-012"), for ordering the queue. */
  tokenNumber: number | null;
  triageFlags: TriageFlag[];
  payer: PatientPayer | null;
  collectPayment: CollectPayment | null;
  familyMemberId: string | null;
  patientMrn: string;
  patientDob: string | null;
  patientGender: string | null;
  /** The patient's usual payer, the check-in wizard's starting choice. */
  usualPayer: PatientPayer | null;
  patientId: string;
  patientFullName: string;
  patientPhone: string | null;
  visitType: VisitType;
  /** Where to go, for a home visit. */
  visitAddress: string | null;
  /** Whether "Send by email" on the token slip has somewhere to send. */
  patientHasEmail: boolean;
  patientEmail: string | null;
  /** Messages only reach patients with an app account. */
  patientHasAccount: boolean;
}

/** The practice's own notes on a patient (shared by its branches). */
export interface PatientCare {
  acuity: PatientAcuity | null;
  status: PatientStatus;
  primaryDoctorId: string | null;
  primaryDoctorName: string | null;
  dischargedAt: string | null;
}

/** Another record at the practice, as shown in a duplicate warning or a merge. */
export interface PracticePerson {
  patientId: string;
  familyMemberId: string | null;
  fullName: string | null;
  mrn: string | null;
  /** Masked like the rest of the record for staff who aren't doctors. */
  nationalId: string | null;
  dob: string | null;
  phone: string | null;
  email: string | null;
}

export type DuplicateReason = "nationalId" | "phoneDob";

/** What a record's page says about duplicates and merges at this practice. */
export interface MergeView {
  /** This record was merged into another: the clinic shows that one. */
  mergedInto: (PracticePerson & { mergeId: string }) | null;
  /** Records merged into this one. */
  mergedHere: Array<PracticePerson & { mergeId: string; mergedAt: string }>;
  possibleDuplicates: Array<PracticePerson & { reasons: DuplicateReason[] }>;
}

export interface ClinicPatient {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  guardianFullName: string | null;
  /** CC-#####. */
  mrn: string;
  /** CNIC or B-Form; masked (61101-•••••••-3) for staff who aren't doctors when the clinic masks them. */
  nationalId: string | null;
  dob: string | null;
  gender: string | null;
  phone: string | null;
  email: string | null;
  /** Null for someone the clinic registered who hasn't visited yet. */
  lastVisit: string | null;
  payer: PatientPayer | null;
  /** The household's city. */
  city: string | null;
  /** When vitals were last recorded at this branch (the data check's "older than 90 days"). */
  vitalsRecordedAt: string | null;
  /** Starred by the signed-in staff member. */
  favorite: boolean;
  acuity: PatientAcuity | null;
  status: PatientStatus;
  primaryDoctorId: string | null;
  primaryDoctorName: string | null;
}

export interface ClinicWaitlistEntry {
  id: string;
  practitionerId: string;
  practitionerFullName: string;
  patientId: string;
  patientFullName: string;
  patientPhone: string | null;
  subjectType: string;
  familyMemberFullName: string | null;
  requestedDate: string;
  status: string;
  createdAt: string;
  patientEmail: string | null;
}

export interface ClinicStaffMember {
  id: string;
  clinicId: string;
  userId: string;
  role: ClinicStaffRole;
  status: string;
  revokedPermissions: string[];
  fullName: string | null;
  phone: string | null;
  email: string | null;
}

export interface ClinicAppointmentSummary {
  appointmentId: string;
  scheduledStart: string;
  status: string;
  visitType: VisitType;
  reason: string | null;
  practitionerName: string;
  /** Set when the visit came from a record merged into this one: that record's MRN. */
  fromMrn?: string | null;
}

export interface ClinicFamilyMemberSummary {
  familyMemberId: string;
  fullName: string;
  /** Null when they have only booked, cancelled or missed visits. */
  lastVisit: string | null;
}

export interface ClinicPatientDetail extends MergeView {
  patient: {
    patientId: string;
    fullName: string;
    mrn: string;
    nationalId: string | null;
    payer: PatientPayer | null;
    city: string | null;
    phone: string | null;
    email: string | null;
    gender: string | null;
    dob: string | null;
    preferredLanguage: string;
  };
  care: PatientCare;
  /** Starred by the signed-in staff member. */
  favorite: boolean;
  appointments: ClinicAppointmentSummary[];
  familyMembers: ClinicFamilyMemberSummary[];
}

export interface ClinicFamilyMemberDetail extends MergeView {
  familyMember: {
    familyMemberId: string;
    fullName: string;
    mrn: string;
    nationalId: string | null;
    payer: PatientPayer | null;
    guardianCity: string | null;
    relationship: string;
    gender: string | null;
    dob: string | null;
    guardianPatientId: string;
    guardianFullName: string;
    guardianPhone: string | null;
    guardianEmail: string | null;
    /** The account holder's. */
    preferredLanguage: string;
  };
  care: PatientCare;
  favorite: boolean;
  appointments: ClinicAppointmentSummary[];
}

export interface ClinicRecord {
  id: string;
  fileName: string;
  recordType: string;
  source: "patient_upload" | "clinic_push";
  mimeType: string;
  linkedAppointmentId: string | null;
  createdAt: string;
}

export interface PatientAssignment {
  id: string;
  juniorDoctorUserId: string;
  juniorDoctorFullName: string;
  patientId: string;
  patientFullName: string;
  familyMemberId: string | null;
  familyMemberFullName: string | null;
  createdAt: string;
}

export interface ClinicAnalyticsDay {
  day: string;
  visits: number;
  cancelled: number;
  noShows: number;
  estimatedRevenue: string;
}

export interface ClinicAnalytics {
  windowDays: number;
  daily: ClinicAnalyticsDay[];
  totals: {
    visits: number;
    cancelled: number;
    noShows: number;
    estimatedRevenue: number;
    uniquePatients: number;
  };
  byPractitioner: Array<{ practitionerId: string; practitionerFullName: string; visits: number }>;
}

export interface Vitals {
  id: string;
  appointmentId: string;
  systolicMmhg: number | null;
  diastolicMmhg: number | null;
  pulseBpm: number | null;
  weightKg: string | null;
  temperatureF: string | null;
  glucoseMgDl: number | null;
  spo2Percent: number | null;
  recordedBy: string;
  recordedByName: string | null;
  recordedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function listMyClinics(): Promise<Clinic[]> {
  const res = await authedFetch("/clinics/mine");
  return parseJsonOrThrow(res, "List my clinics");
}

export async function listToday(clinicId: string): Promise<TodayAppointment[]> {
  const res = await authedFetch(`/clinics/${clinicId}/today`);
  return parseJsonOrThrow(res, "List today's appointments");
}

export async function listClinicWaitlist(clinicId: string): Promise<ClinicWaitlistEntry[]> {
  const res = await authedFetch(`/clinics/${clinicId}/waitlist`);
  return parseJsonOrThrow(res, "List clinic waitlist");
}

/** What checking in gives back for the token slip. */
export interface CheckInResult {
  /** "A-012". */
  token: string | null;
  /** The doctor's patients still waiting with a lower token. */
  patientsAhead: number;
  /** A rough wait: a slot per patient ahead. */
  estimatedWaitMinutes: number;
  updatedAt: string;
}

export async function checkIn(clinicId: string, input: CheckInAppointmentInput): Promise<CheckInResult> {
  const res = await authedFetch(`/clinics/${clinicId}/check-in`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Check in patient");
}

/**
 * Moves a checked-in patient along the queue; "done" completes the visit.
 * `from` is the stage on screen: the API refuses (409) if someone else has
 * moved them since.
 */
export async function moveVisitStage(
  clinicId: string,
  appointmentId: string,
  stage: VisitStage | "done",
  from?: VisitStage,
): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${appointmentId}/stage`, {
    method: "POST",
    body: JSON.stringify({ stage, from }),
  });
  await parseJsonOrThrow(res, "Move patient along the queue");
}

/** A doctor at the branch, on the Today page's status strip. */
export interface DoctorStatusRow {
  practitionerId: string;
  fullName: string;
  /** The A in their tokens. */
  tokenPrefix: string | null;
  status: DoctorStatus;
  /** Running late: by how much. Prayer break: back in how long (if said). */
  minutes: number | null;
  /** When it was set (today), or null. */
  since: string | null;
  /** Patients booked or waiting who haven't seen them yet today. */
  stillToSee: number;
  /** Of those, the ones a delay email reaches (they have an app account). */
  reachable: number;
  /** Today's last "running late" email to their patients. */
  delayNotifiedAt: string | null;
  delayNotifiedMinutes: number | null;
}

/** The key in the branch's waiting-room TV link (made on first use). */
export async function getTvLink(clinicId: string): Promise<{ key: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tv-link`);
  return parseJsonOrThrow(res, "Get TV link");
}

/** A new key; TVs on the old link stop working. */
export async function replaceTvLink(clinicId: string): Promise<{ key: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tv-link`, { method: "POST" });
  return parseJsonOrThrow(res, "Replace TV link");
}

export async function listDoctorStatus(clinicId: string): Promise<DoctorStatusRow[]> {
  const res = await authedFetch(`/clinics/${clinicId}/doctors/status`);
  return parseJsonOrThrow(res, "List doctors' status");
}

export async function setDoctorStatus(
  clinicId: string,
  practitionerId: string,
  status: DoctorStatus,
  minutes?: number,
): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/doctors/${practitionerId}/status`, {
    method: "POST",
    body: JSON.stringify({ status, minutes }),
  });
  await parseJsonOrThrow(res, "Set doctor status");
}

/** Texts the doctor's patients still to be seen today; how many it texted. */
export async function notifyDelay(
  clinicId: string,
  practitionerId: string,
  minutes: number,
): Promise<{ notified: number; emailed: number; unreachable: number }> {
  const res = await authedFetch(`/clinics/${clinicId}/doctors/${practitionerId}/notify-delay`, {
    method: "POST",
    body: JSON.stringify({ minutes }),
  });
  return parseJsonOrThrow(res, "Tell patients the doctor is running late");
}

/** The list's filters as query parameters (also the CSV export's); `q` searches name, MRN, phone, email and CNIC / B-Form. */
export function patientListQuery(filters: Partial<PatientListQuery>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value).trim());
  }
  return params.size > 0 ? `?${params}` : "";
}

export async function listClinicPatients(
  clinicId: string,
  filters: Partial<PatientListQuery> = {},
): Promise<ClinicPatient[]> {
  const res = await authedFetch(`/clinics/${clinicId}/patients${patientListQuery(filters)}`);
  return parseJsonOrThrow(res, "List clinic patients");
}

/** The list as CSV (owner only); the API puts the export on the audit trail. */
export async function exportClinicPatients(
  clinicId: string,
  filters: Partial<PatientListQuery>,
): Promise<Response> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/export${patientListQuery(filters)}`);
  if (!res.ok) {
    throw new Error(`Export patients failed: ${res.status}`);
  }
  return res;
}

/** Why the API wouldn't register someone: already here (with who), elsewhere, or the email has an account. */
export type AddPatientRefusal =
  | { code: "exists_here"; existing: { patientId: string; familyMemberId: string | null; fullName: string; mrn: string } }
  | { code: "exists_elsewhere" | "email_has_account" };

export interface AddedPatient {
  patientId: string;
  familyMemberId: string | null;
  mrn: string;
  fullName: string;
  /** They were a patient at another branch: that record is now on this branch's list too. */
  alreadyPatient: boolean;
}

export async function addClinicPatient(
  clinicId: string,
  input: AddPatientInput,
): Promise<AddedPatient | { refused: AddPatientRefusal }> {
  const res = await authedFetch(`/clinics/${clinicId}/patients`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (res.status === 409) {
    return { refused: (await res.json()) as AddPatientRefusal };
  }
  return parseJsonOrThrow(res, "Add patient");
}

export async function setPatientFavorite(
  clinicId: string,
  subject: { patientId: string; familyMemberId: string | null },
  favorite: boolean,
): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/favorites`, {
    method: favorite ? "PUT" : "DELETE",
    body: JSON.stringify(subject),
  });
  if (!res.ok) {
    throw new Error(`Star patient failed: ${res.status}`);
  }
}

export interface LatestVitals {
  systolicMmhg: number | null;
  diastolicMmhg: number | null;
  pulseBpm: number | null;
  weightKg: string | number | null;
  temperatureF: string | number | null;
  glucoseMgDl: number | null;
  spo2Percent: number | null;
  recordedAt: string;
}

/** The side panel's latest vitals (viewRecords; audited as a view). */
export async function getLatestVitals(
  clinicId: string,
  patientId: string,
  familyMemberId: string | null,
): Promise<LatestVitals | null> {
  const res = await authedFetch(
    `/clinics/${clinicId}/patients/${patientId}${familyMemberId ? `/family/${familyMemberId}` : ""}/vitals/latest`,
  );
  return parseJsonOrThrow(res, "Get latest vitals");
}

/** The practice's doctors, to pick a primary doctor from. */
export async function listPrimaryDoctors(
  clinicId: string,
): Promise<Array<{ id: string; fullName: string }>> {
  const res = await authedFetch(`/clinics/${clinicId}/primary-doctors`);
  return parseJsonOrThrow(res, "List primary doctors");
}

const subjectPath = (clinicId: string, patientId: string, familyMemberId?: string) =>
  `/clinics/${clinicId}/patients/${patientId}${familyMemberId ? `/family/${familyMemberId}` : ""}`;

export async function updatePatientCare(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  input: UpdatePatientCareInput,
): Promise<PatientCare> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/care`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save patient care details");
}

export async function updatePatientIdentity(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  input: UpdatePatientIdentityInput,
): Promise<void> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/identity`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  await parseJsonOrThrow(res, "Save CNIC / B-Form");
}

export async function getClinicPatientDetail(
  clinicId: string,
  patientId: string,
): Promise<ClinicPatientDetail> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/${patientId}`);
  return parseJsonOrThrow(res, "Get clinic patient detail");
}

export async function getClinicFamilyMemberDetail(
  clinicId: string,
  patientId: string,
  familyMemberId: string,
): Promise<ClinicFamilyMemberDetail> {
  const res = await authedFetch(
    `/clinics/${clinicId}/patients/${patientId}/family/${familyMemberId}`,
  );
  return parseJsonOrThrow(res, "Get clinic family member detail");
}

export interface TimelineReading {
  appointmentId: string;
  at: string;
  systolicMmhg: number | null;
  diastolicMmhg: number | null;
  pulseBpm: number | null;
  weightKg: string | number | null;
  temperatureF: string | number | null;
  glucoseMgDl: number | null;
  spo2Percent: number | null;
  recordedByName: string | null;
}

/** A record's notes, prescriptions, readings and files; its visits come with the patient's details. */
export interface PatientTimeline {
  notes: Array<{
    appointmentId: string;
    at: string;
    visitAt: string;
    diagnosis: string | null;
    diagnosisCodes: DiagnosisCode[];
    painPoints: PainPoint[];
    /** The start of the note. */
    excerpt: string;
    history: VisitHistory;
    /** False while it's a draft. */
    signed: boolean;
    authorName: string | null;
  }>;
  prescriptions: Array<{
    appointmentId: string;
    at: string;
    prescribedByName: string | null;
    awaitingCosign: boolean;
    items: Array<{
      drugName: string;
      dosage: string | null;
      frequency: string | null;
      duration: string | null;
    }>;
  }>;
  /** Newest first. */
  readings: TimelineReading[];
  records: ClinicRecord[];
  /** The patient's own target ranges; a measure not here uses the usual adult one. */
  targets: VitalTargets;
}

/** viewRecords; audited as a view. */
export async function getPatientTimeline(
  clinicId: string,
  patientId: string,
  familyMemberId?: string,
): Promise<PatientTimeline> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/timeline`);
  return parseJsonOrThrow(res, "Get patient timeline");
}

export async function getClinicRecordSignedUrl(
  clinicId: string,
  recordId: string,
): Promise<{ url: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/records/${recordId}/signed-url`);
  return parseJsonOrThrow(res, "Get clinic record link");
}

export async function getPatientMedicalSummary(
  clinicId: string,
  patientId: string,
): Promise<MedicalSummary | null> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/${patientId}/medical-summary`);
  return parseJsonOrThrow(res, "Get patient medical summary");
}

export async function upsertPatientMedicalSummary(
  clinicId: string,
  patientId: string,
  input: UpsertMedicalSummaryInput,
): Promise<MedicalSummary> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/${patientId}/medical-summary`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Update patient medical summary");
}

/** Replaces the patient's own target ranges (editRecords; audited). */
export async function saveVitalTargets(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  targets: VitalTargets,
): Promise<VitalTargets> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/vital-targets`, {
    method: "PUT",
    body: JSON.stringify(targets),
  });
  return parseJsonOrThrow(res, "Save vital targets");
}

export async function getFamilyMemberMedicalSummary(
  clinicId: string,
  patientId: string,
  familyMemberId: string,
): Promise<MedicalSummary | null> {
  const res = await authedFetch(
    `/clinics/${clinicId}/patients/${patientId}/family/${familyMemberId}/medical-summary`,
  );
  return parseJsonOrThrow(res, "Get family member medical summary");
}

export async function upsertFamilyMemberMedicalSummary(
  clinicId: string,
  patientId: string,
  familyMemberId: string,
  input: UpsertMedicalSummaryInput,
): Promise<MedicalSummary> {
  const res = await authedFetch(
    `/clinics/${clinicId}/patients/${patientId}/family/${familyMemberId}/medical-summary`,
    { method: "PUT", body: JSON.stringify(input) },
  );
  return parseJsonOrThrow(res, "Update family member medical summary");
}

export async function listStaff(clinicId: string): Promise<ClinicStaffMember[]> {
  const res = await authedFetch(`/clinics/${clinicId}/staff`);
  return parseJsonOrThrow(res, "List clinic staff");
}

export async function inviteStaff(
  clinicId: string,
  input: InviteStaffInput,
): Promise<ClinicStaffMember> {
  const res = await authedFetch(`/clinics/${clinicId}/staff`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Invite staff");
}

export async function revokeStaff(clinicId: string, staffId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/staff/${staffId}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`Revoke staff failed: ${res.status}`);
  }
}

/** For a staff member who lost their authenticator: they set it up again at next sign-in. */
export async function resetSecondStep(clinicId: string, staffId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/staff/${staffId}/second-step`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res, "Reset authenticator");
}

export async function listPatientAssignments(clinicId: string): Promise<PatientAssignment[]> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-assignments`);
  return parseJsonOrThrow(res, "List patient assignments");
}

export async function assignPatient(
  clinicId: string,
  input: { juniorDoctorUserId: string; patientId: string; familyMemberId?: string },
): Promise<PatientAssignment> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-assignments`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Assign patient");
}

export async function unassignPatient(clinicId: string, assignmentId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-assignments/${assignmentId}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    throw new Error(`Unassign patient failed: ${res.status}`);
  }
}

export async function recordVitals(
  clinicId: string,
  appointmentId: string,
  input: RecordVitalsInput,
): Promise<Vitals> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${appointmentId}/vitals`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Record vitals");
}

export async function getVitals(clinicId: string, appointmentId: string): Promise<Vitals | null> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${appointmentId}/vitals`);
  return parseJsonOrThrow(res, "Get vitals");
}

/** An open or acknowledged alert: vitals out of range, one of the practice's rules met, or a red flag on a pre-visit form. */
export interface VitalAlert {
  id: string;
  /** The record it shows on (merges followed). */
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  mrn: string;
  dob: string | null;
  gender: string | null;
  readings: Array<{ measure: VitalMeasure; value: number; flag: "high" | "low" }>;
  /** The practice's rules that were met, as they stood then. */
  ruleHits: AlertRuleHit[];
  raisedAt: string;
  /** The visit's doctor; null if it's about a medicine. */
  doctorName: string | null;
  recordedByName: string | null;
  /** The visit whose pre-visit form raised it, and the number to call; null for other alerts. */
  preVisitAppointmentId: string | null;
  phone: string | null;
  acknowledgedAt: string | null;
  acknowledgedByName: string | null;
  acknowledgeNote: string | null;
}

/** Open alerts at this branch, newest first: the Today page. */
export async function listVitalAlerts(clinicId: string): Promise<VitalAlert[]> {
  const res = await authedFetch(`/clinics/${clinicId}/vital-alerts`);
  return parseJsonOrThrow(res, "List vital alerts");
}

/** Those acknowledged in the last 30 days, latest first. */
export async function listAcknowledgedAlerts(clinicId: string): Promise<VitalAlert[]> {
  const res = await authedFetch(`/clinics/${clinicId}/vital-alerts/acknowledged`);
  return parseJsonOrThrow(res, "List acknowledged alerts");
}

export async function acknowledgeVitalAlert(
  clinicId: string,
  alertId: string,
  note: string | undefined,
): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/vital-alerts/${alertId}/acknowledge`, {
    method: "POST",
    body: JSON.stringify({ note }),
  });
  return parseJsonOrThrow(res, "Acknowledge vital alert");
}

export interface AlertRule {
  id: string;
  enabled: boolean;
  rule: AlertRuleInput;
}

/** What raises an alert at this practice (owner only). */
export async function listAlertRules(clinicId: string): Promise<{ outsideRange: boolean; rules: AlertRule[] }> {
  return parseJsonOrThrow(await authedFetch(`/clinics/${clinicId}/alert-rules`), "List alert rules");
}

/** Adds a rule, or changes the one with this id. */
export async function saveAlertRule(
  clinicId: string,
  ruleId: string | undefined,
  input: SaveAlertRuleInput,
): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/alert-rules${ruleId ? `/${ruleId}` : ""}`, {
    method: ruleId ? "PUT" : "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save alert rule");
}

export async function deleteAlertRule(clinicId: string, ruleId: string): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/alert-rules/${ruleId}`, { method: "DELETE" });
  return parseJsonOrThrow(res, "Delete alert rule");
}

/** The built-in alert for readings outside targets or the usual ranges. */
export async function saveAlertDefaults(clinicId: string, outsideRange: boolean): Promise<object> {
  const res = await authedFetch(`/clinics/${clinicId}/alert-rules/defaults`, {
    method: "PUT",
    body: JSON.stringify({ outsideRange }),
  });
  return parseJsonOrThrow(res, "Save alert settings");
}

export async function getClinicAnalytics(clinicId: string): Promise<ClinicAnalytics> {
  const res = await authedFetch(`/clinics/${clinicId}/analytics`);
  return parseJsonOrThrow(res, "Get clinic analytics");
}

export interface AttachableAppointment {
  appointmentId: string;
  scheduledStart: string;
  patientFullName: string;
  familyMemberFullName: string | null;
}

export async function listAppointmentsForAttach(
  clinicId: string,
): Promise<AttachableAppointment[]> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/recent`);
  return parseJsonOrThrow(res, "List recent appointments");
}

export async function attachRecord(
  clinicId: string,
  formData: FormData,
): Promise<ClinicRecord> {
  const res = await authedFetch(`/clinics/${clinicId}/records`, {
    method: "POST",
    body: formData,
  });
  return parseJsonOrThrow(res, "Attach record");
}

/** One practitioner's working hours and booking settings at one clinic. */
export interface PractitionerConfig {
  clinicId: string;
  practitionerId: string;
  /** The lowest fee offered: the directory's "from" fee. */
  consultationFee: number;
  /** What can be booked, each at its own fee. */
  visitTypes: VisitTypeFee[];
  slotLengthMinutes: number;
  dailyPatientCap: number | null;
  timings: WeeklyTimings;
  breaks: ScheduleBreak[];
  isActive: boolean;
  cancellationWindowHours: number;
  /** Patients' own bookings wait for the front desk to accept them. */
  requiresApproval: boolean;
}

/** A one-off block in a doctor's diary, with any bookings already inside it. */
export interface ScheduleBlock {
  id: string;
  practitionerId: string;
  startsAt: string;
  endsAt: string;
  reason: string;
  clashes: Array<{ appointmentId: string; scheduledStart: string; patientName: string }>;
}

/** A doctor's upcoming blocks at this clinic (default: the caller's own). */
export async function listScheduleBlocks(
  clinicId: string,
  practitionerId?: string,
): Promise<ScheduleBlock[]> {
  const query = practitionerId ? `?practitionerId=${encodeURIComponent(practitionerId)}` : "";
  const res = await authedFetch(`/clinics/${clinicId}/schedule-blocks${query}`);
  return parseJsonOrThrow(res, "List schedule blocks");
}

export async function createScheduleBlock(
  clinicId: string,
  input: CreateScheduleBlockInput,
): Promise<ScheduleBlock> {
  const res = await authedFetch(`/clinics/${clinicId}/schedule-blocks`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Block time");
}

export async function deleteScheduleBlock(clinicId: string, blockId: string): Promise<void> {
  const res = await authedFetch(
    `/clinics/${clinicId}/schedule-blocks/${encodeURIComponent(blockId)}`,
    { method: "DELETE" },
  );
  if (!res.ok) await parseJsonOrThrow(res, "Remove block");
}

/** The signed-in owner's own config at this clinic, or null if never set. */
export async function getPractitionerConfig(clinicId: string): Promise<PractitionerConfig | null> {
  const res = await authedFetch(`/clinics/${clinicId}/practitioner-config`);
  return parseJsonOrThrow(res, "Get working hours");
}

export async function upsertPractitionerConfig(
  clinicId: string,
  input: UpsertPractitionerClinicInput,
): Promise<PractitionerConfig> {
  const res = await authedFetch(`/clinics/${clinicId}/practitioner-config`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save working hours");
}

export type SecuritySettings = UpdateSecuritySettingsInput;

/** The organisation's Security switches; owner only. */
export async function getSecuritySettings(clinicId: string): Promise<SecuritySettings> {
  const res = await authedFetch(`/clinics/${clinicId}/security-settings`);
  return parseJsonOrThrow(res, "Get security settings");
}

export async function updateSecuritySettings(
  clinicId: string,
  input: UpdateSecuritySettingsInput,
): Promise<SecuritySettings> {
  const res = await authedFetch(`/clinics/${clinicId}/security-settings`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save security settings");
}

/** Possible duplicates at this practice: the same CNIC / B-Form, or the same mobile and date of birth. */
export async function listDuplicates(
  clinicId: string,
): Promise<Array<{ a: PracticePerson; b: PracticePerson; reasons: DuplicateReason[] }>> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/duplicates`);
  return parseJsonOrThrow(res, "List possible duplicates");
}

type SubjectRef = { patientId: string; familyMemberId: string | null };

/** Links `merged` into `kept` inside the clinic (nothing moves between the patients' accounts). */
export async function mergePatients(clinicId: string, kept: SubjectRef, merged: SubjectRef): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-merges`, {
    method: "POST",
    body: JSON.stringify({ kept, merged }),
  });
  await parseJsonOrThrow(res, "Merge patients");
}

export async function undoPatientMerge(clinicId: string, mergeId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-merges/${mergeId}`, { method: "DELETE" });
  await parseJsonOrThrow(res, "Undo merge");
}

/** "These are different people." */
export async function dismissDuplicate(clinicId: string, a: SubjectRef, b: SubjectRef): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-duplicates/dismissals`, {
    method: "POST",
    body: JSON.stringify({ a, b }),
  });
  await parseJsonOrThrow(res, "Dismiss possible duplicate");
}

export async function getQuietHours(clinicId: string): Promise<UpdateQuietHoursInput> {
  const res = await authedFetch(`/clinics/${clinicId}/quiet-hours`);
  return parseJsonOrThrow(res, "Get Quiet Hours");
}

export async function updateQuietHours(
  clinicId: string,
  input: UpdateQuietHoursInput,
): Promise<UpdateQuietHoursInput> {
  const res = await authedFetch(`/clinics/${clinicId}/quiet-hours`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save Quiet Hours");
}

/** A doctor's column on the Schedule's day view. */
export interface ScheduleDoctor {
  practitionerId: string;
  fullName: string;
  practitionerType: PractitionerType;
  /** The signed-in staff member. */
  isYou: boolean;
  /** Working hours that weekday, "HH:mm" in PKT. */
  hours: Array<{ start: string; end: string }>;
  onLeave: boolean;
  slotLengthMinutes: number;
  /** Patients' own bookings wait for the front desk to accept them. */
  requiresApproval: boolean;
  /** Still bookable (not past, not taken, under the daily cap). */
  openSlots: Array<{ start: string; end: string }>;
  visitTypes: VisitType[];
  breaks: Array<{ label: string; start: string; end: string }>;
  blocks: Array<{ startsAt: string; endsAt: string; reason: string }>;
}

export interface ScheduleAppointment {
  id: string;
  practitionerId: string;
  /** Null when hidden. */
  patientId: string | null;
  familyMemberId: string | null;
  patientFullName: string | null;
  mrn: string | null;
  dob: string | null;
  gender: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  status: AppointmentStatus;
  reason: string | null;
  /** A junior doctor's view of a patient not assigned to them: busy time, no details. */
  hidden: boolean;
}

export interface ScheduleDay {
  date: string;
  doctors: ScheduleDoctor[];
  appointments: ScheduleAppointment[];
}

/** One day (YYYY-MM-DD, PKT) at the branch, a column per doctor. */
export async function getScheduleDay(clinicId: string, date: string): Promise<ScheduleDay> {
  const res = await authedFetch(`/clinics/${clinicId}/schedule?date=${encodeURIComponent(date)}`);
  return parseJsonOrThrow(res, "Get schedule");
}

/** Staff booking a patient the branch knows; confirmed straight away. */
export async function staffCreateAppointment(
  clinicId: string,
  input: StaffCreateAppointmentInput,
): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Book appointment");
}

/** The front desk's list for a day (YYYY-MM-DD, PKT): every status but unanswered requests. */
export async function listDeskAppointments(clinicId: string, date: string): Promise<TodayAppointment[]> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments?date=${encodeURIComponent(date)}`);
  return parseJsonOrThrow(res, "List desk appointments");
}

/** `message`: how "book again" went (out, held for quiet hours, in the app only, or no account to send to). */
export async function markNoShow(
  clinicId: string,
  appointmentId: string,
): Promise<{ message: "sent" | "held" | "app_only" | "none" }> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${encodeURIComponent(appointmentId)}/no-show`, {
    method: "POST",
  });
  return parseJsonOrThrow(res, "Mark no-show");
}

export interface AppointmentRequest {
  id: string;
  practitionerId: string;
  practitionerFullName: string;
  patientId: string;
  familyMemberId: string | null;
  patientFullName: string;
  mrn: string;
  scheduledStart: string;
  scheduledEnd: string;
  reason: string | null;
  createdAt: string;
}

/** Patients' booking requests waiting to be accepted, soonest first. */
export async function listAppointmentRequests(clinicId: string): Promise<AppointmentRequest[]> {
  const res = await authedFetch(`/clinics/${clinicId}/appointment-requests`);
  return parseJsonOrThrow(res, "List appointment requests");
}

export async function acceptAppointmentRequest(clinicId: string, appointmentId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/appointment-requests/${appointmentId}/accept`, {
    method: "POST",
  });
  await parseJsonOrThrow(res, "Accept appointment request");
}

export async function declineAppointmentRequest(
  clinicId: string,
  appointmentId: string,
  input: DeclineAppointmentRequestInput,
): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/appointment-requests/${appointmentId}/decline`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  await parseJsonOrThrow(res, "Decline appointment request");
}

/** Emails a checked-in patient their token slip; resolves with the masked address. */
export async function emailVisitToken(clinicId: string, appointmentId: string): Promise<{ sentTo: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${appointmentId}/token-email`, {
    method: "POST",
  });
  return parseJsonOrThrow(res, "Email token slip");
}

/** Why a medicine has, or hasn't, an adherence number (apps/api medications/adherence.ts). */
export type Adherence =
  | { status: "as_needed" }
  | { status: "no_check_ins" }
  | { status: "too_soon" }
  | { status: "measured"; percent: number; taken: number; due: number };

/** A medicine on the practice's list for a patient: the record's Medications tab. */
export interface Medication {
  id: string;
  drugName: string;
  dose: string | null;
  frequency: MedicationFrequency;
  timesPerDay: number | null;
  /** Weekdays, 0 = Sunday, for specific_days. */
  days: number[] | null;
  timing: MedicationTiming | null;
  startDate: string;
  endDate: string | null;
  createdAt: string;
  addedByName: string | null;
  stoppedAt: string | null;
  stoppedByName: string | null;
  stopReason: string | null;
  /** Added by a nurse or junior doctor: the patient doesn't see it until a doctor confirms it. */
  awaitingConfirmation: boolean;
  confirmedByName: string | null;
  confirmedAt: string | null;
  lastTakenAt: string | null;
  adherence: Adherence;
}

/** viewRecords; audited as a view. Newest first. */
export async function listMedications(
  clinicId: string,
  patientId: string,
  familyMemberId?: string,
): Promise<Medication[]> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/medications`);
  return parseJsonOrThrow(res, "List medications");
}

/** editRecords; audited. */
export async function addMedication(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  input: AddMedicationInput,
): Promise<{ id: string }> {
  const res = await authedFetch(`${subjectPath(clinicId, patientId, familyMemberId)}/medications`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Add medication");
}

/** signWithoutCosign; audited. 404 if it isn't waiting any more. */
export async function confirmMedication(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  medicationId: string,
): Promise<{ id: string }> {
  const res = await authedFetch(
    `${subjectPath(clinicId, patientId, familyMemberId)}/medications/${medicationId}/confirm`,
    { method: "POST" },
  );
  return parseJsonOrThrow(res, "Confirm medication");
}

export interface MedicationToConfirm {
  id: string;
  patientId: string;
  familyMemberId: string | null;
  patientFullName: string;
  addedByName: string | null;
  createdAt: string;
}

/** signWithoutCosign. Whose medicines wait for a doctor at this branch, oldest first. */
export async function listMedicationsToConfirm(clinicId: string): Promise<MedicationToConfirm[]> {
  const res = await authedFetch(`/clinics/${clinicId}/medications/awaiting-confirmation`);
  return parseJsonOrThrow(res, "List medications to confirm");
}

/** editRecords; audited. */
export async function stopMedication(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  medicationId: string,
  reason: string | undefined,
): Promise<{ id: string }> {
  const res = await authedFetch(
    `${subjectPath(clinicId, patientId, familyMemberId)}/medications/${medicationId}/stop`,
    { method: "POST", body: JSON.stringify({ reason }) },
  );
  return parseJsonOrThrow(res, "Stop medication");
}

/** The caller's own widgets, and the dashboard's counts (null: not shown to them). */
export interface Dashboard {
  widgets: DashboardWidgetSetting[];
  patients: {
    active: number;
    newThisMonth: number;
    risk: Record<PatientAcuity | "none", number>;
  } | null;
  collected: { today: number; month: number | null } | null;
}

export async function getDashboard(clinicId: string): Promise<Dashboard> {
  const res = await authedFetch(`/clinics/${clinicId}/dashboard`);
  return parseJsonOrThrow(res, "Get dashboard");
}

export async function saveDashboardWidgets(clinicId: string, input: SaveDashboardInput): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/dashboard/widgets`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  await parseJsonOrThrow(res, "Save dashboard");
}
