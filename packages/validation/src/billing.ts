import { z } from "zod";
import {
  CLAIM_STATUS,
  ONLINE_PAYMENT_METHOD,
  PATIENT_PAYER,
  PAYMENT_METHOD,
  SERVICE_CATEGORY,
  SETTLE_METHOD,
  WALLET_METHOD,
} from "@careconnect/shared-types";
import { normalizePhone } from "./auth";

/** Whole rupees; the most one line or payment can be. */
export const MAX_RUPEES = 10_000_000;

const rupees = z.coerce.number().int().min(0).max(MAX_RUPEES);

/** A service on the practice's price list. */
export const billableServiceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  category: z.enum(SERVICE_CATEGORY),
  price: rupees,
});
export type BillableServiceInput = z.infer<typeof billableServiceSchema>;

export const discountPresetSchema = z.object({
  name: z.string().trim().min(1).max(60),
  percent: z.coerce.number().int().min(1).max(100),
});
export type DiscountPresetInput = z.infer<typeof discountPresetSchema>;

/**
 * The whole cover table at once: every payer's share of each category it
 * covers. A pair left out isn't covered. Self-pay has nobody to cover it.
 */
export const payerCoverRulesSchema = z.object({
  rules: z
    .array(
      z.object({
        payer: z.enum(PATIENT_PAYER).exclude(["self_pay"]),
        category: z.enum(SERVICE_CATEGORY),
        percent: z.coerce.number().int().min(1).max(100),
      }),
    )
    .max(PATIENT_PAYER.length * SERVICE_CATEGORY.length)
    .refine(
      (rules) => new Set(rules.map((r) => `${r.payer}:${r.category}`)).size === rules.length,
      { message: "Each payer and category once" },
    ),
});
export type PayerCoverRulesInput = z.infer<typeof payerCoverRulesSchema>;

/** Who pays and which discount: what the desk can change on an open invoice. */
export const updateInvoiceSchema = z.object({
  payer: z.enum(PATIENT_PAYER),
  /** A preset's id, or null for no discount. */
  discountPresetId: z.string().uuid().nullable(),
});
export type UpdateInvoiceInput = z.infer<typeof updateInvoiceSchema>;

export const addInvoiceItemSchema = z.object({
  serviceId: z.string().uuid(),
});
export type AddInvoiceItemInput = z.infer<typeof addInvoiceItemSchema>;

/**
 * Takes the balance. `amount` is what the desk saw: if the invoice has
 * changed since, nothing is taken. Nothing left to pay: no method needed,
 * and the visit is simply closed. "claim" bills what's left to the payer
 * instead of the patient. Wallets go by request (paymentRequestSchema).
 */
export const settleInvoiceSchema = z
  .object({
    amount: rupees,
    method: z.enum(SETTLE_METHOD).optional(),
    cashReceived: rupees.optional(),
    /** The card machine's approval code. */
    reference: z.string().trim().min(1).max(40).optional(),
  })
  .refine((v) => v.amount === 0 || v.method !== undefined, {
    message: "Pick how the patient paid",
    path: ["method"],
  })
  .refine((v) => v.cashReceived === undefined || v.method === "cash", {
    message: "Cash received is for cash payments",
    path: ["cashReceived"],
  })
  .refine((v) => v.cashReceived === undefined || v.cashReceived >= v.amount, {
    message: "Less cash than the amount due",
    path: ["cashReceived"],
  })
  .refine((v) => v.reference === undefined || v.method === "card", {
    message: "An approval code is for card payments",
    path: ["reference"],
  });
export type SettleInvoiceInput = z.infer<typeof settleInvoiceSchema>;

/** A Pakistani mobile number, as typed, to +92…; wallets are mobile accounts. */
export const walletMobileSchema = z
  .string()
  .transform((v) => normalizePhone(v))
  .pipe(z.string().regex(/^\+923\d{9}$/, "A Pakistani mobile number, e.g. 0300 1234567"));

/** "Request to pay" sent to the patient's JazzCash or Easypaisa. */
export const paymentRequestSchema = z.object({
  method: z.enum(WALLET_METHOD),
  mobile: walletMobileSchema,
  /** The balance the desk saw. */
  amount: rupees.refine((n) => n > 0),
});
export type PaymentRequestInput = z.infer<typeof paymentRequestSchema>;

/** The sandbox's stand-in for the patient entering their wallet MPIN. */
export const sandboxApproveSchema = z.object({
  mpin: z.string().regex(/^\d{4,5}$/),
});
export type SandboxApproveInput = z.infer<typeof sandboxApproveSchema>;

/** The most bills one payment in the app can cover. */
export const MAX_BILLS_AT_ONCE = 20;

/**
 * A patient paying bills in the app: one, a family member's, or all of
 * them. Each amount is the balance they saw; if a bill has changed since,
 * nothing is taken. A wallet needs its mobile account; a card goes to the
 * payment provider's own page.
 */
export const payBillsSchema = z
  .object({
    method: z.enum(ONLINE_PAYMENT_METHOD),
    mobile: walletMobileSchema.optional(),
    bills: z
      .array(
        z.object({
          appointmentId: z.string().uuid(),
          amount: rupees.refine((n) => n > 0),
        }),
      )
      .min(1)
      .max(MAX_BILLS_AT_ONCE)
      .refine((bills) => new Set(bills.map((b) => b.appointmentId)).size === bills.length, {
        message: "A bill is listed twice",
      }),
  })
  .refine((v) => (v.method === "card") === (v.mobile === undefined), {
    message: "A wallet needs its mobile number; a card doesn't",
    path: ["mobile"],
  });
export type PayBillsInput = z.infer<typeof payBillsSchema>;

/** Paying for a visit as it's booked (its doctor asks for it first): the visit's fee. */
export const prepayVisitSchema = z
  .object({
    method: z.enum(ONLINE_PAYMENT_METHOD),
    mobile: walletMobileSchema.optional(),
  })
  .refine((v) => (v.method === "card") === (v.mobile === undefined), {
    message: "A wallet needs its mobile number; a card doesn't",
    path: ["mobile"],
  });
export type PrepayVisitInput = z.infer<typeof prepayVisitSchema>;

/**
 * The sandbox card page: stands in for the payment provider's own page, so
 * only its test cards are taken (see SANDBOX_CARDS in the API).
 */
export const sandboxCardSchema = z.object({
  number: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^\d{12,19}$/, "A card number")),
  expiry: z.string().trim().regex(/^(0[1-9]|1[0-2])\/\d{2}$/, "MM/YY"),
  cvc: z.string().trim().regex(/^\d{3,4}$/, "3 or 4 digits"),
  /** The bank's one-time code (3-D Secure). */
  otp: z.string().trim().regex(/^\d{6}$/, "6 digits"),
});
export type SandboxCardInput = z.infer<typeof sandboxCardSchema>;

/**
 * Moving a claim along. Approved and paid say how much the payer agreed
 * to; a query or a rejection says why.
 */
export const updateClaimSchema = z
  .object({
    status: z.enum(CLAIM_STATUS),
    approvedAmount: rupees.optional(),
    payerReference: z.string().trim().max(60).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((v) => !["approved", "paid"].includes(v.status) || v.approvedAmount !== undefined, {
    message: "Say how much the payer approved",
    path: ["approvedAmount"],
  })
  .refine((v) => !["query_raised", "rejected"].includes(v.status) || !!v.note, {
    message: "Say what the payer asked or why they refused",
    path: ["note"],
  });
export type UpdateClaimInput = z.infer<typeof updateClaimSchema>;

/**
 * An NTN as it's typed (spaces, with or without the dashes) to FBR's
 * 1234567-8, or an individual's CNIC as 12345-1234567-1. Blank clears it.
 */
export const ntnSchema = z
  .string()
  .transform((v) => {
    const raw = v.replace(/[\s-]/g, "").toUpperCase();
    if (raw === "") return null;
    return raw.length === 13
      ? `${raw.slice(0, 5)}-${raw.slice(5, 12)}-${raw.slice(12)}`
      : `${raw.slice(0, 7)}-${raw.slice(7)}`;
  })
  .pipe(
    z
      .string()
      .regex(/^([A-Z0-9]\d{6}-\d|\d{5}-\d{7}-\d)$/, "An NTN like 1234567-8, or a 13-digit CNIC")
      .nullable(),
  );

/** The owner's: the practice's NTN, and the branch's change for the day. */
export const billingDetailsSchema = z.object({
  ntn: ntnSchema,
  openingFloat: rupees,
});
export type BillingDetailsInput = z.infer<typeof billingDetailsSchema>;

/** A day in Pakistan that exists: 2026-02-30 doesn't. */
export const businessDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "No such day");

/**
 * Closes a day. `expectedCash` is what the desk saw: if a payment came in
 * since, nothing is closed.
 */
export const closeDaySchema = z.object({
  date: businessDateSchema,
  expectedCash: z.coerce.number().int().min(0),
  countedCash: z.coerce.number().int().min(0).max(1_000_000_000),
  note: z.string().trim().max(500).optional(),
});
export type CloseDayInput = z.infer<typeof closeDaySchema>;

/** Giving back all or part of one payment. */
export const refundPaymentSchema = z.object({
  amount: rupees.refine((n) => n > 0, "More than 0"),
  /** The way it was paid, or cash. */
  method: z.enum(PAYMENT_METHOD),
  reason: z.string().trim().min(1).max(200),
  /** The card machine's or the wallet's reference for it. */
  reference: z.string().trim().min(1).max(40).optional(),
});
export type RefundPaymentInput = z.infer<typeof refundPaymentSchema>;

export const reopenDaySchema = z.object({ date: businessDateSchema });
export type ReopenDayInput = z.infer<typeof reopenDaySchema>;

/**
 * A CareConnect admin putting an unmatched payment webhook on its payment,
 * by our reference: JC-/EP- (a desk's wallet request) or OP- (paid in the app).
 */
export const matchWebhookSchema = z.object({
  reference: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^(JC|EP|OP)-[0-9A-F]{16}$/, "A reference like OP-1A2B3C4D5E6F7A8B"),
});
export type MatchWebhookInput = z.infer<typeof matchWebhookSchema>;
