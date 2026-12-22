"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { matchWebhookSchema } from "@careconnect/validation";
import type { FormResult } from "@/lib/form-result";
import { ApiError } from "@/lib/api/authedFetch";
import {
  dismissWebhook,
  getDocumentSignedUrl,
  hideReview,
  matchWebhook,
  rejectPractitioner,
  retryRefund,
  unhideReview,
  verifyPractitioner,
} from "@/lib/api/admin";

export async function verifyPractitionerAction(locale: string, formData: FormData): Promise<void> {
  await verifyPractitioner(String(formData.get("practitionerId")));
  revalidatePath(`/${locale}/admin/practitioners`);
}

export async function rejectPractitionerAction(
  locale: string,
  formData: FormData,
): Promise<FormResult> {
  const reason = String(formData.get("reason") ?? "").trim();
  await rejectPractitioner(String(formData.get("practitionerId")), { reason });
  revalidatePath(`/${locale}/admin/practitioners`);
  return { status: "success", message: (await getTranslations("admin"))("rejected") };
}

export async function hideReviewAction(locale: string, formData: FormData): Promise<void> {
  await hideReview(String(formData.get("reviewId")));
  revalidatePath(`/${locale}/admin/reviews`);
}

export async function unhideReviewAction(locale: string, formData: FormData): Promise<void> {
  await unhideReview(String(formData.get("reviewId")));
  revalidatePath(`/${locale}/admin/reviews`);
}

export async function viewVerificationDocumentAction(formData: FormData): Promise<void> {
  const { url } = await getDocumentSignedUrl(String(formData.get("documentId")));
  redirect(url);
}

// ---- payments ----

/** Puts an unmatched webhook on the payment with this reference. */
export async function matchWebhookAction(
  locale: string,
  eventId: string,
  _previous: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("admin.payments");
  const parsed = matchWebhookSchema.safeParse({ reference: formData.get("reference") });
  if (!parsed.success) return { status: "error", message: t("referenceInvalid") };
  try {
    const event = await matchWebhook(eventId, parsed.data.reference);
    revalidatePath(`/${locale}/admin/payments`);
    return { status: "success", message: t("matched", { status: event.status }) };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return { status: "error", message: t("noSuchPayment", { reference: parsed.data.reference }) };
    }
    if (err instanceof ApiError && err.status === 409) {
      revalidatePath(`/${locale}/admin/payments`);
      return { status: "error", message: t("alreadyMatched") };
    }
    throw err;
  }
}

export async function dismissWebhookAction(locale: string, formData: FormData): Promise<void> {
  try {
    await dismissWebhook(String(formData.get("eventId")));
  } catch (err) {
    // Someone else dealt with it first: the page shows where it is now.
    if (!(err instanceof ApiError && err.status === 409)) throw err;
  }
  revalidatePath(`/${locale}/admin/payments`);
}

export async function retryRefundAction(locale: string, formData: FormData): Promise<void> {
  const kind = formData.get("kind") === "request" ? "request" : "online";
  await retryRefund(kind, String(formData.get("id")));
  revalidatePath(`/${locale}/admin/payments`);
}
