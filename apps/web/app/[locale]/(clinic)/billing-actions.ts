"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import {
  billableServiceSchema,
  discountPresetSchema,
  payerCoverRulesSchema,
  settleInvoiceSchema,
  updateInvoiceSchema,
} from "@careconnect/validation";
import { PATIENT_PAYER, SERVICE_CATEGORY } from "@careconnect/shared-types";
import type { FormResult } from "@/lib/form-result";
import { ApiError } from "@/lib/api/authedFetch";
import {
  addBillableService,
  addDiscountPreset,
  addInvoiceItem,
  deleteBillableService,
  deleteDiscountPreset,
  getInvoice,
  removeInvoiceItem,
  savePayerCoverRules,
  settleInvoice,
  updateBillableService,
  updateInvoice,
  type Invoice,
} from "@/lib/api/billing";

/** The API's refusals the desk can do something about, by code. */
const KNOWN_CODES = ["duplicate_name", "amount_changed", "invoice_closed", "below_paid", "not_checked_in"] as const;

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
  const parsed = settleInvoiceSchema.safeParse({
    amount: formData.get("amount"),
    method,
    cashReceived: method === "cash" && cash !== "" ? cash : undefined,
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
    message: settled.paymentId ? t("paid") : t("closed"),
    invoice: settled.invoice,
    paymentId: settled.paymentId,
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
