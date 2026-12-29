import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  clinics,
  familyMembers,
  medications,
  notificationLog,
  preVisitForms,
} from '../src/common/database/schema';
import { DAY_MS, startOfClinicDay } from '../src/modules/booking/availability';
import { RefillReminderService } from '../src/modules/medications/refill-reminder.service';
import { PreVisitFormReminderService } from '../src/modules/notifications/pre-visit-form-reminder.service';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  daysAhead,
  SEED,
  type TestApp,
  type TestUser,
} from './support/app';

const HOUR = 60 * 60 * 1000;

/** "HH:mm" in clinic time (UTC+5), `offsetMs` from now. */
const clinicClock = (offsetMs: number) =>
  new Date(Date.now() + offsetMs + 5 * HOUR).toISOString().slice(11, 16);

/**
 * The pre-visit form reminders (24h and 2h before a visit without one) and
 * the refill reminders ("running low", then "runs out tomorrow").
 */
describe('Pre-visit form and refill reminders (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let doctor: TestUser;
  let clinicId: string;
  const visits: string[] = [];

  /** The in-app copy of what was sent (every channel gets the same text). */
  const sent = (appointmentId: string, eventType: string) =>
    t.db
      .select({
        message: notificationLog.message,
        status: notificationLog.status,
      })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.relatedAppointmentId, appointmentId),
          eq(notificationLog.eventType, eventType),
          eq(notificationLog.channel, 'in_app'),
        ),
      );

  /** A booked visit with the throwaway clinic's doctor, 20 minutes long. */
  const visit = async (start: Date, familyMemberId?: string) => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: doctor.id,
        clinicId,
        scheduledStart: start,
        scheduledEnd: new Date(start.getTime() + 20 * 60_000),
        ...(familyMemberId && {
          subjectType: 'family_member' as const,
          familyMemberId,
        }),
      })
      .returning({ id: appointments.id });
    visits.push(row!.id);
    return row!.id;
  };

  // The reminders link to the web app; CI sets no WEB_ORIGIN of its own.
  const webOrigin = process.env.WEB_ORIGIN;

  beforeAll(async () => {
    process.env.WEB_ORIGIN = 'https://web.test';
    t = await createTestApp();
    patient = await createPatient(t, 'Reminder Patient');
    ({ owner: doctor, clinicId } = await createClinicWithOwner(t));
  });

  afterAll(async () => {
    if (webOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = webOrigin;
    // The held 2h reminder: not left for the release job to send later.
    await t.db
      .delete(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, patient.id),
          eq(notificationLog.status, 'queued'),
        ),
      );
    if (visits.length > 0) {
      await t.db.delete(appointments).where(inArray(appointments.id, visits));
    }
    await t.db
      .delete(familyMembers)
      .where(eq(familyMembers.patientId, patient.id));
    await t.db.delete(medications).where(eq(medications.patientId, patient.id));
    await t.close();
  });

  describe('pre-visit form', () => {
    const forms = () => t.get(PreVisitFormReminderService);

    it('reminds the day before, once, and not for a visit whose form is in', async () => {
      // Midday tomorrow in Pakistan.
      const tomorrow = new Date(
        startOfClinicDay(new Date(Date.now() + DAY_MS)).getTime() + 12 * HOUR,
      );
      const own = await visit(tomorrow);
      const [ayaan] = await t.db
        .insert(familyMembers)
        .values({
          patientId: patient.id,
          fullName: 'Ayaan Reminder',
          relationship: 'child',
        })
        .returning({ id: familyMembers.id });
      const theirs = await visit(
        new Date(tomorrow.getTime() + HOUR),
        ayaan!.id,
      );
      const done = await visit(new Date(tomorrow.getTime() + 2 * HOUR));
      await t.db.insert(preVisitForms).values({
        appointmentId: done,
        symptoms: ['cough'],
        seenBefore: false,
      });

      await forms().sendDayBefore();

      const [mine] = await sent(own, 'pre_visit_form.reminder.24h');
      expect(mine!.message).toContain(
        'Please fill in the pre-visit form for your appointment with Dr Other Clinic tomorrow',
      );
      expect(mine!.message).toContain(`/patient/appointments/${own}/form`);
      const [family] = await sent(theirs, 'pre_visit_form.reminder.24h');
      expect(family!.message).toContain("for Ayaan Reminder's appointment");
      expect(await sent(done, 'pre_visit_form.reminder.24h')).toEqual([]);

      // The next run doesn't send it again.
      await forms().sendDayBefore();
      expect(await sent(own, 'pre_visit_form.reminder.24h')).toHaveLength(1);
    });

    it('reminds two hours before, unless quiet hours would hold it past the visit', async () => {
      const soon = await visit(new Date(Date.now() + HOUR));
      // Quiet from an hour ago until three hours from now: held, it would
      // come after the visit started, so it's dropped.
      await t.db
        .update(clinics)
        .set({
          quietStart: clinicClock(-HOUR),
          quietEnd: clinicClock(3 * HOUR),
        })
        .where(eq(clinics.id, clinicId));
      await forms().sendTwoHoursBefore();
      expect(await sent(soon, 'pre_visit_form.reminder.2h')).toEqual([]);

      // Quiet hours over before the visit: held until then.
      await t.db
        .update(clinics)
        .set({
          quietStart: clinicClock(-HOUR),
          quietEnd: clinicClock(30 * 60_000),
        })
        .where(eq(clinics.id, clinicId));
      await forms().sendTwoHoursBefore();
      const [held] = await sent(soon, 'pre_visit_form.reminder.2h');
      expect(held!.status).toBe('queued');

      await t.db
        .update(clinics)
        .set({ quietStart: null, quietEnd: null })
        .where(eq(clinics.id, clinicId));
      const later = await visit(new Date(Date.now() + 90 * 60_000));
      await forms().sendTwoHoursBefore();
      const [now] = await sent(later, 'pre_visit_form.reminder.2h');
      expect(now!.status).toBe('sent');
      expect(now!.message).toContain(
        'Your appointment with Dr Other Clinic is at',
      );
      expect(now!.message).toContain('fill in the pre-visit form');
    });
  });

  describe('refills', () => {
    const refills = () => t.get(RefillReminderService);
    const received = (eventType: string) =>
      t.db
        .select({ message: notificationLog.message })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.recipientUserId, patient.id),
            eq(notificationLog.eventType, eventType),
            eq(notificationLog.channel, 'in_app'),
          ),
        );
    const count = (medicationId: string, unitsLeft: number) =>
      t
        .http()
        .put(`/patients/me/medications/${medicationId}/supply`)
        .auth(patient.token, { type: 'bearer' })
        .send({ unitsLeft, unitsPerDose: 1 })
        .expect(204);

    it('says what runs out tomorrow, with what else is low, in one message', async () => {
      const [branch] = await t.db
        .select({ organisationId: clinics.organisationId })
        .from(clinics)
        .where(eq(clinics.id, SEED.clinicId));
      const [lastDay, low] = await t.db
        .insert(medications)
        .values(
          ['Amlodipine 5 mg', 'Metformin 500 mg'].map((drugName) => ({
            organisationId: branch!.organisationId,
            branchId: SEED.clinicId,
            patientId: patient.id,
            drugName,
            frequency: 'daily' as const,
            timesPerDay: 1,
            startDate: daysAhead(-3),
          })),
        )
        .returning({ id: medications.id });
      // Once a day: 1 left covers today only; 3 cover three days.
      await count(lastDay!.id, 1);
      await count(low!.id, 3);

      await refills().sendDue();
      const [message] = await received('medicine.refill_last_day');
      expect(message!.message).toContain(
        "A medicine runs out tomorrow. Refill today so you don't miss a dose. Another is running low.",
      );
      expect(await received('medicine.refill_due')).toEqual([]);

      // Told once per count.
      await refills().sendDue();
      expect(await received('medicine.refill_last_day')).toHaveLength(1);
      expect(await received('medicine.refill_due')).toEqual([]);

      // Counted again (the same 1 left): it can come again, without the
      // other one, which was already told it's low.
      await count(lastDay!.id, 1);
      await refills().sendDue();
      const again = await received('medicine.refill_last_day');
      expect(again).toHaveLength(2);
      expect(again.map((m) => m.message)).toContainEqual(
        expect.not.stringContaining('Another'),
      );
    });

    it('sends "running low" first when there are days to go', async () => {
      const [branch] = await t.db
        .select({ organisationId: clinics.organisationId })
        .from(clinics)
        .where(eq(clinics.id, SEED.clinicId));
      const [med] = await t.db
        .insert(medications)
        .values({
          organisationId: branch!.organisationId,
          branchId: SEED.clinicId,
          patientId: patient.id,
          drugName: 'Atorvastatin 10 mg',
          frequency: 'daily',
          timesPerDay: 1,
          startDate: daysAhead(-3),
        })
        .returning({ id: medications.id });
      await count(med!.id, 4);
      const before = (await received('medicine.refill_last_day')).length;

      await refills().sendDue();
      const [low] = await received('medicine.refill_due');
      expect(low!.message).toContain('A medicine is running low');
      expect(await received('medicine.refill_last_day')).toHaveLength(before);
    });
  });
});
