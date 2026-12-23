import type {
  BillableServiceInput,
  BillingDetailsInput,
  CloseDayInput,
  DiscountPresetInput,
  PayerCoverRulesInput,
  PaymentRequestInput,
  RefundPaymentInput,
  SettleInvoiceInput,
  UpdateClaimInput,
  UpdateInvoiceInput,
} from "@careconnect/validation";
import type {
  ClaimStatus,
  CollectPayment,
  PatientPayer,
  PaymentMethod,
  PaymentRequestStatus,
  ServiceCategory,
  VisitStage,
  WalletMethod,
} from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** Whole rupees. */
export interface InvoiceTotals {
  subtotal: number;
  /** The payer's share. */
  cover: number;
  discount: number;
  total: number;
  paid: number;
  balance: number;
}

export interface BillableService {
  id: string;
  name: string;
  category: ServiceCategory;
  price: number;
}

export interface DiscountPreset {
  id: string;
  name: string;
  percent: number;
}

export interface CoverRule {
  payer: Exclude<PatientPayer, "self_pay">;
  category: ServiceCategory;
  percent: number;
}

export interface BillingSettings {
  services: BillableService[];
  discounts: DiscountPreset[];
  coverRules: CoverRule[];
  /** The practice's, printed on receipts. */
  ntn: string | null;
  /** This branch's cash drawer at the start of the day. */
  openingFloat: number;
}

interface VisitHeader {
  appointmentId: string;
  status: string;
  visitStage: VisitStage | null;
  collectPayment: CollectPayment | null;
  scheduledStart: string;
  token: string | null;
  practitionerFullName: string;
  patientFullName: string;
  patientMrn: string;
}

export interface ToCollectRow extends VisitHeader {
  invoiceId: string | null;
  totals: InvoiceTotals;
}

export interface PaidTodayRow extends VisitHeader {
  /** Already given back. */
  refunded: number;
  paymentId: string;
  receiptNumber: number;
  invoiceId: string;
  amount: number;
  method: PaymentMethod;
  receivedAt: string;
  /** Paid by the patient in the app: not in the drawer. */
  online: boolean;
}

/** A bill sent to the patient's app at the end of the visit, still owed. */
export interface InAppRow extends VisitHeader {
  invoiceId: string;
  sentToPatientAt: string;
  totals: InvoiceTotals;
}

export interface BillingDesk {
  /** Closed for the day: no more payments unless the owner reopens it. */
  dayClosed: boolean;
  toCollect: ToCollectRow[];
  paidToday: PaidTodayRow[];
  /** Paid in advance for a visit since cancelled, in the last 90 days. */
  toRefund: PaidTodayRow[];
  /** Sent to patients' apps and not paid yet; the desk can still take them. */
  inApp: InAppRow[];
}

export interface InvoiceItem {
  id: string;
  /** The service's name; for the visit fee, the doctor's name. */
  description: string;
  category: ServiceCategory;
  price: number;
  coverPercent: number;
  cover: number;
  isVisitFee: boolean;
}

export interface InvoicePayment {
  id: string;
  number: number;
  amount: number;
  method: PaymentMethod;
  cashReceived: number | null;
  /** The card machine's approval code, or the wallet's transaction id. */
  reference: string | null;
  receivedAt: string;
  /** Paid by the patient in the app. */
  online: boolean;
}

/** A JazzCash / Easypaisa request waiting on the patient's phone. */
export interface PendingPaymentRequest {
  id: string;
  method: WalletMethod;
  mobile: string;
  amount: number;
  gateway: string;
  providerRef: string;
  createdAt: string;
  expiresAt: string;
  /** Set on the sandbox only: the simulated phone's page. */
  sandboxRef: string | null;
}

export interface InvoiceRefund {
  id: string;
  paymentId: string;
  number: number;
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  refundedAt: string;
}

export interface InvoiceClaim {
  number: number;
  payer: Exclude<PatientPayer, "self_pay">;
  amount: number;
  status: ClaimStatus;
}

export interface Invoice extends VisitHeader {
  /** The branch, as its receipts are headed. */
  issuer: { name: string; address: string; ntn: string | null };
  id: string;
  number: number;
  payer: PatientPayer;
  discountName: string | null;
  discountPercent: number;
  /** Lines and the payer can change until the patient leaves. */
  open: boolean;
  items: InvoiceItem[];
  payments: InvoicePayment[];
  /** Given back since; `totals` stays as it was paid. */
  refunds: InvoiceRefund[];
  totals: InvoiceTotals;
  /** While set, the invoice can't change or be paid another way. */
  pendingRequest: PendingPaymentRequest | null;
  /** What the payer is asked for, once the visit is billed. */
  claim: InvoiceClaim | null;
  /** The patient's share, put on the claim at the desk instead of paid. */
  billedToPayer: number;
  /** The desk sent the balance to the patient's app at the end of the visit. */
  sentToPatientAt: string | null;
  /** The patient is paying it in the app now, until then. */
  payingInApp: string | null;
}

export interface PaymentRequestState {
  id: string;
  invoiceId: string;
  status: PaymentRequestStatus;
  expiresAt: string;
  paymentId: string | null;
  /** Declined or failed: why, in the wallet's words. */
  failureReason: string | null;
}

export interface Claim {
  id: string;
  number: number;
  invoiceId: string;
  invoiceNumber: number;
  payer: Exclude<PatientPayer, "self_pay">;
  amount: number;
  approvedAmount: number | null;
  status: ClaimStatus;
  payerReference: string | null;
  createdAt: string;
  updatedAt: string;
  visitAt: string;
  practitionerFullName: string;
  patientFullName: string;
  patientMrn: string;
  history: Array<{ status: ClaimStatus; note: string | null; createdAt: string }>;
}

export interface SettleResult {
  paymentId: string | null;
  /** The doctor had finished: the visit is over. */
  completed: boolean;
  /** Left for the patient to pay in the app. */
  sentToPatient: boolean;
  invoice: Invoice;
}

const base = (clinicId: string) => `/clinics/${clinicId}`;
const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body !== undefined && { body: JSON.stringify(body) }),
});

export async function getBillingSettings(clinicId: string): Promise<BillingSettings> {
  const res = await authedFetch(`${base(clinicId)}/billing/settings`);
  return parseJsonOrThrow(res, "Load the price list");
}

export async function addBillableService(clinicId: string, input: BillableServiceInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/services`, send("POST", input));
  await parseJsonOrThrow(res, "Add a service");
}

export async function updateBillableService(
  clinicId: string,
  serviceId: string,
  input: BillableServiceInput,
): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/services/${serviceId}`, send("PUT", input));
  await parseJsonOrThrow(res, "Change a service");
}

export async function deleteBillableService(clinicId: string, serviceId: string): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/services/${serviceId}`, send("DELETE"));
  await parseJsonOrThrow(res, "Remove a service");
}

export async function addDiscountPreset(clinicId: string, input: DiscountPresetInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/discounts`, send("POST", input));
  await parseJsonOrThrow(res, "Add a discount");
}

export async function deleteDiscountPreset(clinicId: string, discountId: string): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/discounts/${discountId}`, send("DELETE"));
  await parseJsonOrThrow(res, "Remove a discount");
}

export async function savePayerCoverRules(clinicId: string, input: PayerCoverRulesInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/cover-rules`, send("PUT", input));
  await parseJsonOrThrow(res, "Save payer cover");
}

export async function getBillingDesk(clinicId: string): Promise<BillingDesk> {
  const res = await authedFetch(`${base(clinicId)}/billing/desk`);
  return parseJsonOrThrow(res, "Load billing");
}

/**
 * What each patient who chose to pay in advance still owes, by appointment.
 * Empty if it can't be read: the queue works without it.
 */
export async function getAdvancesDue(clinicId: string): Promise<Record<string, number>> {
  try {
    const { toCollect } = await getBillingDesk(clinicId);
    return Object.fromEntries(
      toCollect.filter((v) => v.visitStage !== "billing").map((v) => [v.appointmentId, v.totals.balance]),
    );
  } catch {
    return {};
  }
}

/** The visit's invoice, opened on first look. */
export async function openInvoice(clinicId: string, appointmentId: string): Promise<Invoice> {
  const res = await authedFetch(`${base(clinicId)}/appointments/${appointmentId}/invoice`, send("POST"));
  return parseJsonOrThrow(res, "Open the invoice");
}

export async function getInvoice(clinicId: string, invoiceId: string): Promise<Invoice> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}`);
  return parseJsonOrThrow(res, "Load the invoice");
}

/** Emails a payment's receipt to the patient; resolves with the masked address. */
/** Gives back all or part of a payment, once the visit is over. */
export async function refundPayment(
  clinicId: string,
  invoiceId: string,
  paymentId: string,
  input: RefundPaymentInput,
): Promise<void> {
  const res = await authedFetch(
    `${base(clinicId)}/invoices/${invoiceId}/payments/${paymentId}/refund`,
    send("POST", input),
  );
  await parseJsonOrThrow(res, "Refund the payment");
}

export async function sendReceipt(
  clinicId: string,
  invoiceId: string,
  paymentId: string,
): Promise<{ sentTo: string }> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}/payments/${paymentId}/send`, {
    method: "POST",
  });
  return parseJsonOrThrow(res, "Send the receipt");
}

export async function updateInvoice(clinicId: string, invoiceId: string, input: UpdateInvoiceInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}`, send("PUT", input));
  await parseJsonOrThrow(res, "Change the invoice");
}

export async function addInvoiceItem(clinicId: string, invoiceId: string, serviceId: string): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}/items`, send("POST", { serviceId }));
  await parseJsonOrThrow(res, "Add to the invoice");
}

export async function removeInvoiceItem(clinicId: string, invoiceId: string, itemId: string): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}/items/${itemId}`, send("DELETE"));
  await parseJsonOrThrow(res, "Remove from the invoice");
}

export async function settleInvoice(
  clinicId: string,
  invoiceId: string,
  input: SettleInvoiceInput,
): Promise<SettleResult> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}/settle`, send("POST", input));
  return parseJsonOrThrow(res, "Take payment");
}

/** Sends a JazzCash / Easypaisa request to the patient's phone. */
export async function requestWalletPayment(
  clinicId: string,
  invoiceId: string,
  input: PaymentRequestInput,
): Promise<PaymentRequestState> {
  const res = await authedFetch(`${base(clinicId)}/invoices/${invoiceId}/payment-requests`, send("POST", input));
  return parseJsonOrThrow(res, "Send the payment request");
}

export async function getPaymentRequest(clinicId: string, requestId: string): Promise<PaymentRequestState> {
  const res = await authedFetch(`${base(clinicId)}/payment-requests/${requestId}`, { cache: "no-store" });
  return parseJsonOrThrow(res, "Check the payment request");
}

export async function cancelPaymentRequest(clinicId: string, requestId: string): Promise<PaymentRequestState> {
  const res = await authedFetch(`${base(clinicId)}/payment-requests/${requestId}/cancel`, send("POST"));
  return parseJsonOrThrow(res, "Cancel the payment request");
}

export async function listClaims(clinicId: string): Promise<Claim[]> {
  const res = await authedFetch(`${base(clinicId)}/claims`);
  return parseJsonOrThrow(res, "Load claims");
}

export async function updateClaim(clinicId: string, claimId: string, input: UpdateClaimInput): Promise<Claim> {
  const res = await authedFetch(`${base(clinicId)}/claims/${claimId}`, send("PUT", input));
  return parseJsonOrThrow(res, "Update the claim");
}

export interface DayCloseRecord {
  /** YYYY-MM-DD in Pakistan. */
  date: string;
  openingFloat: number;
  cashPayments: number;
  cashRefunds: number;
  expectedCash: number;
  countedCash: number;
  note: string | null;
  closedAt: string;
  closedByName: string | null;
}

export interface DayClose {
  date: string;
  isToday: boolean;
  byMethod: Record<PaymentMethod, number>;
  collected: number;
  /** Paid by patients in the app: CareConnect pays it out; not in `collected`. */
  paidOnline: number;
  /** Given back at the desk, by any method; not taken off `collected`. */
  refunded: number;
  /** Given back through the app that day (0073): not from the drawer. */
  refundedOnline: number;
  /** Put on payers' claims: owed, not collected. */
  claimed: number;
  openingFloat: number;
  cashPayments: number;
  cashRefunds: number;
  expectedCash: number;
  seen: number;
  noShows: number;
  stillToPay: number;
  /** Wallet requests patients haven't answered: the day can't close yet. */
  waitingRequests: number;
  close: DayCloseRecord | null;
  history: DayCloseRecord[];
  /** Past days with payments that were never closed. */
  notClosed: string[];
}

export async function saveBillingDetails(clinicId: string, input: BillingDetailsInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/billing/details`, send("PUT", input));
  await parseJsonOrThrow(res, "Save the billing details");
}

/** Today, unless a date (YYYY-MM-DD) is given. */
export async function getDayClose(clinicId: string, date?: string): Promise<DayClose> {
  const res = await authedFetch(`${base(clinicId)}/day-close${date ? `?date=${encodeURIComponent(date)}` : ""}`);
  return parseJsonOrThrow(res, "Load the day close");
}

export async function closeDay(clinicId: string, input: CloseDayInput): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/day-close`, send("POST", input));
  await parseJsonOrThrow(res, "Close the day");
}

export async function reopenDay(clinicId: string, date: string): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/day-close/reopen`, send("POST", { date }));
  await parseJsonOrThrow(res, "Reopen the day");
}
