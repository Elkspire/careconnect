import type {
  OnlinePaymentMethod,
  PatientPayer,
  PaymentMethod,
  PaymentRequestStatus,
} from "@careconnect/shared-types";
import type { PayBillsInput, PrepayVisitInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface BillTotals {
  subtotal: number;
  /** What the payer (Sehat Card, an insurer) pays. */
  cover: number;
  discount: number;
  total: number;
  paid: number;
  /** Still to pay. */
  balance: number;
}

/** One visit's bill, as the patient sees it. */
export interface Bill {
  appointmentId: string;
  invoiceId: string | null;
  /** INV-number, once the desk has opened it. */
  number: number | null;
  familyMemberId: string | null;
  personName: string;
  clinicName: string;
  practitionerName: string;
  visitAt: string;
  /** The visit is going on now. */
  inClinic: boolean;
  /** The desk sent it to the app at the end of the visit. */
  sentAt: string | null;
  payer: PatientPayer;
  items: { description: string; isVisitFee: boolean; price: number; cover: number }[];
  discountName: string | null;
  totals: BillTotals;
  /** A payment on it is already waiting: the desk's wallet request, or one in the app. */
  waiting: "at_desk" | "in_app" | null;
  canUseSehatCard: boolean;
}

export interface PaidRow {
  paymentId: string;
  receiptNumber: number;
  amount: number;
  method: PaymentMethod;
  /** Paid in the app, not at the desk. */
  online: boolean;
  receivedAt: string;
  refunded: number;
  clinicName: string;
  personName: string;
  familyMemberId: string | null;
}

export interface OnlinePaymentState {
  id: string;
  status: PaymentRequestStatus;
  method: OnlinePaymentMethod;
  amount: number;
  expiresAt: string;
  failureReason: string | null;
  cardLast4: string | null;
  /** In the sandbox: the test page's reference. */
  sandboxRef: string | null;
  bills: { appointmentId: string; amount: number }[];
  /** A real provider's card page; the sandbox's is ours. */
  redirectUrl?: string | null;
  /** Set when it pays for a visit as it's booked. */
  appointmentId?: string | null;
  /** "due" or "refunded" when it goes back to the patient. */
  refundStatus?: string | null;
}

/** The pay page for a visit whose doctor asks for payment at booking. */
export interface Prepayment {
  id: string;
  status: string;
  paymentDueAt: string | null;
  fee: number;
  visitType: string;
  scheduledStart: string;
  practitionerFullName: string;
  clinicName: string;
  personName: string;
  onlineAvailable: boolean;
  /** The latest attempt, if any. */
  payment: OnlinePaymentState | null;
}

/** Null if it isn't theirs. */
export async function getPrepayment(appointmentId: string): Promise<Prepayment | null> {
  const res = await authedFetch(`/patients/me/appointments/${encodeURIComponent(appointmentId)}/prepayment`);
  if (res.status === 404 || res.status === 400) return null;
  return parseJsonOrThrow(res, "Get prepayment");
}

export async function prepayVisit(appointmentId: string, input: PrepayVisitInput): Promise<OnlinePaymentState> {
  const res = await authedFetch(`/patients/me/appointments/${encodeURIComponent(appointmentId)}/prepayment`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Pay for visit");
}

export interface MyBills {
  total: number;
  /** Only those with something to pay, the account holder first. */
  people: {
    familyMemberId: string | null;
    name: string;
    relationship: string | null;
    total: number;
    bills: Bill[];
  }[];
  paid: PaidRow[];
  /** A payment still waiting on the patient. */
  pending: OnlinePaymentState | null;
  sehatCardAvailable: boolean;
  onlineAvailable: boolean;
}

export async function getMyBills(): Promise<MyBills> {
  return parseJsonOrThrow(await authedFetch("/patients/me/bills"), "List bills");
}

export async function payBills(input: PayBillsInput): Promise<OnlinePaymentState> {
  const res = await authedFetch("/patients/me/bills/payments", { method: "POST", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Pay bills");
}

/** Null if it isn't theirs. */
export async function getBillPayment(paymentId: string): Promise<OnlinePaymentState | null> {
  const res = await authedFetch(`/patients/me/bills/payments/${encodeURIComponent(paymentId)}`);
  if (res.status === 404 || res.status === 400) return null;
  return parseJsonOrThrow(res, "Get payment");
}

export async function cancelBillPayment(paymentId: string): Promise<OnlinePaymentState> {
  const res = await authedFetch(`/patients/me/bills/payments/${encodeURIComponent(paymentId)}/cancel`, {
    method: "POST",
  });
  return parseJsonOrThrow(res, "Cancel payment");
}

export interface SehatCardResult {
  /** Rupees Sehat Card now pays. */
  covered: number;
  /** Left for the patient. */
  balance: number;
  reference: string;
}

export async function applySehatCard(appointmentId: string): Promise<SehatCardResult> {
  const res = await authedFetch(`/patients/me/bills/${encodeURIComponent(appointmentId)}/sehat-card`, {
    method: "POST",
  });
  return parseJsonOrThrow(res, "Use Sehat Card");
}
