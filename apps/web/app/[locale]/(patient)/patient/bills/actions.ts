"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { payBillsSchema, prepayVisitSchema } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  applySehatCard,
  cancelBillPayment,
  getBillPayment,
  payBills,
  prepayVisit,
  type OnlinePaymentState,
} from "@/lib/api/bills";

export type PayResult = { status: "started"; payment: OnlinePaymentState } | { status: "error"; message: string };
export type SehatResult =
  | { status: "covered"; covered: number; balance: number }
  | { status: "error"; message: string };

/** What the API's refusal means for the patient, in their language. */
async function explain(err: unknown): Promise<string> {
  const t = await getTranslations("patient.bills.errors");
  if (err instanceof ApiError) {
    const code = String(err.code ?? "");
    const known = [
      "amount_changed",
      "paying_in_app",
      "payment_pending",
      "online_not_set_up",
      "gateway_unreachable",
      "no_cnic",
      "not_enrolled",
      "not_covered",
      "has_payer",
      "below_paid",
      "sehat_unreachable",
      "sehat_not_set_up",
      "invoice_closed",
      "not_awaiting_payment",
    ] as const;
    const match = known.find((k) => k === code);
    if (match) return t(match);
    if (err.status === 404) return t("gone");
    if (err.status === 400) return t("mobile");
  }
  return t("generic");
}

const refresh = (locale: string) => {
  revalidatePath(`/${locale}/patient/bills`);
  revalidatePath(`/${locale}/patient`);
};

/** Starts paying the bills picked, at the balances the patient saw. */
export async function payBillsAction(
  locale: string,
  input: { method: string; mobile?: string; bills: { appointmentId: string; amount: number }[] },
): Promise<PayResult> {
  const parsed = payBillsSchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("patient.bills.errors");
    return { status: "error", message: parsed.error.issues.some((i) => i.path[0] === "mobile") ? t("mobile") : t("generic") };
  }
  try {
    const payment = await payBills(parsed.data);
    refresh(locale);
    return { status: "started", payment };
  } catch (err) {
    refresh(locale);
    return { status: "error", message: await explain(err) };
  }
}

/** Pays for a visit whose doctor asks for payment as it's booked. */
export async function prepayVisitAction(
  locale: string,
  appointmentId: string,
  input: { method: string; mobile?: string },
): Promise<PayResult> {
  const parsed = prepayVisitSchema.safeParse(input);
  if (!parsed.success) {
    const t = await getTranslations("patient.bills.errors");
    return { status: "error", message: parsed.error.issues.some((i) => i.path[0] === "mobile") ? t("mobile") : t("generic") };
  }
  try {
    const payment = await prepayVisit(appointmentId, parsed.data);
    revalidatePath(`/${locale}/patient/appointments`);
    return { status: "started", payment };
  } catch (err) {
    revalidatePath(`/${locale}/patient/appointments`);
    return { status: "error", message: await explain(err) };
  }
}

/** Polled while the patient approves it on their phone. */
export async function billPaymentStatusAction(paymentId: string): Promise<OnlinePaymentState | null> {
  try {
    return await getBillPayment(paymentId);
  } catch {
    return null;
  }
}

export async function cancelBillPaymentAction(locale: string, paymentId: string): Promise<void> {
  try {
    await cancelBillPayment(paymentId);
  } catch (err) {
    // Answered meanwhile: the poll shows how.
    if (!(err instanceof ApiError && (err.status === 409 || err.status === 404))) throw err;
  }
  refresh(locale);
}

/** Checks the household's Sehat Card and puts this bill on it. */
export async function sehatCardAction(locale: string, appointmentId: string): Promise<SehatResult> {
  try {
    const result = await applySehatCard(appointmentId);
    refresh(locale);
    return { status: "covered", covered: result.covered, balance: result.balance };
  } catch (err) {
    refresh(locale);
    return { status: "error", message: await explain(err) };
  }
}
