import { z } from "zod";
import { PATIENT_PAYER, PAYMENT_METHOD, SERVICE_CATEGORY } from "@careconnect/shared-types";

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
 * and the visit is simply closed.
 */
export const settleInvoiceSchema = z
  .object({
    amount: rupees,
    method: z.enum(PAYMENT_METHOD).optional(),
    cashReceived: rupees.optional(),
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
  });
export type SettleInvoiceInput = z.infer<typeof settleInvoiceSchema>;
