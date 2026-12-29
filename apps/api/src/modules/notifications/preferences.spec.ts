import {
  DEFAULT_NOTIFICATION_PREFERENCES as ALL_ON,
  type NotificationPreferences,
} from '@careconnect/validation';
import {
  heldByOwnQuietHours,
  preferencesFrom,
  wantsChannel,
} from './preferences';
import type { TemplateKey } from './templates';

const CHANNELS = ['sms', 'whatsapp', 'push', 'in_app', 'email'] as const;
const on = (
  template: TemplateKey,
  prefs: Partial<NotificationPreferences> = {},
  hasPhone = true,
) =>
  CHANNELS.filter((c) =>
    wantsChannel({ ...ALL_ON, ...prefs }, template, c, hasPhone),
  );

describe('notification preferences', () => {
  it('send everything everywhere until they are changed', () => {
    expect(preferencesFrom(undefined)).toEqual(ALL_ON);
    expect(on('appointment_reminder_24h')).toEqual([...CHANNELS]);
  });

  it('leave a switched-off kind in the app only', () => {
    expect(on('refill_due', { medicineReminders: false })).toEqual(['in_app']);
    expect(on('lab_report_ready', { labResults: false })).toEqual(['in_app']);
    expect(
      on('appointment_reminder_2h', { appointmentReminders: false }),
    ).toEqual(['in_app']);
  });

  it('treat the pre-visit form and last-day refill like their kind', () => {
    for (const template of [
      'pre_visit_form_24h',
      'pre_visit_form_2h',
    ] as const) {
      expect(on(template, { appointmentReminders: false })).toEqual(['in_app']);
      expect(on(template, { sms: false, whatsapp: false })).toEqual([
        'push',
        'in_app',
        'email',
      ]);
      expect(heldByOwnQuietHours(template)).toBe(true);
    }
    expect(on('refill_last_day', { medicineReminders: false })).toEqual([
      'in_app',
    ]);
    expect(heldByOwnQuietHours('refill_last_day')).toBe(true);
  });

  it('never switch off a cancellation, but use the channels they kept', () => {
    expect(
      on('appointment_cancelled_by_clinic', {
        appointmentReminders: false,
        sms: false,
        whatsapp: false,
      }),
    ).toEqual(['push', 'in_app', 'email']);
  });

  it('keep email on for someone with no mobile number', () => {
    expect(on('appointment_booked', { email: false }, false)).toContain(
      'email',
    );
    expect(on('appointment_booked', { email: false })).not.toContain('email');
  });

  it('own quiet hours hold reminders, not changes to a visit or staff messages', () => {
    expect(heldByOwnQuietHours('refill_due')).toBe(true);
    expect(heldByOwnQuietHours('appointment_booked')).toBe(true);
    expect(heldByOwnQuietHours('appointment_cancelled_by_clinic')).toBe(false);
    expect(heldByOwnQuietHours('appointment_rescheduled')).toBe(false);
    expect(heldByOwnQuietHours('task_assigned')).toBe(false);
  });
});
