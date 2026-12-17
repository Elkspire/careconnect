import { z } from "zod";

/** How a visit summary reaches the patient: their CareConnect account, or a link to their email or mobile. */
export const SUMMARY_CHANNEL = ["app", "email", "sms", "whatsapp"] as const;
export type SummaryChannel = (typeof SUMMARY_CHANNEL)[number];

export const MAX_ADVICE = 1000;

export const sendVisitSummarySchema = z.object({
  advice: z.string().trim().max(MAX_ADVICE).optional(),
  /** YYYY-MM-DD, today or later. */
  followUpOn: z.string().date().optional(),
  channels: z.array(z.enum(SUMMARY_CHANNEL)).min(1),
});
export type SendVisitSummaryInput = z.infer<typeof sendVisitSummarySchema>;

/** The link in the message, and the patient's year of birth if we know it: a wrong number shouldn't open it. */
export const openVisitSummarySchema = z.object({
  token: z.string().min(1).max(100),
  birthYear: z.number().int().min(1900).max(2100).optional(),
});
export type OpenVisitSummaryInput = z.infer<typeof openVisitSummarySchema>;

/** Which lines were on screen: saving a prescription gives every line a new id. */
const itemIds = z.array(z.string().uuid()).min(1).max(20);
export const cosignPrescriptionSchema = z.object({ itemIds });
export const returnPrescriptionSchema = z.object({
  itemIds,
  reason: z.string().trim().min(1).max(500),
});
export type ReturnPrescriptionInput = z.infer<typeof returnPrescriptionSchema>;
