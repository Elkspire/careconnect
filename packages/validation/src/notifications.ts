import { z } from "zod";

/** Shape of the browser's PushSubscription.toJSON() output. */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});
export type PushSubscribeInput = z.infer<typeof pushSubscribeSchema>;

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url(),
});
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;

/** Expo push tokens look like "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]". */
export const expoPushRegisterSchema = z.object({
  token: z.string().min(1),
});
export type ExpoPushRegisterInput = z.infer<typeof expoPushRegisterSchema>;

export const expoPushUnregisterSchema = z.object({
  token: z.string().min(1),
});
export type ExpoPushUnregisterInput = z.infer<typeof expoPushUnregisterSchema>;

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");

/**
 * What a patient wants messages about, and how. Bookings, changes and
 * cancellations always reach them, so one of the channels stays on.
 */
export const notificationPreferencesSchema = z
  .object({
    appointmentReminders: z.boolean(),
    medicineReminders: z.boolean(),
    labResults: z.boolean(),
    sms: z.boolean(),
    whatsapp: z.boolean(),
    email: z.boolean(),
    /** Their own quiet hours, clinic-local; both or neither. */
    quietStart: clockTime.nullable(),
    quietEnd: clockTime.nullable(),
  })
  .refine((p) => p.sms || p.whatsapp || p.email, {
    message: "Keep at least one of SMS, WhatsApp and email on",
    path: ["email"],
  })
  .refine((p) => (p.quietStart === null) === (p.quietEnd === null) && (p.quietStart === null || p.quietStart !== p.quietEnd), {
    message: "Quiet hours need a start and a different end",
    path: ["quietEnd"],
  });
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  appointmentReminders: true,
  medicineReminders: true,
  labResults: true,
  sms: true,
  whatsapp: true,
  email: true,
  quietStart: null,
  quietEnd: null,
};
