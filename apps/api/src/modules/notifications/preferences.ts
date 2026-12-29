import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
} from '@careconnect/validation';
import type { ChannelAdapter } from './channels/channel-adapter.interface';
import type { TemplateKey } from './templates';

type Category = 'appointmentReminders' | 'medicineReminders' | 'labResults';

/**
 * Messages to patients that follow their preferences. A category can be
 * switched off; `null` (bookings, changes, cancellations) can't, but still
 * goes only to the channels they kept on. Anything not here is to staff, or
 * was sent by hand on a channel the desk chose, and goes as it always did.
 */
const PATIENT_TEMPLATES: Partial<Record<TemplateKey, Category | null>> = {
  appointment_booked: null,
  appointment_requested: null,
  appointment_request_declined: null,
  appointment_rescheduled: null,
  appointment_cancelled_by_clinic: null,
  appointment_cancelled_by_patient: null,
  appointment_no_show: null,
  waitlist_slot_available: null,
  bill_sent: null,
  payment_refunded: null,
  // The clinic writing to them: can't be switched off, but goes only by
  // email if they kept email on (or have no mobile), and waits for quiet hours.
  clinic_email: null,
  chat_reply: null,
  chat_declined: null,
  appointment_reminder_24h: 'appointmentReminders',
  appointment_reminder_2h: 'appointmentReminders',
  // A reminder about the visit too: off with the other appointment reminders.
  pre_visit_form_24h: 'appointmentReminders',
  pre_visit_form_2h: 'appointmentReminders',
  refill_due: 'medicineReminders',
  refill_last_day: 'medicineReminders',
  lab_report_ready: 'labResults',
};

/** Too costly to sleep through: a visit moved or called off may be this morning's. */
const THROUGH_QUIET_HOURS: TemplateKey[] = [
  'appointment_cancelled_by_clinic',
  'appointment_rescheduled',
];

export const followsPreferences = (template: TemplateKey) =>
  template in PATIENT_TEMPLATES;

export const heldByOwnQuietHours = (template: TemplateKey) =>
  followsPreferences(template) && !THROUGH_QUIET_HOURS.includes(template);

/**
 * Whether a message goes out on a channel. The in-app list always keeps it;
 * push is switched on and off on each device. With no mobile number, email
 * stays on whatever was chosen, or nothing would reach them.
 */
export function wantsChannel(
  prefs: NotificationPreferences,
  template: TemplateKey,
  channel: ChannelAdapter['channel'],
  hasPhone: boolean,
): boolean {
  if (channel === 'in_app') return true;
  const category = PATIENT_TEMPLATES[template];
  if (category && !prefs[category]) return false;
  if (channel === 'push') return true;
  if (channel === 'email') return prefs.email || !hasPhone;
  return prefs[channel];
}

/** A stored row (times as "22:00:00"), or everything on. */
export function preferencesFrom(
  row: NotificationPreferences | undefined,
): NotificationPreferences {
  if (!row) return DEFAULT_NOTIFICATION_PREFERENCES;
  return {
    appointmentReminders: row.appointmentReminders,
    medicineReminders: row.medicineReminders,
    labResults: row.labResults,
    sms: row.sms,
    whatsapp: row.whatsapp,
    email: row.email,
    quietStart: row.quietStart?.slice(0, 5) ?? null,
    quietEnd: row.quietEnd?.slice(0, 5) ?? null,
  };
}
