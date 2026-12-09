"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ApiError } from "@/lib/api/authedFetch";
import { cancelAppointment, getAvailability, rescheduleAppointment, type DayAvailability } from "@/lib/api/booking";
import {
  acceptAppointmentRequest,
  declineAppointmentRequest,
  listClinicPatients,
  staffCreateAppointment,
} from "@/lib/api/clinic";
import type { FormResult } from "@/lib/form-result";
import type { PatientMatch } from "@/components/schedule/schedule-modals";

/**
 * The Schedule screen's actions: staff booking, moving and cancelling, and
 * answering patients' booking requests. The API checks the caller's
 * permissions on every one; the ids bound in by the page are only routing.
 */

/** The day's appointments appear on the clinic's Today and Schedule pages and the front desk. */
function revalidateSchedule(locale: string, clinicSlug: string): void {
  revalidatePath(`/${locale}/clinic/${clinicSlug}/appointments`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/today`);
  revalidatePath(`/${locale}/desk/${clinicSlug}`);
}

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** A refusal the person can act on, in their language; anything unexpected is rethrown. */
async function refusal(err: unknown, gone: "slotTaken" | "requestGone"): Promise<FormResult> {
  const t = await getTranslations("clinic.schedule.errors");
  if (err instanceof ApiError) {
    if (err.status === 409) return { status: "error", message: t(gone) };
    if (err.status === 404) return { status: "error", message: t("notFound") };
    if (err.status === 403) return { status: "error", message: t("forbidden") };
    if (err.status === 400) return { status: "error", message: t("invalid") };
  }
  throw err;
}

/** The booking modal's patient search: the branch's own patients, by name, MRN, phone or email. */
export async function searchSchedulePatientsAction(clinicId: string, query: string): Promise<PatientMatch[]> {
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  const rows = await listClinicPatients(clinicId, { q });
  return rows.slice(0, 8).map((p) => ({
    patientId: p.patientId,
    familyMemberId: p.familyMemberId,
    fullName: p.fullName,
    guardianFullName: p.guardianFullName,
    mrn: p.mrn,
    phone: p.phone,
    email: p.email,
  }));
}

/** Open slots for one doctor at this branch, for the booking and reschedule modals. */
export async function scheduleSlotsAction(
  clinicId: string,
  practitionerId: string,
  fromDate: string,
  toDate: string,
): Promise<DayAvailability[]> {
  if (!isUuid(practitionerId) || !isDate(fromDate) || !isDate(toDate)) return [];
  return getAvailability({ practitionerId, clinicId, fromDate, toDate });
}

export async function staffBookAppointmentAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.schedule");
  const patientId = String(formData.get("patientId") ?? "");
  const familyMemberId = String(formData.get("familyMemberId") ?? "");
  const practitionerId = String(formData.get("practitionerId") ?? "");
  const scheduledStart = String(formData.get("scheduledStart") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!isUuid(patientId)) return { status: "error", message: t("errors.pickPatient") };
  if (!isUuid(practitionerId)) return { status: "error", message: t("errors.pickDoctor") };
  if (!scheduledStart) return { status: "error", message: t("errors.pickSlot") };

  try {
    await staffCreateAppointment(clinicId, {
      patientId,
      familyMemberId: isUuid(familyMemberId) ? familyMemberId : undefined,
      practitionerId,
      scheduledStart,
      reason: reason || undefined,
    });
  } catch (err) {
    return refusal(err, "slotTaken");
  }
  revalidateSchedule(locale, clinicSlug);
  return { status: "success", message: t("booked") };
}

export async function staffRescheduleAction(
  locale: string,
  clinicSlug: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.schedule");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const scheduledStart = String(formData.get("scheduledStart") ?? "");
  if (!scheduledStart) return { status: "error", message: t("errors.pickSlot") };
  try {
    await rescheduleAppointment({ appointmentId, scheduledStart });
  } catch (err) {
    return refusal(err, "slotTaken");
  }
  revalidateSchedule(locale, clinicSlug);
  return { status: "success", message: t("rescheduled") };
}

export async function staffCancelAppointmentAction(
  locale: string,
  clinicSlug: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.schedule");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  try {
    await cancelAppointment({ appointmentId, reason: reason || undefined });
  } catch (err) {
    return refusal(err, "requestGone");
  }
  revalidateSchedule(locale, clinicSlug);
  return { status: "success", message: t("cancelled") };
}

/**
 * One click from the Pending requests card. A request someone else already
 * answered comes back to the same page with a message, not an error page.
 */
export async function acceptRequestAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<void> {
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const back = String(formData.get("returnTo") ?? "");
  const page = `/clinic/${clinicSlug}/appointments`;
  const returnTo = back.startsWith(`${page}?`) || back === page ? back : page;
  let failed = false;
  try {
    await acceptAppointmentRequest(clinicId, appointmentId);
  } catch (err) {
    if (!(err instanceof ApiError) || (err.status !== 409 && err.status !== 404)) throw err;
    failed = true;
  }
  revalidateSchedule(locale, clinicSlug);
  if (failed) {
    redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}notice=requestGone`);
  }
}

export async function declineRequestAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.schedule");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  try {
    await declineAppointmentRequest(clinicId, appointmentId, { reason: reason || undefined });
  } catch (err) {
    return refusal(err, "requestGone");
  }
  revalidateSchedule(locale, clinicSlug);
  return { status: "success", message: t("declined") };
}
