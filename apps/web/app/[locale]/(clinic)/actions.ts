"use server";

import { revalidatePath, updateTag } from "next/cache";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  acknowledgeAlertSchema,
  returnPrescriptionSchema,
  saveAlertRuleSchema,
  saveDashboardSchema,
  sendVisitSummarySchema,
  VITAL_BOUNDS,
  checkInAppointmentSchema,
  MAX_SCHEDULE_BREAKS,
  nationalIdSchema,
  noteTemplateSchema,
  addMedicationSchema,
  saveLabReportSchema,
  normalizePhone,
  recordVitalsSchema,
  VITAL_MEASURES,
  vitalTargetsSchema,
  WEEKDAY_KEYS,
  type DiagnosisCode,
  type SaveAlertRuleInput,
  type SendVisitSummaryInput,
  type PrescriptionItemInput,
  type SavePrescriptionInput,
  type ScheduleBreak,
  type VisitTypeFee,
  type WeekdayKey,
  type WeeklyTimings,
} from "@careconnect/validation";
import {
  BLOOD_GROUP,
  ASSIGNABLE_STAFF_ROLES,
  DOCTOR_STATUS,
  FAMILY_RELATIONSHIP,
  GENDER,
  PATIENT_ACUITY,
  PATIENT_PAYER,
  STAFF_PERMISSION_KEY,
  VISIT_STAGE,
  VISIT_TYPE,
  type AssignableStaffRole,
  type BloodGroup,
  type StaffPermissionKey,
} from "@careconnect/shared-types";
import { type AuditNoticeKind, changeResult, orSavedUnrecorded, savedEitherWay, unlessRefused } from "@/lib/api/audit";
import type { FormResult } from "@/lib/form-result";
import { getAdvancesDue } from "@/lib/api/billing";
import { ApiError } from "@/lib/api/authedFetch";
import { deleteLabReport, saveLabReport } from "@/lib/api/labs";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";
import {
  acknowledgeVitalAlert,
  deleteAlertRule,
  saveAlertDefaults,
  saveAlertRule,
  saveDashboardWidgets,
  assignPatient,
  attachRecord,
  checkIn,
  emailVisitToken,
  moveVisitStage,
  getTvLink,
  notifyDelay,
  replaceTvLink,
  setDoctorStatus,
  getClinicRecordSignedUrl,
  inviteStaff,
  recordVitals,
  saveVitalTargets,
  addMedication,
  confirmMedication,
  stopMedication,
  resetSecondStep,
  revokeStaff,
  unassignPatient,
  addClinicPatient,
  dismissDuplicate,
  mergePatients,
  setPatientFavorite,
  undoPatientMerge,
  updatePatientCare,
  updatePatientIdentity,
  updateSecuritySettings,
  upsertFamilyMemberMedicalSummary,
  upsertPatientMedicalSummary,
  upsertPractitionerConfig,
  createScheduleBlock,
  deleteScheduleBlock,
  updateQuietHours,
} from "@/lib/api/clinic";
import {
  cosignPrescription,
  returnPrescription,
  sendVisitSummary,
  createClinicalNote,
  deleteNoteTemplate,
  saveNoteTemplate,
  savePrescription,
  searchIcd10,
  signClinicalNote,
  updateClinicalNote,
} from "@/lib/api/clinical";
import { reportReview } from "@/lib/api/reviews";
import { deleteVerificationDocument, uploadVerificationDocument } from "@/lib/api/verification";
import { sittingVisitTypes } from "@/lib/schedule-sittings";
import { PRACTITIONER_PROFILE_TAG } from "@/lib/api/directory";
import { recordPath } from "@/lib/record-path";
import { formatClinicTime } from "@/lib/format-time";
import type { DraftResult } from "@/components/notes/note-editor";
import type { NoteContent, TemplateContent } from "@/components/notes/note-templates";
import type { PrescriptionResult } from "@/components/notes/prescription-editor";

/** One item per non-empty line — how the medical summary form's textareas encode a string list. */
function linesToList(raw: FormDataEntryValue | null): string[] {
  return String(raw ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Reloads `path` and, if there is something to say about the audit log, says
 * it there. Otherwise leaves the page where it is — unless it is still
 * showing the notice from an earlier attempt, which this clears.
 */
async function finish(locale: string, path: string, notice?: AuditNoticeKind): Promise<void> {
  revalidatePath(`/${locale}${path}`);
  if (notice) {
    redirect(`${path}?audit=${notice}`);
  }
  if ((await headers()).get("referer")?.includes("audit=")) {
    redirect(path);
  }
}

/** The day's appointments appear on the clinic's Today and Schedule pages and the front desk. */
function revalidateQueue(locale: string, clinicSlug: string): void {
  revalidatePath(`/${locale}/clinic/${clinicSlug}/dashboard`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/today`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/appointments`);
  revalidatePath(`/${locale}/desk/${clinicSlug}`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/appointments`);
}

export async function checkInAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  await checkIn(clinicId, { appointmentId: String(formData.get("appointmentId")) });
  revalidateQueue(locale, clinicSlug);
}

/** The check-in wizard's outcome: the token slip, or why it didn't happen. */
export type CheckInWizardResult =
  | {
      status: "success";
      token: string | null;
      patientsAhead: number;
      estimatedWaitMinutes: number;
      checkedInAt: string;
      /** null: none entered. false: the check-in worked but the vitals weren't saved. */
      vitalsSaved: boolean | null;
      /** Paying in advance: how much, and the Billing screen open on them. */
      advance: { due: number; href: string } | null;
    }
  | { status: "error"; message: string };

/**
 * The front desk's four-step check-in: the booking, then what was confirmed
 * (reason, triage flags, consent), who pays and when, and any vitals taken
 * there and then. The vitals go through the same save as Record vitals,
 * after the check-in, which they never undo.
 */
export async function checkInWizardAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<CheckInWizardResult> {
  const t = await getTranslations("clinic.checkInWizard");
  const parsed = checkInAppointmentSchema.safeParse({
    appointmentId: String(formData.get("appointmentId") ?? ""),
    reason: String(formData.get("reason") ?? ""),
    triageFlags: formData.getAll("triageFlags").map(String),
    consent: formData.get("consent") === "on",
    payer: String(formData.get("payer") ?? "") || undefined,
    collectPayment: String(formData.get("collectPayment") ?? "") || undefined,
  });
  if (!parsed.success) return { status: "error", message: t("errors.invalid") };
  if (!parsed.data.consent) return { status: "error", message: t("errors.consent") };

  let checkedIn;
  try {
    checkedIn = await checkIn(clinicId, parsed.data);
  } catch (err) {
    // Before the 400 below: this one isn't "already checked in".
    if (err instanceof ApiError && err.code === "not_today") {
      return { status: "error", message: t("errors.notToday") };
    }
    if (err instanceof ApiError && (err.status === 400 || err.status === 409)) {
      revalidateQueue(locale, clinicSlug);
      return { status: "error", message: t("errors.alreadyCheckedIn") };
    }
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return { status: "error", message: t("errors.notFound") };
    }
    throw err;
  }

  const vitals = vitalsFrom(formData);
  let vitalsSaved: boolean | null = null;
  if (Object.values(vitals).some((v) => v !== undefined)) {
    try {
      await recordVitals(clinicId, parsed.data.appointmentId, vitals);
      vitalsSaved = true;
    } catch {
      vitalsSaved = false;
    }
  }
  const { appointmentId, collectPayment } = parsed.data;
  // Nothing due if the payer covers it all, or for staff who don't take payments.
  const due = collectPayment === "advance" ? (await getAdvancesDue(clinicId))[appointmentId] : undefined;
  revalidateQueue(locale, clinicSlug);
  return {
    status: "success",
    token: checkedIn.token,
    patientsAhead: checkedIn.patientsAhead,
    estimatedWaitMinutes: checkedIn.estimatedWaitMinutes,
    checkedInAt: checkedIn.updatedAt,
    vitalsSaved,
    advance: due ? { due, href: `/desk/${clinicSlug}/billing?visit=${appointmentId}` } : null,
  };
}

/** The token slip's "Send by email". */
export type EmailTokenResult = { status: "success"; sentTo: string } | { status: "error"; message: string };

export async function emailTokenAction(clinicId: string, appointmentId: string): Promise<EmailTokenResult> {
  const t = await getTranslations("clinic.checkInWizard");
  try {
    const { sentTo } = await emailVisitToken(clinicId, appointmentId);
    return { status: "success", sentTo };
  } catch (err) {
    if (err instanceof ApiError && err.code === "no_email") {
      return { status: "error", message: t("email.noEmail") };
    }
    // 409: not checked in (any more); 404: not at this clinic; 503: the send failed.
    if (err instanceof ApiError && [404, 409, 503].includes(err.status)) {
      return { status: "error", message: t("email.failed") };
    }
    throw err;
  }
}

/**
 * The queue board's buttons. A 409 means someone else moved the patient
 * first (or the visit is over): the refreshed board shows where they are.
 */
export async function moveVisitStageAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  const stage = [...VISIT_STAGE, "done" as const].find((s) => s === formData.get("stage"));
  const from = VISIT_STAGE.find((s) => s === formData.get("from"));
  const appointmentId = String(formData.get("appointmentId") ?? "");
  if (stage && appointmentId) {
    try {
      await moveVisitStage(clinicId, appointmentId, stage, from);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 409 || err.status === 404))) throw err;
    }
  }
  revalidateQueue(locale, clinicSlug);
}

/** A doctor's status on the Today strip; with "notify", also texts their patients about the delay. */
export async function setDoctorStatusAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.doctorStatus");
  const practitionerId = String(formData.get("practitionerId") ?? "");
  const status = DOCTOR_STATUS.find((s) => s === formData.get("status"));
  const minutes = optionalNumber(formData.get("minutes"));
  if (!practitionerId || !status) return { status: "error", message: t("failed") };
  if (status === "running_late" && !minutes) return { status: "error", message: t("minutesNeeded") };
  try {
    await setDoctorStatus(clinicId, practitionerId, status, minutes);
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return { status: "error", message: t("failed") };
    throw err;
  }
  let result: FormResult = { status: "success", message: t("saved") };
  if (status === "running_late" && minutes && formData.get("notify") === "on") {
    result = await delayTexts(clinicId, practitionerId, minutes);
  }
  revalidateQueue(locale, clinicSlug);
  return result;
}

/** The waiting-room TV link's key, or null if it can't be had. */
export async function getTvKeyAction(clinicId: string): Promise<string | null> {
  return tvKeyOrNull(getTvLink(clinicId));
}

export async function replaceTvKeyAction(clinicId: string): Promise<string | null> {
  return tvKeyOrNull(replaceTvLink(clinicId));
}

async function tvKeyOrNull(link: Promise<{ key: string }>): Promise<string | null> {
  try {
    return (await link).key;
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

/** The strip's "Email patients" for a doctor already marked running late. */
export async function notifyDelayAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const practitionerId = String(formData.get("practitionerId") ?? "");
  const minutes = optionalNumber(formData.get("minutes"));
  if (!practitionerId || !minutes) {
    return { status: "error", message: (await getTranslations("clinic.doctorStatus"))("failed") };
  }
  const result = await delayTexts(clinicId, practitionerId, minutes);
  revalidateQueue(locale, clinicSlug);
  return result;
}

/** Sends the delay emails; one already sent for this delay is a warning, not an error. */
async function delayTexts(clinicId: string, practitionerId: string, minutes: number): Promise<FormResult> {
  const t = await getTranslations("clinic.doctorStatus");
  try {
    const { notified, emailed, unreachable } = await notifyDelay(clinicId, practitionerId, minutes);
    const parts = [t("notified", { count: emailed })];
    if (notified > emailed) parts.push(t("notEmailed", { count: notified - emailed }));
    if (unreachable > 0) parts.push(t("unreachable", { count: unreachable }));
    return { status: parts.length > 1 ? "warning" : "success", message: parts.join(". ") };
  } catch (err) {
    if (err instanceof ApiError && err.code === "already_notified") {
      return { status: "warning", message: t("alreadyNotified") };
    }
    if (err instanceof ApiError && err.status === 403) {
      return { status: "warning", message: t("cannotText") };
    }
    throw err;
  }
}

/** Empty string -> field omitted, not sent as 0 — recordVitalsSchema treats each measurement as optional. */
function optionalNumber(raw: FormDataEntryValue | null): number | undefined {
  const str = String(raw ?? "").trim();
  if (!str) return undefined;
  const n = Number(str);
  return Number.isFinite(n) ? n : undefined;
}

/** The vitals fields (VitalsFields), wherever they were filled in. */
function vitalsFrom(formData: FormData) {
  return {
    systolicMmhg: optionalNumber(formData.get("systolicMmhg")),
    diastolicMmhg: optionalNumber(formData.get("diastolicMmhg")),
    pulseBpm: optionalNumber(formData.get("pulseBpm")),
    weightKg: optionalNumber(formData.get("weightKg")),
    temperatureF: optionalNumber(formData.get("temperatureF")),
    glucoseMgDl: optionalNumber(formData.get("glucoseMgDl")),
    spo2Percent: optionalNumber(formData.get("spo2Percent")),
  };
}

export async function recordVitalsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic");
  const appointmentId = String(formData.get("appointmentId"));
  // Checked here too, so a value the API would refuse comes back as a message, not an error page.
  const vitals = recordVitalsSchema.safeParse(vitalsFrom(formData));
  if (!vitals.success) return { status: "error", message: t("vitalsInvalid") };
  const result = await changeResult(recordVitals(clinicId, appointmentId, vitals.data), t("vitalsSaved"));
  revalidateQueue(locale, clinicSlug);
  return result;
}

export async function attachRecordAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const result = await changeResult(
    attachRecord(clinicId, formData),
    (await getTranslations("clinic"))("recordAttached"),
  );
  revalidateQueue(locale, clinicSlug);
  return result;
}

export async function reportReviewAction(
  locale: string,
  clinicSlug: string,
  practitionerId: string,
  formData: FormData,
): Promise<FormResult> {
  await reportReview(practitionerId, String(formData.get("reviewId")), {
    reason: String(formData.get("reason") ?? ""),
  });
  revalidatePath(`/${locale}/clinic/${clinicSlug}/reviews`);
  return { status: "success", message: (await getTranslations("clinic"))("reportSent") };
}

export async function inviteStaffAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const roleRaw = formData.get("role");
  const role: AssignableStaffRole = (ASSIGNABLE_STAFF_ROLES as readonly unknown[]).includes(roleRaw)
    ? (roleRaw as AssignableStaffRole)
    : "receptionist";
  // Lower-cased like the sign-in, so it finds an account however it's typed.
  const email = String(formData.get("email") ?? "").trim().toLowerCase();

  try {
    await inviteStaff(clinicId, {
      clinicId,
      email,
      fullName: String(formData.get("fullName") ?? ""),
      role,
      deniedPermissions: formData
        .getAll("deniedPermissions")
        .map(String)
        .filter((v): v is StaffPermissionKey => (STAFF_PERMISSION_KEY as readonly string[]).includes(v)),
    });
  } catch (err) {
    // inviteStaff throws a plain Error whose message embeds the API's raw
    // JSON body (see parseJsonOrThrow) — e.g. "Invite staff failed: 404
    // {"message":"No CareConnect account found...",...}". Shown in the
    // invite dialog, which stays open: the invitee-facing reason (wrong
    // email, no practitioner profile for a doctor) next to the form.
    return { status: "error", message: extractApiErrorMessage(err) };
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/staff`);
  return { status: "success", message: (await getTranslations("clinic"))("inviteSuccess") };
}

function extractApiErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) {
    return "Something went wrong. Please try again.";
  }
  const jsonStart = err.message.indexOf("{");
  if (jsonStart === -1) {
    return err.message;
  }
  try {
    const parsed: unknown = JSON.parse(err.message.slice(jsonStart));
    if (parsed && typeof parsed === "object") {
      // nestjs-zod's validation exception puts the actual per-field reason
      // in `errors` (a zod issue list) and leaves the top-level `message`
      // as a generic "Validation failed" — that generic string is useless
      // shown on its own, so prefer the real issue text when present.
      if ("errors" in parsed && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        const issues = parsed.errors
          .map((issue: unknown) =>
            issue && typeof issue === "object" && "message" in issue
              ? String((issue as { message: unknown }).message)
              : null,
          )
          .filter((m: string | null): m is string => !!m);
        if (issues.length > 0) return issues.join(" ");
      }
      if ("message" in parsed) {
        const { message } = parsed as { message: unknown };
        if (typeof message === "string") return message;
        if (Array.isArray(message)) return message.join(", ");
      }
    }
  } catch {
    // Not JSON — fall through to the raw message below.
  }
  return err.message;
}

export async function revokeStaffAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  await revokeStaff(clinicId, String(formData.get("staffId")));
  revalidatePath(`/${locale}/clinic/${clinicSlug}/staff`);
  return { status: "success", message: (await getTranslations("clinic"))("staffRevoked") };
}

export async function resetSecondStepAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  await resetSecondStep(clinicId, String(formData.get("staffId")));
  revalidatePath(`/${locale}/clinic/${clinicSlug}/staff`);
  return { status: "success", message: (await getTranslations("clinic"))("secondStepReset") };
}

export async function assignPatientAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  // The subject select encodes "patientId:familyMemberId" (family half
  // empty for the patient themself) — one <select> can only post one
  // value, and this form has no client JS to pair a second field to it.
  const [patientId, familyMemberId] = String(formData.get("subject") ?? "").split(":");
  await assignPatient(clinicId, {
    juniorDoctorUserId: String(formData.get("juniorDoctorUserId")),
    patientId: String(patientId),
    familyMemberId: familyMemberId || undefined,
  });
  revalidatePath(`/${locale}/clinic/${clinicSlug}/staff`);
}

export async function unassignPatientAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  await unassignPatient(clinicId, String(formData.get("assignmentId")));
  revalidatePath(`/${locale}/clinic/${clinicSlug}/staff`);
}

function patientPath(clinicSlug: string, patientId: string, familyMemberId?: string): string {
  const path = `/clinic/${clinicSlug}/patients/${patientId}`;
  return familyMemberId ? `${path}/family/${familyMemberId}` : path;
}

export async function viewClinicRecordAction(
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  formData: FormData,
): Promise<void> {
  const link = await unlessRefused(
    getClinicRecordSignedUrl(clinicId, String(formData.get("recordId"))),
  );
  redirect(link?.url ?? `${patientPath(clinicSlug, patientId, familyMemberId)}?audit=refused`);
}

export async function upsertClinicMedicalSummaryAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  formData: FormData,
): Promise<FormResult> {
  const bloodGroupRaw = String(formData.get("bloodGroup") ?? "");
  const bloodGroup = BLOOD_GROUP.includes(bloodGroupRaw as BloodGroup)
    ? (bloodGroupRaw as BloodGroup)
    : undefined;
  const input = {
    bloodGroup,
    allergies: linesToList(formData.get("allergies")),
    chronicConditions: linesToList(formData.get("chronicConditions")),
    activeMedications: linesToList(formData.get("activeMedications")),
  };

  const familyMemberId = String(formData.get("familyMemberId") ?? "") || undefined;
  const result = await changeResult(
    familyMemberId
      ? upsertFamilyMemberMedicalSummary(clinicId, patientId, familyMemberId, input)
      : upsertPatientMedicalSummary(clinicId, patientId, input),
    (await getTranslations("vault"))("summarySaved"),
  );
  revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  return result;
}

/**
 * A clinician has seen a high-acuity alert (the Today page) and acted on
 * it. Already acknowledged by someone else is fine: the page just reloads.
 */
export async function acknowledgeVitalAlertAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  alertId: string,
  formData: FormData,
): Promise<void> {
  const { note } = acknowledgeAlertSchema.parse({ note: String(formData.get("note") ?? "") });
  try {
    // Saved but not recorded in the audit log: acknowledged all the same.
    await orSavedUnrecorded(acknowledgeVitalAlert(clinicId, alertId, note));
  } catch (err) {
    // Someone else got to it first.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidateQueue(locale, clinicSlug);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/alerts`);
}

/** Saves the caller's own dashboard: which widgets, in what order. */
export async function saveDashboardAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.dashboard");
  try {
    const widgets: unknown = JSON.parse(String(formData.get("widgets")));
    await saveDashboardWidgets(clinicId, saveDashboardSchema.parse({ widgets }));
  } catch (err) {
    // The screen lock and the device check are redirects: let them through.
    unstable_rethrow(err);
    return { status: "error", message: t("saveFailed") };
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/dashboard`);
  return { status: "success", message: t("saved") };
}

/** Adds one of the practice's alert rules, or changes the one with this id. */
export async function saveAlertRuleAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  ruleId: string | undefined,
  input: SaveAlertRuleInput,
): Promise<FormResult> {
  const t = await getTranslations("clinic.alertRules");
  const parsed = saveAlertRuleSchema.safeParse(input);
  if (!parsed.success) {
    const { rule } = input;
    if (rule.kind !== "reading") return { status: "error", message: t("invalid") };
    const { min, max } = VITAL_BOUNDS[rule.measure];
    return { status: "error", message: t("invalidThreshold", { min, max }) };
  }
  try {
    return await changeResult(saveAlertRule(clinicId, ruleId, parsed.data), t("saved"));
  } catch (err) {
    if (err instanceof ApiError && err.code === "too_many_rules") return { status: "error", message: t("tooMany") };
    if (err instanceof ApiError && err.status === 404) return { status: "error", message: t("gone") };
    throw err;
  } finally {
    revalidatePath(`/${locale}/clinic/${clinicSlug}/alerts`, "layout");
  }
}

export async function deleteAlertRuleAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  ruleId: string,
): Promise<void> {
  try {
    await orSavedUnrecorded(deleteAlertRule(clinicId, ruleId));
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/alerts`, "layout");
}

export async function saveAlertDefaultsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  outsideRange: boolean,
): Promise<void> {
  await orSavedUnrecorded(saveAlertDefaults(clinicId, outsideRange));
  revalidatePath(`/${locale}/clinic/${clinicSlug}/alerts`, "layout");
}

/** Adds a medicine to the patient's list (the record's Medications tab). */
export async function addMedicationAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.medications");
  const text = (key: string) => String(formData.get(key) ?? "").trim() || undefined;
  const frequency = text("frequency");
  const parsed = addMedicationSchema.safeParse({
    drugName: text("drugName") ?? "",
    dose: text("dose"),
    frequency,
    timesPerDay: frequency === "as_needed" ? undefined : optionalNumber(formData.get("timesPerDay")),
    days:
      frequency === "specific_days"
        ? formData.getAll("days").map(Number).filter((d) => Number.isInteger(d))
        : undefined,
    timing: text("timing"),
    startDate: text("startDate") ?? "",
    endDate: text("endDate"),
  });
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    const problem =
      field === "drugName"
        ? "nameNeeded"
        : field === "days"
          ? "daysNeeded"
          : field === "endDate"
            ? "endBeforeStart"
            : field === "timesPerDay"
              ? "timesNeeded"
              : "invalid";
    return { status: "error", message: t(`errors.${problem}`) };
  }
  // Who added it decides: a nurse's or junior doctor's waits for a doctor.
  const staff = await resolveClinicStaffBySlug(clinicSlug);
  const result = await changeResult(
    addMedication(clinicId, patientId, familyMemberId, parsed.data),
    t(staff && can(staff, "signWithoutCosign") ? "added" : "addedWaiting"),
  );
  revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  return result;
}

/** A doctor confirms a medicine a nurse or junior doctor added; the patient sees it from now on. */
export async function confirmMedicationAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  medicationId: string,
): Promise<void> {
  try {
    await orSavedUnrecorded(confirmMedication(clinicId, patientId, familyMemberId, medicationId));
  } catch (err) {
    // Confirmed or removed by someone else meanwhile: the reload shows it.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/today`);
}

export async function stopMedicationAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  medicationId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.medications");
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200) || undefined;
  try {
    const result = await changeResult(
      stopMedication(clinicId, patientId, familyMemberId, medicationId, reason),
      t("stopped"),
    );
    revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
    return result;
  } catch (err) {
    // Stopped by someone else meanwhile.
    if (err instanceof ApiError && err.status === 404) {
      revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
      return { status: "error", message: t("errors.alreadyStopped") };
    }
    throw err;
  }
}

/** Adds a lab report typed in from its printout, or replaces `reportId`. The patient sees it at once. */
export async function saveLabReportAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  reportId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.labs");
  const text = (key: string) => String(formData.get(key) ?? "").trim() || undefined;
  let results: unknown;
  try {
    results = JSON.parse(String(formData.get("results") ?? "[]"));
  } catch {
    results = undefined;
  }
  const parsed = saveLabReportSchema.safeParse({
    testName: text("testName") ?? "",
    labName: text("labName"),
    reportedOn: text("reportedOn") ?? "",
    note: text("note"),
    results,
  });
  if (!parsed.success) {
    const [field, row] = parsed.error.issues[0]?.path ?? [];
    return {
      status: "error",
      message:
        field === "results"
          ? typeof row === "number"
            ? t("errors.row", { number: row + 1 })
            : t("errors.noResults")
          : field === "reportedOn"
            ? t("errors.date")
            : field === "testName"
              ? t("errors.testName")
              : t("errors.invalid"),
    };
  }
  try {
    return await changeResult(
      saveLabReport(clinicId, patientId, familyMemberId, reportId, parsed.data),
      t(reportId ? "updated" : "added"),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404 && reportId) return { status: "error", message: t("errors.gone") };
    throw err;
  } finally {
    revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  }
}

export async function deleteLabReportAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  reportId: string,
): Promise<FormResult> {
  const t = await getTranslations("clinic.labs");
  try {
    return await changeResult(deleteLabReport(clinicId, patientId, familyMemberId, reportId), t("deleted"));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { status: "error", message: t("errors.gone") };
    throw err;
  } finally {
    revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  }
}

/**
 * The patient's own target ranges (the Vitals tab). A measure with both
 * ends left empty goes back to the usual adult range.
 */
export async function saveVitalTargetsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.vitals");
  const input: Record<string, { low: number | null; high: number | null }> = {};
  for (const measure of VITAL_MEASURES) {
    const low = optionalNumber(formData.get(`${measure}.low`)) ?? null;
    const high = optionalNumber(formData.get(`${measure}.high`)) ?? null;
    if (low !== null || high !== null) input[measure] = { low, high };
  }
  const parsed = vitalTargetsSchema.safeParse(input);
  if (!parsed.success) {
    const measure = String(parsed.error.issues[0]?.path[0] ?? "");
    const name = (VITAL_MEASURES as readonly string[]).includes(measure)
      ? t(`measures.${measure as (typeof VITAL_MEASURES)[number]}`)
      : "";
    return { status: "error", message: t("targetInvalid", { measure: name }) };
  }
  const result = await changeResult(
    saveVitalTargets(clinicId, patientId, familyMemberId, parsed.data),
    t("targetsSaved"),
  );
  revalidatePath(`/${locale}${patientPath(clinicSlug, patientId, familyMemberId)}`);
  return result;
}

/**
 * A draft note saving itself (components/notes/note-editor). The page isn't
 * reloaded: the person is still typing on it.
 */
export async function saveNoteDraftAction(
  locale: string,
  clinicId: string,
  appointmentId: string,
  content: NoteContent,
  /** The revision this changes; null to start the note. */
  revision: number | null,
): Promise<DraftResult> {
  try {
    const { result, recorded } = await savedEitherWay<{ revision: number }>(
      revision === null
        ? createClinicalNote(clinicId, { appointmentId, ...content })
        : updateClinicalNote(clinicId, appointmentId, { ...content, revision }),
      (body) => ({ revision: Number(body.revision) }),
    );
    return {
      status: "saved",
      revision: result.revision,
      time: formatClinicTime(new Date().toISOString(), locale),
      recorded,
    };
  } catch (err) {
    if (err instanceof ApiError && err.code === "note_signed") return { status: "signed" };
    if (err instanceof ApiError && err.code === "note_changed") return { status: "changed" };
    // Anything else is tried again; being sent to sign in or unlock goes through.
    if (err instanceof ApiError) return { status: "failed" };
    throw err;
  }
}

/** The note can't be changed after this, and the patient can see it. */
/** A visit's note shows on its own page and beside the doctor's call: both need the change. */
function revalidateNote(locale: string, clinicSlug: string, appointmentId: string) {
  revalidatePath(`/${locale}/clinic/${clinicSlug}/clinical-notes/${appointmentId}`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/call/${appointmentId}`);
}

export async function signNoteAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  revision: number,
): Promise<FormResult> {
  const t = await getTranslations("visitNote");
  try {
    const result = await changeResult(signClinicalNote(clinicId, appointmentId, revision), t("sign.done"));
    revalidateNote(locale, clinicSlug, appointmentId);
    return result;
  } catch (err) {
    if (err instanceof ApiError && err.code === "note_signed") {
      return { status: "error", message: t("stopped.signed") };
    }
    if (err instanceof ApiError && err.code === "note_changed") {
      return { status: "error", message: t("errors.changed") };
    }
    throw err;
  }
}

/** Adds a note template for the whole practice, or changes one. */
export async function saveNoteTemplateAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  templateId: string | undefined,
  name: string,
  content: TemplateContent,
): Promise<FormResult> {
  const t = await getTranslations("visitNote.templates");
  const parsed = noteTemplateSchema.safeParse({ name, ...content });
  if (!parsed.success) {
    return { status: "error", message: t(parsed.error.issues[0]?.path[0] === "name" ? "nameNeeded" : "empty") };
  }
  try {
    await saveNoteTemplate(clinicId, templateId, parsed.data);
  } catch (err) {
    if (err instanceof ApiError && err.code === "duplicate_name") {
      return { status: "error", message: t("duplicate") };
    }
    if (err instanceof ApiError && err.status === 404) return { status: "error", message: t("gone") };
    throw err;
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/clinical-notes/${appointmentId}`);
  return { status: "success", message: t("saved") };
}

export async function deleteNoteTemplateAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  templateId: string,
): Promise<FormResult> {
  const t = await getTranslations("visitNote.templates");
  try {
    await deleteNoteTemplate(clinicId, templateId);
  } catch (err) {
    // Deleted by someone else meanwhile: gone is what was asked for.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/clinical-notes/${appointmentId}`);
  return { status: "success", message: t("deleted") };
}

/** Codes for the note's diagnosis picker; null if the search failed. */
export async function searchIcd10Action(clinicId: string, q: string): Promise<DiagnosisCode[] | null> {
  try {
    return await searchIcd10(clinicId, q);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

/** Replaces a visit's prescription (components/notes/prescription-editor). */
export async function saveClinicalPrescriptionAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  items: PrescriptionItemInput[],
  repeatsSeen: SavePrescriptionInput["repeatsSeen"],
): Promise<PrescriptionResult> {
  const t = await getTranslations("prescription");
  try {
    const { allergyWarnings, recorded } = await savePrescription(clinicId, appointmentId, items, repeatsSeen);
    revalidateNote(locale, clinicSlug, appointmentId);
    const query = new URLSearchParams();
    if (!recorded) query.set("audit", "saved");
    if (allergyWarnings.length > 0) query.set("warned", allergyWarnings.join(","));
    return { status: "saved", query: query.toString() };
  } catch (err) {
    // Something the form didn't know of, e.g. added to their list since: it comes with the reload.
    if (err instanceof ApiError && err.code === "repeated_medicine") {
      revalidateNote(locale, clinicSlug, appointmentId);
      return { status: "error", message: t("repeat.refused") };
    }
    if (err instanceof ApiError) return { status: "error", message: t("failed") };
    throw err;
  }
}

/**
 * The owner's decision on the lines they were shown: co-sign, and the
 * prescription goes out to the patient; or send it back with a reason.
 * Returns only if there's something to say; `page` is where they decided.
 */
export async function decidePrescriptionAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  itemIds: string[],
  page: string,
  decision: { cosign: true } | { returnReason: string },
): Promise<FormResult | void> {
  const t = await getTranslations("clinic.cosign");
  const paths = [
    `/clinic/${clinicSlug}/co-sign`,
    `/clinic/${clinicSlug}/today`,
    `/clinic/${clinicSlug}/clinical-notes/${appointmentId}`,
    `/clinic/${clinicSlug}/call/${appointmentId}`,
  ];
  const reload = () => paths.forEach((path) => revalidatePath(`/${locale}${path}`));
  let recorded: object | null;
  try {
    if ("cosign" in decision) {
      recorded = await orSavedUnrecorded(cosignPrescription(clinicId, appointmentId, itemIds));
    } else {
      const parsed = returnPrescriptionSchema.safeParse({ itemIds, reason: decision.returnReason });
      if (!parsed.success) return { status: "error", message: t("reasonRequired") };
      recorded = await orSavedUnrecorded(returnPrescription(clinicId, appointmentId, parsed.data));
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      reload();
      return {
        status: "error",
        message: t(err.code === "prescription_changed" ? "errors.changed" : "errors.notWaiting"),
      };
    }
    throw err;
  }
  reload();
  if (!recorded) await finish(locale, page, "saved");
}

/** Sends the visit's summary to the patient, and says how each channel went. */
export async function sendVisitSummaryAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  appointmentId: string,
  input: SendVisitSummaryInput,
): Promise<FormResult> {
  const t = await getTranslations("clinic.summary");
  const parsed = sendVisitSummarySchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: t(input.channels.length === 0 ? "errors.noChannel" : "errors.invalid") };
  }
  try {
    const result = await orSavedUnrecorded(sendVisitSummary(clinicId, appointmentId, parsed.data));
    revalidateNote(locale, clinicSlug, appointmentId);
    if (!result) {
      const tAudit = await getTranslations("audit");
      return { status: "warning", message: tAudit("saved.body") };
    }
    const statuses = Object.values(result.deliveries).map((d) => d.status);
    if (statuses.every((s) => s === "sent")) return { status: "success", message: t("sent") };
    return { status: statuses.includes("sent") ? "warning" : "error", message: t(statuses.includes("sent") ? "partlySent" : "notSent") };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 409 || err.status === 400)) {
      revalidateNote(locale, clinicSlug, appointmentId);
      const known = { note_not_signed: "errors.notSigned", awaiting_cosign: "errors.awaitingCosign", no_email: "errors.noEmail", no_phone: "errors.noPhone", no_account: "errors.noAccount" } as const;
      return { status: "error", message: t(known[err.code as keyof typeof known] ?? "errors.invalid") };
    }
    throw err;
  }
}

/** The Security page's switches, all saved together. */
export async function saveSecuritySettingsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  await updateSecuritySettings(clinicId, {
    maskPatientIdentifiers: formData.get("maskPatientIdentifiers") === "on",
    autoLockIdle: formData.get("autoLockIdle") === "on",
    recordingConsentPrompt: formData.get("recordingConsentPrompt") === "on",
    requireSecondStep: formData.get("requireSecondStep") === "on",
  });
  const path = `/clinic/${clinicSlug}/security`;
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
  redirect(`${path}?saved=1`);
}

export async function uploadVerificationDocumentAction(
  locale: string,
  clinicSlug: string,
  formData: FormData,
): Promise<void> {
  await uploadVerificationDocument(formData);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/verification`);
}

export async function deleteVerificationDocumentAction(
  locale: string,
  clinicSlug: string,
  formData: FormData,
): Promise<void> {
  await deleteVerificationDocument(String(formData.get("documentId")));
  revalidatePath(`/${locale}/clinic/${clinicSlug}/verification`);
}

/**
 * The Working hours form posts:
 * - per visit type, an "offer" checkbox and a fee;
 * - per weekday, an "open" checkbox plus up to two sittings (e.g. morning
 *   and evening), each with start/end and which visit types it takes;
 * - up to MAX_SCHEDULE_BREAKS weekly breaks: name, start/end and days.
 * Closed days and blank rows are dropped; anything half-filled is sent back
 * with a message rather than silently ignored, since either would quietly
 * change what patients can book.
 */
export async function saveWorkingHoursAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  const [t, tVisit] = await Promise.all([
    getTranslations({ locale, namespace: "clinic.workingHours" }),
    getTranslations({ locale, namespace: "visitTypes" }),
  ]);
  const schedulePage = `/clinic/${clinicSlug}/schedule`;
  const fail = (message: string) =>
    redirect(`${schedulePage}?error=${encodeURIComponent(message)}`);
  const text = (name: string) => String(formData.get(name) ?? "").trim();

  const visitTypes: VisitTypeFee[] = [];
  for (const visitType of VISIT_TYPE) {
    if (formData.get(`visit.${visitType}`) !== "on") continue;
    const fee = text(`visit.${visitType}.fee`);
    if (!fee || !Number.isFinite(Number(fee)) || Number(fee) < 0) {
      fail(t("errorFee", { type: tVisit(visitType) }));
    }
    visitTypes.push({
      visitType,
      fee: Number(fee),
      // Patients pay for it as they book it in the app.
      prepay: formData.get(`visit.${visitType}.prepay`) === "on",
    });
  }
  if (visitTypes.length === 0) {
    fail(t("errorNoVisitType"));
  }
  const offered = new Set(visitTypes.map((v) => v.visitType));

  const timings = {} as WeeklyTimings;
  for (const day of WEEKDAY_KEYS) {
    const dayName = t(`days.${day}`);
    timings[day] = [];
    if (formData.get(`${day}.open`) !== "on") {
      continue;
    }
    for (const n of [1, 2]) {
      const start = text(`${day}.start${n}`);
      const end = text(`${day}.end${n}`);
      if (!start && !end) continue;
      if (!start || !end) {
        fail(t("errorHalfRange", { day: dayName }));
      }
      const only = sittingVisitTypes(text(`${day}.types${n}`));
      if (only && !only.some((v) => offered.has(v))) {
        fail(t("errorSittingType", { day: dayName }));
      }
      timings[day].push(only ? { start, end, visitTypes: only } : { start, end });
    }
    if (timings[day].length === 0) {
      fail(t("errorNoTimes", { day: dayName }));
    }
  }

  const breaks: ScheduleBreak[] = [];
  for (let n = 1; n <= MAX_SCHEDULE_BREAKS; n++) {
    const label = text(`break${n}.label`);
    const start = text(`break${n}.start`);
    const end = text(`break${n}.end`);
    // Blank rows tick Mon-Sat to start with; no name or times means unused.
    if (!label && !start && !end) continue;
    const days = WEEKDAY_KEYS.filter((d: WeekdayKey) => formData.get(`break${n}.${d}`) === "on");
    if (!label || !start || !end || days.length === 0) {
      fail(t("errorBreak", { n }));
    }
    if (end <= start) {
      fail(t("errorBreakOrder", { n }));
    }
    breaks.push({ label, start, end, days });
  }

  const dailyCapRaw = text("dailyPatientCap");
  try {
    await upsertPractitionerConfig(clinicId, {
      clinicId,
      visitTypes,
      slotLengthMinutes: Number(formData.get("slotLengthMinutes")),
      dailyPatientCap: dailyCapRaw ? Number(dailyCapRaw) : undefined,
      cancellationWindowHours: Number(formData.get("cancellationWindowHours")),
      isActive: formData.get("isActive") === "on",
      requiresApproval: formData.get("requiresApproval") === "on",
      timings,
      breaks,
    });
  } catch (err) {
    fail(extractApiErrorMessage(err));
  }

  revalidatePath(`/${locale}${schedulePage}`);
  revalidateQueue(locale, clinicSlug);
  // Patients see the new fees and visit types straight away.
  updateTag(PRACTITIONER_PROFILE_TAG);
  redirect(`${schedulePage}?saved=1`);
}

/**
 * Blocks one-off time in the signed-in doctor's own diary: a date, a start
 * and end (Pakistan time) and a reason.
 */
export async function createScheduleBlockAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  const t = await getTranslations({ locale, namespace: "clinic.blocks" });
  const back = `/clinic/${clinicSlug}/schedule`;
  const fail = (message: string) =>
    redirect(`${back}?blockError=${encodeURIComponent(message)}#blocks`);
  const text = (name: string) => String(formData.get(name) ?? "").trim();

  const date = text("date");
  const from = text("from");
  const to = text("to");
  const reason = text("reason");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !from || !to || !reason) {
    fail(t("errorMissing"));
  }
  if (to <= from) {
    fail(t("errorOrder"));
  }
  const endsAt = `${date}T${to}:00+05:00`;
  if (Date.parse(endsAt) <= Date.now()) {
    fail(t("errorPast"));
  }
  try {
    await createScheduleBlock(clinicId, {
      startsAt: `${date}T${from}:00+05:00`,
      endsAt,
      reason,
    });
  } catch (err) {
    fail(extractApiErrorMessage(err));
  }
  revalidatePath(`/${locale}${back}`);
  redirect(`${back}?block=added#blocks`);
}

export async function deleteScheduleBlockAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  const back = `/clinic/${clinicSlug}/schedule`;
  try {
    await deleteScheduleBlock(clinicId, String(formData.get("blockId") ?? ""));
  } catch (err) {
    redirect(`${back}?blockError=${encodeURIComponent(extractApiErrorMessage(err))}#blocks`);
  }
  revalidatePath(`/${locale}${back}`);
  redirect(`${back}?block=removed#blocks`);
}

/**
 * The practice's notes on a patient (or family member): acuity, primary
 * doctor, discharged. Empty selects clear them.
 */
export async function savePatientCareAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const acuity = PATIENT_ACUITY.find((a) => a === formData.get("acuity")) ?? null;
  const primaryDoctorId = String(formData.get("primaryDoctorId") ?? "") || null;
  const discharged = formData.get("discharged") === "on";
  const t = await getTranslations({ locale, namespace: "clinic.patientCare" });
  const result = await changeResult(
    updatePatientCare(clinicId, patientId, familyMemberId, { acuity, primaryDoctorId, discharged }),
    t("saved"),
  );
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`, "layout");
  return result;
}

/** CNIC or B-Form, checked here first so a typo stays in the dialog with a message. */
export async function savePatientIdentityAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "clinic.patientCare" });
  // Empty clears it; anything else has to be 13 digits.
  const raw = String(formData.get("nationalId") ?? "").trim();
  const parsed = raw ? nationalIdSchema.safeParse(raw) : null;
  if (parsed && !parsed.success) {
    return { status: "error", message: t("nationalIdInvalid") };
  }
  const payer = PATIENT_PAYER.find((p) => p === formData.get("payer")) ?? null;
  const city = formData.has("city") ? String(formData.get("city") ?? "").trim() || null : undefined;
  const result = await changeResult(
    updatePatientIdentity(clinicId, patientId, familyMemberId, {
      // Empty: unchanged (a masked number can't be retyped).
      ...(parsed ? { nationalId: parsed.data } : {}),
      payer,
      ...(city !== undefined ? { city } : {}),
    }).then(() => ({})),
    t("nationalIdSaved"),
  );
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`, "layout");
  return result;
}

/** "patientId:familyMemberId" (empty for the account holder), as the merge forms post a record. */
function subjectFrom(value: FormDataEntryValue | null) {
  const [patientId, familyMemberId] = String(value ?? "").split(":");
  return { patientId: patientId ?? "", familyMemberId: familyMemberId || null };
}

/** Merges two records inside the clinic: the form posts which to keep and which to merge into it. */
export async function mergePatientsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "clinic.duplicates" });
  const kept = String(formData.get("kept") ?? "");
  const pair = formData.getAll("subject").map(String);
  const merged = pair.find((s) => s !== kept);
  if (!kept || !merged || !pair.includes(kept)) {
    return { status: "error", message: t("chooseKept") };
  }
  try {
    await mergePatients(clinicId, subjectFrom(kept), subjectFrom(merged));
  } catch (err) {
    console.error(err);
    return { status: "error", message: t("mergeFailed") };
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
  return { status: "success", message: t("merged") };
}

export async function undoPatientMergeAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "clinic.duplicates" });
  await undoPatientMerge(clinicId, String(formData.get("mergeId") ?? ""));
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
  return { status: "success", message: t("unmerged") };
}

export async function dismissDuplicateAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "clinic.duplicates" });
  const [a, b] = formData.getAll("subject").map(subjectFrom);
  await dismissDuplicate(clinicId, a!, b!);
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
  return { status: "success", message: t("dismissed") };
}

/**
 * The front desk registering a patient (Add patient). The API checks CNIC
 * and mobile first; a refusal stays in the dialog, saying why.
 */
export async function addPatientAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "clinic.addPatient" });
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  const rawNationalId = text("nationalId");
  const nationalId = rawNationalId ? nationalIdSchema.safeParse(rawNationalId) : null;
  if (nationalId && !nationalId.success) {
    return { status: "error", message: t("nationalIdInvalid") };
  }
  const householdId = text("household");
  const relationship = FAMILY_RELATIONSHIP.find((r) => r === text("relationship"));
  if (householdId && !relationship) {
    return { status: "error", message: t("chooseRelationship") };
  }
  const rawPhone = text("phone");
  const email = text("email").toLowerCase();
  if (!householdId && !email) {
    return { status: "error", message: t("emailRequired") };
  }
  const result = await addClinicPatient(clinicId, {
    fullName: text("fullName"),
    nationalId: nationalId?.data ?? null,
    email: householdId ? undefined : email,
    phone: rawPhone ? normalizePhone(rawPhone) : undefined,
    dob: text("dob") || undefined,
    gender: GENDER.find((g) => g === text("gender")),
    payer: PATIENT_PAYER.find((p) => p === text("payer")),
    city: text("city") || undefined,
    household: householdId && relationship ? { patientId: householdId, relationship } : undefined,
  }).catch((err: unknown) => {
    console.error(err);
    return null;
  });
  if (!result) {
    return { status: "error", message: t("failed") };
  }
  if ("refused" in result) {
    const r = result.refused;
    // Already a patient here: offer their record rather than a second one.
    if (r.code === "exists_here") {
      return {
        status: "error",
        message: t("existsHere", { name: r.existing.fullName, mrn: r.existing.mrn }),
        link: { href: recordPath(clinicSlug, r.existing), label: t("openExisting", { name: r.existing.fullName }) },
      };
    }
    return {
      status: "error",
      message:
        r.code === "email_has_account" ? t("emailHasAccount") : t("existsElsewhere"),
    };
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`, "layout");
  const who = { name: result.fullName, mrn: result.mrn };
  return { status: "success", message: result.alreadyPatient ? t("addedFromBranch", who) : t("added", who) };
}

/** Stars or unstars a patient, on the list or their record, for the signed-in staff member. */
export async function togglePatientFavoriteAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  await setPatientFavorite(
    clinicId,
    subjectFrom(formData.get("subject")),
    formData.get("favorite") === "1",
  );
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`, "layout");
}

/** Saves the branch's quiet hours; unticking "enabled" turns them off. */
export async function saveQuietHoursAction(
  locale: string, clinicSlug: string, clinicId: string, formData: FormData,
): Promise<void> { 
  const on = formData.get("enabled") === "on";
  await updateQuietHours(clinicId, {
    quietStart: on ? String(formData.get("quietStart")) : null,
    quietEnd: on ? String(formData.get("quietEnd")) : null,
  });
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
  redirect(`/clinic/${clinicSlug}/quiet-hours?saved=1`);
}
