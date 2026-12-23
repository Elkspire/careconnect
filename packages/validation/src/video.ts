import { z } from "zod";
import { VIDEO_SIGNAL_KIND } from "@careconnect/shared-types";

/** Room for an offer's SDP (a few kB) with plenty to spare. */
const MAX_SIGNAL_BYTES = 32 * 1024;

/** A setup message the video sandbox passes from one browser to the other. */
export const videoSignalSchema = z.object({
  kind: z.enum(VIDEO_SIGNAL_KIND),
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
