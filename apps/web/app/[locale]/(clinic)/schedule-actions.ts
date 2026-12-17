"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { emailSchema, normalizePhone, phoneSchema } from "@careconnect/validation";
import type { VisitType } from "@careconnect/shared-types";
import { ApiError } from "@/lib/api/authedFetch";
import { cancelAppointment, getAvailability, rescheduleAppointment, type DayAvailability } from "@/lib/api/booking";
import {
  acceptAppointmentRequest,
  addClinicPatient,
  declineAppointmentRequest,
  listClinicPatients,
  markNoShow,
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
  revalidatePath(`/${locale}/clinic/${clinicSlug}/dashboard`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/appointments`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/today`);
  revalidatePath(`/${locale}/desk/${clinicSlug}`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/appointments`);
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
  visitType?: VisitType,
): Promise<DayAvailability[]> {
  if (!isUuid(practitionerId) || !isDate(fromDate) || !isDate(toDate)) return [];
  return getAvailability({ practitionerId, clinicId, fromDate, toDate, visitType });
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

/** Phone booking: `patient` is who the modal should now have selected, when it stays open. */
export type PhoneBookingResult = FormResult & { patient?: PatientMatch };

/** Front desk's Phone booking: for a patient on the list, or a new caller registered as they're booked. */
export async function phoneBookingAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<PhoneBookingResult> {
  const t = await getTranslations("clinic.deskAppointments.phone");
  const tSchedule = await getTranslations("clinic.schedule");
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  const practitionerId = text("practitionerId");
  const scheduledStart = text("scheduledStart");
  const visitType = (["in_clinic", "video", "audio"] as const).find((v) => v === text("visitType"));
  if (!isUuid(practitionerId)) return { status: "error", message: tSchedule("errors.pickDoctor") };
  // Before anyone is registered: a new caller shouldn't be left without a booking.
  if (!scheduledStart) return { status: "error", message: tSchedule("errors.pickSlot") };

  let patientId = text("patientId");
  let familyMemberId = text("familyMemberId");
  let registered: PatientMatch | undefined;
  if (formData.get("newCaller") === "1") {
    const fullName = text("fullName");
    const email = emailSchema.safeParse(text("email").toLowerCase());
    const phone = phoneSchema.safeParse(normalizePhone(text("phone")));
    if (!fullName) return { status: "error", message: t("nameRequired") };
    if (!phone.success) return { status: "error", message: t("phoneInvalid") };
    if (!email.success) return { status: "error", message: t("emailInvalid") };
    const added = await addClinicPatient(clinicId, { fullName, phone: phone.data, email: email.data }).catch(
      (err: unknown) => {
        console.error(err);
        return null;
      },
    );
    if (!added) return { status: "error", message: t("registerFailed") };
    const contact = { guardianFullName: null, phone: phone.data, email: email.data };
    if ("refused" in added) {
      const refusal = added.refused;
      return refusal.code === "exists_here"
        ? {
            status: "error",
            message: t("alreadyPatient", { name: refusal.existing.fullName, mrn: refusal.existing.mrn }),
            patient: { ...contact, ...refusal.existing },
          }
        : { status: "error", message: t("emailHasAccount") };
    }
    revalidatePath(`/${locale}/desk/${clinicSlug}/patients`);
    revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`, "layout");
    const { alreadyPatient, ...person } = added;
    registered = { ...contact, ...person };
    // The email was another branch's patient's, who may not be the caller.
    if (alreadyPatient) {
      return {
        status: "error",
        message: t("alreadyPatient", { name: person.fullName, mrn: person.mrn }),
        patient: registered,
      };
    }
    patientId = person.patientId;
    familyMemberId = "";
  }
  if (!isUuid(patientId)) return { status: "error", message: t("pickCaller") };

  try {
    await staffCreateAppointment(clinicId, {
      patientId,
      familyMemberId: isUuid(familyMemberId) ? familyMemberId : undefined,
      practitionerId,
      scheduledStart,
      visitType,
      reason: text("reason") || undefined,
    });
  } catch (err) {
    // Registered by now: keep them selected, so trying again only books.
    return { ...(await refusal(err, "slotTaken")), patient: registered };
  }
  revalidateSchedule(locale, clinicSlug);
  return { status: "success", message: tSchedule("booked") };
}

/** The desk's No-show: says whether the "book again" message got out. */
export async function markNoShowAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.deskAppointments.noShow");
  try {
    const { message } = await markNoShow(clinicId, String(formData.get("appointmentId") ?? ""));
    revalidateSchedule(locale, clinicSlug);
    return {
      status: message === "sent" || message === "held" ? "success" : "warning",
      message: t(`result.${message}`),
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      revalidateSchedule(locale, clinicSlug);
      return { status: "error", message: t("changed") };
    }
    return refusal(err, "slotTaken");
  }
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
  const dashboard = `/clinic/${clinicSlug}/dashboard`;
  const returnTo = back.startsWith(`${page}?`) || back === page || back === dashboard ? back : page;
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
