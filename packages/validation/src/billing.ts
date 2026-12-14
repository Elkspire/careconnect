import { z } from "zod";
import {
  CLAIM_STATUS,
  PATIENT_PAYER,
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
