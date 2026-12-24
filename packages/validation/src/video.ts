import { z } from "zod";
import {
  CALL_RECORDING_MAX_SECONDS,
  CALL_RECORDING_MIME,
  VIDEO_CLIENT_SIGNAL_KIND,
} from "@careconnect/shared-types";
import { normalizePhone, phoneSchema } from "./auth";

/** Room for an offer's SDP (a few kB) with plenty to spare. */
const MAX_SIGNAL_BYTES = 32 * 1024;

/** Someone in a call: a user id, or guest:<uuid> for a caregiver. */
const callIdentity = z.string().min(1).max(64);

/**
 * A setup message the video sandbox passes along: to one person in the
 * call (`to`), or to everyone.
 */
export const videoSignalSchema = z.object({
  kind: z.enum(VIDEO_CLIENT_SIGNAL_KIND),
  to: callIdentity.optional(),
  payload: z
    .unknown()
    .optional()
    .refine((p) => p === undefined || JSON.stringify(p).length <= MAX_SIGNAL_BYTES, {
      message: "Too large",
    }),
});
export type VideoSignalInput = z.infer<typeof videoSignalSchema>;

/** Joining a visit's call; `renew` while in it (not put on the audit trail again). */
export const callSessionSchema = z.object({ renew: z.boolean().optional() });
export type CallSessionInput = z.infer<typeof callSessionSchema>;

/** The other side's messages after this side's own "hello". */
export const videoSignalsQuerySchema = z.object({
  after: z.coerce.number().int().min(0),
});

/** Texting a caregiver a link into the call. */
export const inviteCallGuestSchema = z.object({
  fullName: z.string().trim().min(2).max(80),
  phone: z.string().transform(normalizePhone).pipe(phoneSchema),
});
export type InviteCallGuestInput = z.infer<typeof inviteCallGuestSchema>;

/** A caregiver joining by their link (no sign-in); `renew` while in the call. */
export const guestCallSessionSchema = z.object({
  token: z.string().min(16).max(64),
  renew: z.boolean().optional(),
});
export type GuestCallSessionInput = z.infer<typeof guestCallSessionSchema>;

/** The doctor asking to record: who is in the call besides them, to be asked. */
export const askRecordingSchema = z.object({
  participants: z.array(callIdentity).min(1).max(4),
});
export type AskRecordingInput = z.infer<typeof askRecordingSchema>;

/** The patient's or a caregiver's answer. */
export const recordingConsentSchema = z.object({ allow: z.boolean() });
export type RecordingConsentInput = z.infer<typeof recordingConsentSchema>;

/** Where the doctor's browser uploads the recording, and in what format. */
export const recordingUploadSchema = z.object({ mimeType: z.enum(CALL_RECORDING_MIME) });
export type RecordingUploadInput = z.infer<typeof recordingUploadSchema>;

/** The upload is done. */
export const finishRecordingSchema = z.object({
  durationSeconds: z.number().int().min(0).max(CALL_RECORDING_MAX_SECONDS),
});
export type FinishRecordingInput = z.infer<typeof finishRecordingSchema>;
