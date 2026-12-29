import { z } from "zod";
import {
  SCHEDULED_EMAIL_MAX_BODY,
  SCHEDULED_EMAIL_MAX_RECIPIENTS,
  SCHEDULED_EMAIL_MAX_SUBJECT,
} from "@careconnect/shared-types";

/**
 * A clinic's email to its patients. `body` may say {name}: each patient's
 * own name goes there. No `sendAt` means now.
 */
export const scheduledEmailSchema = z.object({
  subject: z.string().trim().min(1).max(SCHEDULED_EMAIL_MAX_SUBJECT),
  body: z.string().trim().min(1).max(SCHEDULED_EMAIL_MAX_BODY),
  patientIds: z
    .array(z.string().uuid())
    .min(1)
    .max(SCHEDULED_EMAIL_MAX_RECIPIENTS)
    .refine((ids) => new Set(ids).size === ids.length, "Each patient once"),
  sendAt: z.string().datetime({ offset: true }).optional(),
});
export type ScheduledEmailInput = z.infer<typeof scheduledEmailSchema>;

/** Finding patients to write to: a name, phone or MRN. */
export const emailRecipientQuerySchema = z.object({
  q: z.string().trim().min(2).max(60),
});
export type EmailRecipientQuery = z.infer<typeof emailRecipientQuerySchema>;
