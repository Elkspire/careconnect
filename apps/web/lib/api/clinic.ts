import type {
  CreateClinicInput,
  InviteStaffInput,
  RecordVitalsInput,
  UpsertMedicalSummaryInput,
  UpdateSecuritySettingsInput,
  UpsertPractitionerClinicInput,
  WeeklyTimings,
} from "@careconnect/validation";
import type { ClinicStaffRole } from "@careconnect/shared-types";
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
  status: string;
  patientId: string;
  patientFullName: string;
  patientPhone: string | null;
}

export interface ClinicPatient {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  guardianFullName: string | null;
  phone: string | null;
  lastVisit: string;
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
}

export interface ClinicFamilyMemberSummary {
  familyMemberId: string;
  fullName: string;
  lastVisit: string;
}

export interface ClinicPatientDetail {
  patient: {
    patientId: string;
    fullName: string;
    phone: string | null;
    email: string | null;
    gender: string | null;
    dob: string | null;
  };
  appointments: ClinicAppointmentSummary[];
  familyMembers: ClinicFamilyMemberSummary[];
}

export interface ClinicFamilyMemberDetail {
  familyMember: {
    familyMemberId: string;
    fullName: string;
    relationship: string;
    gender: string | null;
    dob: string | null;
    guardianPatientId: string;
    guardianFullName: string;
    guardianPhone: string | null;
  };
  appointments: ClinicAppointmentSummary[];
}

export interface ClinicRecord {
  id: string;
  fileName: string;
  recordType: string;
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
  recordedBy: string;
  recordedByName: string | null;
  recordedByPhone: string | null;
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

export async function checkIn(clinicId: string, appointmentId: string): Promise<void> {
  const res = await authedFetch(`/clinics/${clinicId}/check-in`, {
    method: "POST",
    body: JSON.stringify({ appointmentId }),
  });
  await parseJsonOrThrow(res, "Check in patient");
}

export async function listClinicPatients(clinicId: string): Promise<ClinicPatient[]> {
  const res = await authedFetch(`/clinics/${clinicId}/patients`);
  return parseJsonOrThrow(res, "List clinic patients");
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

export async function listPatientRecords(
  clinicId: string,
  patientId: string,
): Promise<ClinicRecord[]> {
  const res = await authedFetch(`/clinics/${clinicId}/patients/${patientId}/records`);
  return parseJsonOrThrow(res, "List patient records");
}

export async function listFamilyMemberRecords(
  clinicId: string,
  patientId: string,
  familyMemberId: string,
): Promise<ClinicRecord[]> {
  const res = await authedFetch(
    `/clinics/${clinicId}/patients/${patientId}/family/${familyMemberId}/records`,
  );
  return parseJsonOrThrow(res, "List family member records");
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
  consultationFee: number;
  slotLengthMinutes: number;
  dailyPatientCap: number | null;
  timings: WeeklyTimings;
  isActive: boolean;
  cancellationWindowHours: number;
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
