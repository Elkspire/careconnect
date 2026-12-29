import { z } from "zod";
import {
  SCHEDULED_EMAIL_MAX_BODY,
  SCHEDULED_EMAIL_MAX_RECIPIENTS,
  SCHEDULED_EMAIL_MAX_SUBJECT,
  SCHEDULED_SMS_MAX_BODY,
} from "@careconnect/shared-types";

/**
 * A clinic's email to its patients. `body` may say {name}: each patient's
 * own name goes there. No `sendAt` means now.
 */
export const scheduledEmailSchema = z
  .object({
  subject: z.string().trim().min(1).max(SCHEDULED_EMAIL_MAX_SUBJECT),
  body: z.string().trim().min(1).max(SCHEDULED_EMAIL_MAX_BODY),
  patientIds: z
    .array(z.string().uuid())
    .min(1)
    .max(SCHEDULED_EMAIL_MAX_RECIPIENTS)
    .refine((ids) => new Set(ids).size === ids.length, "Each patient once"),
  sendAt: z.string().datetime({ offset: true }).optional(),
    /** Also by SMS, to those with a mobile number who allow it; then it must be short. */
    alsoSms: z.boolean().default(false),
  })
  .refine((v) => !v.alsoSms || v.body.length <= SCHEDULED_SMS_MAX_BODY, {
    message: `Keep it under ${SCHEDULED_SMS_MAX_BODY} characters to send it as SMS too`,
    path: ["body"],
  });
export type ScheduledEmailInput = z.infer<typeof scheduledEmailSchema>;

/** Finding patients to write to: a name, phone or MRN. */
export const emailRecipientQuerySchema = z.object({
  q: z.string().trim().min(2).max(60),
});
export type EmailRecipientQuery = z.infer<typeof emailRecipientQuerySchema>;
