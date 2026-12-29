"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { scheduledEmailSchema } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  cancelScheduledEmail,
  createScheduledEmail,
  getScheduledEmail,
  searchEmailRecipients,
  type EmailRecipientOption,
  type ScheduledEmailDetail,
} from "@/lib/api/scheduled-emails";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDateTime } from "@/lib/format-time";

/** What the API refuses with a reason the composer can show as it is. */
const KNOWN_ERRORS = ["send_at_past", "send_at_too_far", "nobody_to_email", "not_your_patient"] as const;

function revalidateScheduled(locale: string, clinicSlug: string): void {
  revalidatePath(`/${locale}/clinic/${clinicSlug}/scheduled-emails`);
}

/** Patients of this clinic to add to an email; none for fewer than 2 letters. */
export async function searchEmailRecipientsAction(clinicId: string, q: string): Promise<EmailRecipientOption[]> {
  const query = q.trim();
  if (query.length < 2 || query.length > 60) return [];
  try {
    return await searchEmailRecipients(clinicId, query);
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return [];
    throw err;
  }
}

export async function getScheduledEmailAction(clinicId: string, id: string): Promise<ScheduledEmailDetail | null> {
  try {
    return await getScheduledEmail(clinicId, id);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return null;
    throw err;
  }
}

/** Sends now (no sendAt) or schedules; each patient gets their own copy. */
export async function sendScheduledEmailAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  input: { subject: string; body: string; patientIds: string[]; sendAt?: string; alsoSms?: boolean },
): Promise<FormResult> {
  const t = await getTranslations("clinic.scheduledEmails");
  const parsed = scheduledEmailSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: t("errors.invalid") };
  }
  try {
    const email = await createScheduledEmail(clinicId, parsed.data);
    revalidateScheduled(locale, clinicSlug);
    if (!parsed.data.sendAt) {
      return { status: "success", message: t("sentNow", { count: email.recipientCount }) };
    }
    return {
      status: "success",
      message: t("scheduledFor", { count: email.recipientCount, when: formatClinicDateTime(email.sendAt, locale) }),
    };
  } catch (err) {
    if (err instanceof ApiError) {
      const code = KNOWN_ERRORS.find((c) => c === err.code);
      if (code) return { status: "error", message: t(`errors.${code}`) };
      if (err.status === 403) return { status: "error", message: t("errors.forbidden") };
      if (err.status < 500) return { status: "error", message: t("errors.invalid") };
    }
    throw err;
  }
}

/** Calls off the copies not yet sent; one that has gone stays gone. */
export async function cancelScheduledEmailAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  id: string,
): Promise<FormResult> {
  const t = await getTranslations("clinic.scheduledEmails");
  try {
    await cancelScheduledEmail(clinicId, id);
    revalidateScheduled(locale, clinicSlug);
    return { status: "success", message: t("cancelDone") };
  } catch (err) {
    if (err instanceof ApiError && err.code === "already_sent") {
      revalidateScheduled(locale, clinicSlug);
      return { status: "error", message: t("errors.already_sent") };
    }
    if (err instanceof ApiError && err.code === "already_cancelled") {
      revalidateScheduled(locale, clinicSlug);
      return { status: "warning", message: t("errors.already_cancelled") };
    }
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return { status: "error", message: t("errors.forbidden") };
    }
    throw err;
  }
}
