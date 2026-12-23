"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { cookies } from "next/headers";
import { hasLocale } from "next-intl";
import { LOCALE_COOKIE, routing, type AppLocale } from "@/i18n/routing";
import { BLOOD_GROUP, VISIT_TYPE, type BloodGroup } from "@careconnect/shared-types";
import { orSavedUnrecorded, unlessRefused } from "@/lib/api/audit";
import { getTranslations } from "next-intl/server";
import type { FormResult } from "@/lib/form-result";
import { ApiError } from "@/lib/api/authedFetch";
import {
  addFamilyMember,
  getMyProfile,
  getTodaysMedicines,
  listFamilyMembers,
  setDoseTaken,
  setEmergencyContact,
  setMedicineSupply,
  updateFamilyMember,
  upsertMyProfile,
} from "@/lib/api/patients";
import {
  emergencyContactSchema,
  medicationSupplySchema,
  nationalIdSchema,
  normalizePhone,
  notificationPreferencesSchema,
  preVisitFormSchema,
  type NotificationPreferences,
  type PreVisitFormInput,
} from "@careconnect/validation";
import { saveNotificationPreferences } from "@/lib/api/notifications";
import type { EmergencyCard } from "@/lib/emergency";
import {
  cancelAppointment,
  createAppointment,
  joinWaitlist,
  leaveWaitlist,
  rescheduleAppointment,
  savePreVisitForm,
} from "@/lib/api/booking";
import { getVaultRecordSignedUrl, uploadVaultRecord } from "@/lib/api/vault";
import {
  getFamilyMemberMedicalSummary,
  getMyMedicalSummary,
  upsertFamilyMemberMedicalSummary,
  upsertMyMedicalSummary,
} from "@/lib/api/medical-summary";
import { createShare, revokeShare } from "@/lib/api/shares";

/** One item per non-empty line — how the medical summary form's textareas encode a string list. */
function linesToList(raw: FormDataEntryValue | null): string[] {
  return String(raw ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// Matches apps/api/src/modules/booking/availability.ts's CLINIC_UTC_OFFSET —
// v1 is Pakistan-only, so every appointment time is reasoned about in PKT.
const CLINIC_UTC_OFFSET = "+05:00";

/**
 * <input type="datetime-local"> yields a bare "YYYY-MM-DDTHH:mm" — no
 * seconds, no timezone. The API's scheduledStart validation
 * (z.string().datetime() in packages/validation) requires a strict
 * "Z"-suffixed UTC ISO string, the same shape the slot-picker buttons
 * already send; the reschedule form was passing the raw input straight
 * through unconverted, which is what a 400 "Invalid datetime" means.
 * Interpreted as the clinic's own PKT time, not the browser's or server's
 * local timezone, since neither of those is necessarily correct.
 */
function toClinicIso(datetimeLocal: string): string {
  return new Date(`${datetimeLocal}:00${CLINIC_UTC_OFFSET}`).toISOString();
}

/**
 * Why the API turned a booking change down, as the code the page shows a
 * message for. Anything that isn't an ordinary refusal is thrown on, as
 * before. Returned rather than redirected to: redirect() works by throwing,
 * so it has to happen outside the caller's try.
 */
function bookingRefusal(err: unknown): "unavailable" | "window" | "visitType" {
  const status = err instanceof Error ? / failed: (\d{3}) /.exec(err.message)?.[1] : undefined;
  if (status === "409") return "unavailable";
  // The form only sends checked values, so a 400 is a visit type the
  // doctor stopped offering since the page loaded.
  if (status === "400") return "visitType";
  if (status === "403") return "window";
  throw err;
}

export async function saveProfileAction(locale: string, formData: FormData): Promise<void> {
  const requested = String(formData.get("preferredLanguage") ?? "");
  const preferredLanguage: AppLocale = hasLocale(routing.locales, requested) ? requested : locale as AppLocale;
  // Empty clears it; anything else has to be 13 digits.
  const rawNationalId = String(formData.get("nationalId") ?? "").trim();
  const nationalId = rawNationalId ? nationalIdSchema.safeParse(rawNationalId) : null;
  if (nationalId && !nationalId.success) {
    redirect("/patient?profileError=nationalId");
  }
  // A contact number for reminders, not a sign-in. Empty clears it.
  const rawPhone = String(formData.get("phone") ?? "").trim();
  // A contact email for slips and messages; the sign-in email is separate. Empty clears it.
  const rawEmail = String(formData.get("email") ?? "").trim().toLowerCase();
  if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    redirect("/patient?profileError=email");
  }
  const phone = rawPhone ? normalizePhone(rawPhone) : null;
  if (phone && !/^\+[1-9]\d{7,14}$/.test(phone)) {
    redirect("/patient?profileError=phone");
  }
  try {
    await upsertMyProfile({
      fullName: String(formData.get("fullName") ?? ""),
      preferredLanguage,
      nationalId: nationalId?.data ?? null,
      phone,
      email: rawEmail || null,
    });
  } catch (err) {
    // Left uncaught this replaced the whole page with a bare "Update
    // patient profile failed: 500". Logged for the server console; the
    // patient gets a message on the form instead.
    console.error(err);
    redirect("/patient?profileError=1");
  }
  revalidatePath(`/${locale}/patient`);
  // The saved language used to only reach notifications — the site stayed
  // in its old language. The site's language is next-intl's cookie, so set
  // that too and reload the page in the new language.
  if (preferredLanguage !== locale) {
    (await cookies()).set(LOCALE_COOKIE, preferredLanguage, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
    redirect("/patient");
  }
}

export async function addFamilyMemberAction(locale: string, formData: FormData): Promise<FormResult> {
  const t = await getTranslations("patient");
  const rawNationalId = String(formData.get("nationalId") ?? "").trim();
  const nationalId = rawNationalId ? nationalIdSchema.safeParse(rawNationalId) : null;
  if (nationalId && !nationalId.success) {
    return { status: "error", message: t("nationalIdInvalid") };
  }
  await addFamilyMember({
    nationalId: nationalId?.data ?? null,
    fullName: String(formData.get("fullName") ?? ""),
    relationship: formData.get("relationship") as
      | "husband"
      | "wife"
      | "son"
      | "daughter"
      | "mother"
      | "father",
  });
  revalidatePath(`/${locale}/patient/family`);
  return { status: "success", message: t("familyMemberAdded") };
}

/** A family member's B-Form or CNIC, added or corrected later. */
export async function saveFamilyMemberNationalIdAction(
  locale: string,
  familyMemberId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("patient");
  const raw = String(formData.get("nationalId") ?? "").trim();
  const parsed = raw ? nationalIdSchema.safeParse(raw) : null;
  if (parsed && !parsed.success) {
    return { status: "error", message: t("nationalIdInvalid") };
  }
  await updateFamilyMember(familyMemberId, { nationalId: parsed?.data ?? null });
  revalidatePath(`/${locale}/patient/family`);
  return { status: "success", message: t("nationalIdSaved") };
}

export async function createAppointmentAction(
  locale: string,
  practitionerSlug: string,
  clinicSlug: string,
  formData: FormData,
): Promise<void> {
  const familyMemberId = formData.get("familyMemberId");
  const practitionerId = String(formData.get("practitionerId"));
  const clinicId = String(formData.get("clinicId"));
  const scheduledStart = String(formData.get("scheduledStart"));
  const visitType =
    VISIT_TYPE.find((v) => v === formData.get("visitType")) ?? "in_clinic";
  const visitAddress = String(formData.get("visitAddress") ?? "").trim() || undefined;
  const visit = { visitType, ...(visitType === "home" ? { visitAddress } : {}) };
  const reason = String(formData.get("reason") ?? "").trim() || undefined;

  let refusal: string | undefined;
  let requested = false;
  let awaitingPayment = false;
  let bookedId = "";
  if (visitType === "home" && !visitAddress) {
    refusal = "address";
  } else {
    try {
      const booked = familyMemberId
        ? await createAppointment({
          subjectType: "family_member",
          familyMemberId: String(familyMemberId),
          practitionerId,
          clinicId,
          scheduledStart,
          ...visit,
          reason,
        })
        : await createAppointment({
          subjectType: "self",
          practitionerId,
          clinicId,
          scheduledStart,
          ...visit,
          reason,
        });
      // The doctor has the clinic accept bookings first.
      requested = booked.status === "requested";
      // The doctor asks for payment as it's booked: the slot is held meanwhile.
      awaitingPayment = booked.status === "awaiting_payment";
      bookedId = booked.id;
    } catch (err) {
      refusal = bookingRefusal(err);
    }
  }
  if (refusal) {
    // Back to the same day and visit type, which reloads what is still open.
    const query = new URLSearchParams({
      date: String(formData.get("requestedDate") ?? ""),
      type: visitType,
      error: refusal,
    });
    redirect(
      `/patient/book/${encodeURIComponent(practitionerSlug)}/${encodeURIComponent(clinicSlug)}?${query}`,
    );
  }

  revalidatePath(`/${locale}/patient/appointments`);
  if (awaitingPayment) redirect(`/patient/appointments/${bookedId}/pay`);
  // The page thanks them and offers the pre-visit form for this one.
  const query = new URLSearchParams({ booked: bookedId, ...(requested ? { requested: "1" } : {}) });
  redirect(`/patient/appointments?${query}`);
}

/** Called from the form itself, which keeps the answers if this fails. */
export async function savePreVisitFormAction(
  locale: string,
  appointmentId: string,
  answers: PreVisitFormInput,
): Promise<FormResult> {
  const t = await getTranslations("preVisit");
  const parsed = preVisitFormSchema.safeParse(answers);
  if (!parsed.success) {
    return { status: "error", message: t("sendFailed") };
  }
  try {
    await savePreVisitForm(appointmentId, parsed.data);
  } catch (err) {
    // The screen lock and the device check are redirects: let them through.
    unstable_rethrow(err);
    if (err instanceof ApiError && err.status === 409) return { status: "error", message: t("closed") };
    console.error(err);
    return { status: "error", message: t("sendFailed") };
  }
  revalidatePath(`/${locale}/patient/appointments`);
  revalidatePath(`/${locale}/patient`);
  return { status: "success", message: t("sentTitle") };
}

export async function rescheduleAppointmentAction(
  locale: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("patient");
  try {
    await rescheduleAppointment({
      appointmentId: String(formData.get("appointmentId")),
      scheduledStart: toClinicIso(String(formData.get("scheduledStart"))),
    });
  } catch (err) {
    return { status: "error", message: t(`bookingError.${bookingRefusal(err)}`) };
  }
  revalidatePath(`/${locale}/patient/appointments`);
  return { status: "success", message: t("appointmentMoved") };
}

export async function cancelAppointmentAction(
  locale: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("patient");
  try {
    await cancelAppointment({ appointmentId: String(formData.get("appointmentId")) });
  } catch (err) {
    // A 409 here is about the appointment (already cancelled, or over), not a time.
    const refusal = bookingRefusal(err) === "window" ? "window" : "changed";
    revalidatePath(`/${locale}/patient/appointments`);
    return { status: "error", message: t(`bookingError.${refusal}`) };
  }
  revalidatePath(`/${locale}/patient/appointments`);
  return { status: "success", message: t("appointmentCancelled") };
}

export async function joinWaitlistAction(locale: string, formData: FormData): Promise<void> {
  const familyMemberId = formData.get("familyMemberId");
  const practitionerId = String(formData.get("practitionerId"));
  const clinicId = String(formData.get("clinicId"));
  const requestedDate = String(formData.get("requestedDate"));

  if (familyMemberId) {
    await joinWaitlist({
      subjectType: "family_member",
      familyMemberId: String(familyMemberId),
      practitionerId,
      clinicId,
      requestedDate,
    });
  } else {
    await joinWaitlist({ subjectType: "self", practitionerId, clinicId, requestedDate });
  }

  revalidatePath(`/${locale}/patient/appointments`);
  redirect(`/patient/appointments`);
}

export async function leaveWaitlistAction(locale: string, formData: FormData): Promise<void> {
  await leaveWaitlist(String(formData.get("waitlistEntryId")));
  revalidatePath(`/${locale}/patient/appointments`);
}

/** Returns whether the upload could be recorded; it is saved either way. */
async function uploadRecord(locale: string, formData: FormData): Promise<{ recorded: boolean }> {
  // The form only sends familyMemberId (empty = self); derive subjectType
  // here rather than a hidden field, same pattern as createAppointmentAction
  // above. An empty familyMemberId would otherwise be sent as "" and fail
  // the API's z.string().uuid().optional() validation.
  const familyMemberId = formData.get("familyMemberId");
  if (familyMemberId) {
    formData.set("subjectType", "family_member");
  } else {
    formData.set("subjectType", "self");
    formData.delete("familyMemberId");
  }
  const saved = await orSavedUnrecorded(uploadVaultRecord(formData));
  revalidatePath(`/${locale}/patient/vault`);
  return { recorded: saved !== null };
}

export async function uploadVaultRecordAction(
  locale: string,
  formData: FormData,
): Promise<FormResult> {
  const { recorded } = await uploadRecord(locale, formData);
  if (!recorded) {
    return { status: "warning", message: (await getTranslations("audit"))("saved.body") };
  }
  return { status: "success", message: (await getTranslations("vault"))("uploaded") };
}

/** For the scanner, which says what happened itself instead of leaving the page. */
export async function uploadScanAction(
  locale: string,
  formData: FormData,
): Promise<{ recorded: boolean }> {
  return uploadRecord(locale, formData);
}

export async function viewVaultRecordAction(_locale: string, formData: FormData): Promise<void> {
  const link = await unlessRefused(getVaultRecordSignedUrl(String(formData.get("recordId"))));
  redirect(link?.url ?? "/patient/vault?audit=refused");
}

export async function upsertMedicalSummaryAction(
  locale: string,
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

  const familyMemberId = formData.get("familyMemberId");
  if (familyMemberId) {
    await upsertFamilyMemberMedicalSummary(String(familyMemberId), input);
  } else {
    await upsertMyMedicalSummary(input);
  }
  revalidatePath(`/${locale}/patient/vault`);
  return { status: "success", message: (await getTranslations("vault"))("summarySaved") };
}

export async function createShareAction(locale: string, formData: FormData): Promise<FormResult> {
  const familyMemberId = formData.get("familyMemberId");
  await createShare({
    subjectType: familyMemberId ? "family_member" : "self",
    familyMemberId: familyMemberId ? String(familyMemberId) : undefined,
    includeClinicalHistory: formData.get("includeClinicalHistory") === "on",
    includeLabReports: formData.get("includeLabReports") === "on",
    includeOtherRecords: formData.get("includeOtherRecords") === "on",
    duration: (formData.get("duration") as "24h" | "7d" | "forever") ?? "7d",
  });
  revalidatePath(`/${locale}/patient/vault`);
  return { status: "success", message: (await getTranslations("vault"))("shareCreated") };
}

export async function revokeShareAction(locale: string, formData: FormData): Promise<void> {
  await revokeShare(String(formData.get("shareId")));
  revalidatePath(`/${locale}/patient/vault`);
}

/**
 * Checks off one of today's doses on Home, or un-checks it (taken=0). A
 * dose that's no longer due (stopped at the clinic meanwhile) just drops
 * off the list when the page reloads.
 */
export async function setDoseTakenAction(locale: string, formData: FormData): Promise<void> {
  const medicationId = String(formData.get("medicationId") ?? "");
  const slot = Number(formData.get("slot"));
  if (!medicationId || !Number.isInteger(slot)) return;
  try {
    await setDoseTaken(medicationId, slot, formData.get("taken") !== "0");
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}/patient`);
  revalidatePath(`/${locale}/patient/medicines`);
}

/** "How many do you have?": what refill reminders count down from. */
export async function saveMedicineSupplyAction(
  locale: string,
  medicationId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("patient.medicines.supply");
  const number = (key: string) => {
    const raw = String(formData.get(key) ?? "").trim();
    return raw === "" ? undefined : Number(raw);
  };
  const parsed = medicationSupplySchema.safeParse({
    unitsLeft: number("unitsLeft"),
    unitsPerDose: number("unitsPerDose"),
  });
  if (!parsed.success) return { status: "error", message: t("invalid") };
  try {
    await setMedicineSupply(medicationId, parsed.data);
  } catch (err) {
    // Stopped by the clinic since the page loaded.
    if (err instanceof ApiError && err.status === 404) return { status: "error", message: t("gone") };
    throw err;
  }
  revalidatePath(`/${locale}/patient`);
  revalidatePath(`/${locale}/patient/medicines`);
  return { status: "success", message: t("saved") };
}

export async function clearMedicineSupplyAction(locale: string, medicationId: string): Promise<void> {
  try {
    await setMedicineSupply(medicationId, null);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}/patient`);
  revalidatePath(`/${locale}/patient/medicines`);
}

/** Saved as they're switched. False: it wasn't. */
export async function saveNotificationPreferencesAction(locale: string, input: NotificationPreferences): Promise<boolean> {
  const parsed = notificationPreferencesSchema.safeParse(input);
  if (!parsed.success) return false;
  try {
    await saveNotificationPreferences(parsed.data);
  } catch {
    return false;
  }
  revalidatePath(`/${locale}/patient/notifications`);
  return true;
}

/** The emergency sheet's medical IDs, read when it's opened. Null when they can't be: the calls still work. */
export async function loadEmergencyCardAction(): Promise<EmergencyCard | null> {
  try {
    const profile = await getMyProfile();
    if (!profile) return { people: [], contact: null };
    const [family, medicines] = await Promise.all([listFamilyMembers(), getTodaysMedicines()]);
    const summaries = await Promise.all([
      getMyMedicalSummary(),
      ...family.map((m) => getFamilyMemberMedicalSummary(m.id)),
    ]);
    const people = [{ id: null, fullName: profile.fullName, dob: profile.dob }, ...family].map((person, i) => {
      const summary = summaries[i];
      // The practice's list first; then what they wrote down themselves.
      const names = [
        ...medicines
          .filter((m) => m.familyMemberId === person.id)
          .map((m) => [m.drugName, m.dose].filter(Boolean).join(", ")),
        ...(summary?.activeMedications ?? []),
      ];
      return {
        id: person.id,
        name: person.fullName,
        dob: person.dob,
        bloodGroup: summary?.bloodGroup ?? null,
        allergies: summary?.allergies ?? [],
        conditions: summary?.chronicConditions ?? [],
        medicines: names.filter((n, at) => names.findIndex((o) => o.toLowerCase() === n.toLowerCase()) === at),
      };
    });
    return {
      people,
      contact:
        profile.emergencyContactName && profile.emergencyContactPhone
          ? { name: profile.emergencyContactName, phone: profile.emergencyContactPhone }
          : null,
    };
  } catch {
    return null;
  }
}

/** Both left empty takes the contact off. */
export async function saveEmergencyContactAction(
  formData: FormData,
): Promise<{ ok: true; contact: EmergencyCard["contact"] } | { ok: false; message: string }> {
  const t = await getTranslations("emergency");
  const name = String(formData.get("name") ?? "").trim();
  const phone = normalizePhone(String(formData.get("phone") ?? ""));
  const parsed = emergencyContactSchema.safeParse({ contact: name || phone ? { name, phone } : null });
  if (!parsed.success) return { ok: false, message: t("contactInvalid") };
  try {
    await setEmergencyContact(parsed.data.contact);
  } catch {
    return { ok: false, message: t("contactFailed") };
  }
  return { ok: true, contact: parsed.data.contact };
}
