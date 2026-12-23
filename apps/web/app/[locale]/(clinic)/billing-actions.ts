"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import {
  billableServiceSchema,
  billingDetailsSchema,
  closeDaySchema,
  discountPresetSchema,
  payerCoverRulesSchema,
  paymentRequestSchema,
  refundPaymentSchema,
  settleInvoiceSchema,
  updateClaimSchema,
  updateInvoiceSchema,
} from "@careconnect/validation";
import { PATIENT_PAYER, SERVICE_CATEGORY } from "@careconnect/shared-types";
import type { FormResult } from "@/lib/form-result";
import { ApiError } from "@/lib/api/authedFetch";
import {
  addBillableService,
  addDiscountPreset,
  addInvoiceItem,
  cancelPaymentRequest,
  closeDay,
  deleteBillableService,
  deleteDiscountPreset,
  getInvoice,
  getPaymentRequest,
  removeInvoiceItem,
  refundPayment,
  reopenDay,
  requestWalletPayment,
  saveBillingDetails,
  savePayerCoverRules,
  sendReceipt,
  settleInvoice,
  updateBillableService,
  updateClaim,
  updateInvoice,
  type Claim,
  type Invoice,
  type PaymentRequestState,
} from "@/lib/api/billing";

/** The API's refusals the desk can do something about, by code. */
const KNOWN_CODES = [
  "duplicate_name",
  "amount_changed",
  "invoice_closed",
  "below_paid",
  "not_checked_in",
  "payment_pending",
  "cannot_claim",
  "cannot_send",
  "no_account",
  "paying_in_app",
  "wallets_not_set_up",
  "gateway_unreachable",
  "request_finished",
  "over_claimed",
  "day_closed",
  "cash_changed",
  "requests_waiting",
  "day_not_closed",
  "no_email",
  "receipt_not_sent",
  "visit_open",
  "refund_method",
  "over_refund",
  "drawer_short",
  "refund_not_allowed",
  "refund_whole",
  "refund_gateway",
] as const;

async function failure(err: unknown): Promise<FormResult> {
  const t = await getTranslations("billing.errors");
  if (err instanceof ApiError) {
    const code = KNOWN_CODES.find((c) => c === err.code);
    if (code) return { status: "error", message: t(code) };
    if (err.status === 404) return { status: "error", message: t("gone") };
  }
  throw err;
}

async function run(change: () => Promise<unknown>, success: string): Promise<FormResult> {
  try {
    await change();
  } catch (err) {
    return failure(err);
  }
  return { status: "success", message: success };
}

function revalidateSettings(locale: string, clinicSlug: string) {
  revalidatePath(`/${locale}/clinic/${clinicSlug}/billing`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/billing`);
}

function revalidateDesk(locale: string, clinicSlug: string) {
  revalidatePath(`/${locale}/desk/${clinicSlug}/billing`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/day-close`);
  // Paying at billing ends the visit: the queue changes too.
  revalidatePath(`/${locale}/desk/${clinicSlug}`);
  revalidatePath(`/${locale}/clinic/${clinicSlug}/today`);
}

// ---- the owner's settings ----

/** Adds a service, or with a serviceId changes one. */
export async function saveServiceAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  serviceId: string | null,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const parsed = billableServiceSchema.safeParse({
    name: formData.get("name"),
    category: formData.get("category"),
    price: formData.get("price"),
  });
  if (!parsed.success) return { status: "error", message: t("serviceInvalid") };
  const result = await run(
    () =>
      serviceId
        ? updateBillableService(clinicId, serviceId, parsed.data)
        : addBillableService(clinicId, parsed.data),
    serviceId ? t("serviceSaved") : t("serviceAdded"),
  );
  revalidateSettings(locale, clinicSlug);
  return result;
}

export async function deleteServiceAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  serviceId: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const result = await run(() => deleteBillableService(clinicId, serviceId), t("serviceRemoved"));
  revalidateSettings(locale, clinicSlug);
  return result;
}

export async function addDiscountAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const parsed = discountPresetSchema.safeParse({
    name: formData.get("name"),
    percent: formData.get("percent"),
  });
  if (!parsed.success) return { status: "error", message: t("discountInvalid") };
  const result = await run(() => addDiscountPreset(clinicId, parsed.data), t("discountAdded"));
  revalidateSettings(locale, clinicSlug);
  return result;
}

export async function deleteDiscountAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  discountId: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const result = await run(() => deleteDiscountPreset(clinicId, discountId), t("discountRemoved"));
  revalidateSettings(locale, clinicSlug);
  return result;
}

/** The cover table's inputs are named cover.<payer>.<category>; blank or 0 is not covered. */
export async function saveCoverRulesAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const rules = PATIENT_PAYER.filter((p) => p !== "self_pay").flatMap((payer) =>
    SERVICE_CATEGORY.flatMap((category) => {
      const raw = String(formData.get(`cover.${payer}.${category}`) ?? "").trim();
      return raw === "" || raw === "0" ? [] : [{ payer, category, percent: raw }];
    }),
  );
  const parsed = payerCoverRulesSchema.safeParse({ rules });
  if (!parsed.success) return { status: "error", message: t("coverInvalid") };
  const result = await run(() => savePayerCoverRules(clinicId, parsed.data), t("coverSaved"));
  revalidateSettings(locale, clinicSlug);
  return result;
}

// ---- the desk ----

export async function updateInvoiceAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.desk");
  const parsed = updateInvoiceSchema.safeParse({
    payer: formData.get("payer"),
    discountPresetId: String(formData.get("discountPresetId") ?? "") || null,
  });
  if (!parsed.success) return { status: "error", message: t("failed") };
  const result = await run(() => updateInvoice(clinicId, invoiceId, parsed.data), t("updated"));
  revalidateDesk(locale, clinicSlug);
  return result;
}

export async function addInvoiceItemAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  serviceId: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.desk");
  const result = await run(() => addInvoiceItem(clinicId, invoiceId, serviceId), t("updated"));
  revalidateDesk(locale, clinicSlug);
  return result;
}

export async function removeInvoiceItemAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  itemId: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.desk");
  const result = await run(() => removeInvoiceItem(clinicId, invoiceId, itemId), t("updated"));
  revalidateDesk(locale, clinicSlug);
  return result;
}

export type SettleActionResult = FormResult & {
  /** The receipt to show: the invoice as it now stands, and the payment just taken. */
  invoice?: Invoice;
  paymentId?: string | null;
  /** Left for the patient to pay in the app: no receipt yet. */
  sentToPatient?: boolean;
};

export async function settleInvoiceAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  formData: FormData,
): Promise<SettleActionResult> {
  const t = await getTranslations("billing.desk");
  const cash = String(formData.get("cashReceived") ?? "").replace(/\D/g, "");
  const method = String(formData.get("paymentMethod") ?? "") || undefined;
  const reference = String(formData.get("reference") ?? "").trim();
  const parsed = settleInvoiceSchema.safeParse({
    amount: formData.get("amount"),
    method,
    cashReceived: method === "cash" && cash !== "" ? cash : undefined,
    reference: method === "card" && reference !== "" ? reference : undefined,
  });
  if (!parsed.success) return { status: "error", message: t("payInvalid") };
  let settled;
  try {
    settled = await settleInvoice(clinicId, invoiceId, parsed.data);
  } catch (err) {
    return failure(err);
  }
  revalidateDesk(locale, clinicSlug);
  return {
    status: "success",
    message: settled.paymentId
      ? t("paid")
      : method === "claim"
        ? t("billedToPayer")
        : settled.sentToPatient
          ? t("sentToApp")
          : t("closed"),
    invoice: settled.invoice,
    paymentId: settled.paymentId,
    sentToPatient: settled.sentToPatient,
  };
}

/** A paid invoice again, for reprinting its receipt. */
export async function loadInvoiceAction(clinicId: string, invoiceId: string): Promise<Invoice | null> {
  try {
    return await getInvoice(clinicId, invoiceId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** The receipt's "Send by email". */
export async function sendReceiptAction(clinicId: string, invoiceId: string, paymentId: string): Promise<FormResult> {
  const t = await getTranslations("billing.receipt");
  try {
    const { sentTo } = await sendReceipt(clinicId, invoiceId, paymentId);
    return { status: "success", message: t("sentTo", { email: sentTo }) };
  } catch (err) {
    return failure(err);
  }
}

/** Records money given back; the desk hands it over itself. */
export async function refundPaymentAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  paymentId: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.refund");
  const parsed = refundPaymentSchema.safeParse({
    amount: formData.get("amount"),
    method: formData.get("refundMethod"),
    reason: formData.get("reason"),
    reference: formData.get("reference") || undefined,
  });
  if (!parsed.success) return { status: "error", message: t("invalid") };
  const result = await run(() => refundPayment(clinicId, invoiceId, paymentId, parsed.data), t("done"));
  revalidateDesk(locale, clinicSlug);
  return result;
}

// ---- wallets: a request to the patient's phone ----

export async function requestWalletPaymentAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  invoiceId: string,
  formData: FormData,
): Promise<FormResult & { request?: PaymentRequestState }> {
  const t = await getTranslations("billing.desk");
  const parsed = paymentRequestSchema.safeParse({
    method: formData.get("paymentMethod"),
    mobile: formData.get("mobile"),
    amount: formData.get("amount"),
  });
  if (!parsed.success) {
    const badMobile = parsed.error.issues.some((i) => i.path[0] === "mobile");
    return { status: "error", message: badMobile ? t("mobileInvalid") : t("payInvalid") };
  }
  let request;
  try {
    request = await requestWalletPayment(clinicId, invoiceId, parsed.data);
  } catch (err) {
    return failure(err);
  }
  revalidateDesk(locale, clinicSlug);
  return { status: "success", message: t("requestSent"), request };
}

/** Polled by the desk while the patient decides. Null once it's gone. */
export async function paymentRequestStatusAction(
  clinicId: string,
  requestId: string,
): Promise<PaymentRequestState | null> {
  try {
    return await getPaymentRequest(clinicId, requestId);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export async function cancelPaymentRequestAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  requestId: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.desk");
  const result = await run(() => cancelPaymentRequest(clinicId, requestId), t("requestCancelled"));
  revalidateDesk(locale, clinicSlug);
  return result;
}

// ---- insurance claims ----

export async function updateClaimAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  claimId: string,
  formData: FormData,
): Promise<FormResult & { claim?: Claim }> {
  const t = await getTranslations("billing.claims");
  const approved = String(formData.get("approvedAmount") ?? "").replace(/\D/g, "");
  const reference = String(formData.get("payerReference") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim();
  const parsed = updateClaimSchema.safeParse({
    status: formData.get("status"),
    approvedAmount: approved === "" ? undefined : approved,
    payerReference: reference === "" ? undefined : reference,
    note: note === "" ? undefined : note,
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    const message =
      field === "approvedAmount" && approved === ""
        ? t("needsAmount")
        : field === "note" && note === ""
          ? t("needsNote")
          : t("invalid");
    return { status: "error", message };
  }
  let claim;
  try {
    claim = await updateClaim(clinicId, claimId, parsed.data);
  } catch (err) {
    return failure(err);
  }
  revalidatePath(`/${locale}/desk/${clinicSlug}/claims`);
  return { status: "success", message: t("saved"), claim };
}

// ---- the NTN, and closing the day ----

export async function saveBillingDetailsAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.settings");
  const parsed = billingDetailsSchema.safeParse({
    ntn: String(formData.get("ntn") ?? ""),
    openingFloat: formData.get("openingFloat"),
  });
  if (!parsed.success) {
    const badNtn = parsed.error.issues.some((i) => i.path[0] === "ntn");
    return { status: "error", message: badNtn ? t("ntnInvalid") : t("floatInvalid") };
  }
  const result = await run(() => saveBillingDetails(clinicId, parsed.data), t("detailsSaved"));
  revalidateSettings(locale, clinicSlug);
  revalidatePath(`/${locale}/desk/${clinicSlug}/day-close`);
  return result;
}

export async function closeDayAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  count: { date: string; expectedCash: number; countedCash: number },
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("billing.dayClose");
  const parsed = closeDaySchema.safeParse({ ...count, note: String(formData.get("note") ?? "") });
  if (!parsed.success) return { status: "error", message: t("invalid") };
  const result = await run(() => closeDay(clinicId, parsed.data), t("closedNow"));
  // Refused because something changed: show the desk the new figures too.
  revalidateDesk(locale, clinicSlug);
  return result;
}

export async function reopenDayAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  date: string,
): Promise<FormResult> {
  const t = await getTranslations("billing.dayClose");
  const result = await run(() => reopenDay(clinicId, date), t("reopened"));
  revalidateDesk(locale, clinicSlug);
  return result;
}
