import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinics,
  familyMembers,
  labReports,
  medications,
  medicationSupplies,
  notificationLog,
  patients,
  practicePatients,
} from '../src/common/database/schema';
import { toClinicDateString } from '../src/modules/booking/availability';
import {
  createPatient,
  createTestApp,
  freeVisitWindow,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const C = `/clinics/${SEED.clinicId}`;
const DAY = 24 * 60 * 60 * 1000;
const day = (ago: number) =>
  toClinicDateString(new Date(Date.now() - ago * DAY));
const clock = (offsetMs: number) =>
  new Date(Date.now() + offsetMs + 5 * 60 * 60 * 1000)
    .toISOString()
    .slice(11, 16);

interface Report {
  id: string;
  forName: string;
  familyMemberId: string | null;
  status: string;
  outsideCount: number;
  resultCount: number;
  note: string | null;
  addedByName: string | null;
  results: Array<{ name: string; flag: string | null; unit: string | null }>;
}
interface Medicine {
  id: string;
  supply: { unitsLeft: number; status: string; daysLeft: number } | null;
}

const LIPIDS = {
  testName: 'Lipid profile',
  labName: 'Test Lab',
  reportedOn: day(1),
  note: 'Slightly raised. We will talk about it on your next visit.',
  results: [
    {
      section: 'Lipids',
      analyte: 'ldl',
      name: 'LDL cholesterol',
      value: '142',
      unit: 'mg/dL',
      refHigh: 100,
    },
    { analyte: 'hdl', name: 'HDL cholesterol', value: '48', refLow: 40 },
  ],
};

/** Lab reports, medicine supply and refill reminders, the emergency contact, and message preferences. */
describe('Patient care at home (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let other: TestUser;
  let child: string;
  let organisationId: string;
  const previousSecret = process.env.CRON_SECRET;

  const as = (
    user: TestUser,
    method: 'get' | 'put' | 'post' | 'delete',
    path: string,
  ) => t.http()[method](path).auth(user.token, { type: 'bearer' });
  const staff = (
    method: 'get' | 'put' | 'post' | 'delete',
    path: string,
    token = tokens.doctor(),
  ) =>
    t.http()[method](`${C}/patients/${path}`).auth(token, { type: 'bearer' });
  const messages = (eventType: string) =>
    t.db
      .select()
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, patient.id),
          eq(notificationLog.eventType, eventType),
        ),
      );
  const forget = () =>
    t.db
      .delete(notificationLog)
      .where(eq(notificationLog.recipientUserId, patient.id));

  beforeAll(async () => {
    process.env.CRON_SECRET = 'refill-test';
    t = await createTestApp();
    patient = await createPatient(t, 'Home Care Patient');
    other = await createPatient(t, 'Home Care Other');
    const [member] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Home Care Child',
        relationship: 'son',
      })
      .returning();
    child = member!.id;
    const [clinic] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = clinic!.organisationId;
    for (const familyMemberId of [null, child]) {
      await t.db.insert(appointments).values({
        clinicId: SEED.clinicId,
        practitionerId: SEED.doctorId,
        patientId: patient.id,
        subjectType: familyMemberId ? 'family_member' : 'self',
        familyMemberId,
        ...(await freeVisitWindow(t, new Date(Date.now() - 60 * DAY))),
        status: 'completed',
      });
    }
  });

  afterAll(async () => {
    const people = [patient.id, other.id];
    await t.db.delete(labReports).where(inArray(labReports.patientId, people));
    await t.db
      .delete(medications)
      .where(inArray(medications.patientId, people));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, people));
    await t.db
      .delete(practicePatients)
      .where(inArray(practicePatients.patientId, people));
    await t.close();
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  });

  describe('lab reports', () => {
    let reportId: string;

    it('are typed in by the clinic and read by the patient, flagged against the lab’s own range', async () => {
      reportId = (
        (
          await staff('post', `${patient.id}/lab-reports`)
            .send(LIPIDS)
            .expect(201)
        ).body as Report
      ).id;

      const mine = (
        await as(patient, 'get', '/patients/me/lab-reports').expect(200)
      ).body as Report[];
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        id: reportId,
        status: 'review',
        resultCount: 2,
        outsideCount: 1,
        forName: 'Home Care Patient',
      });
      // The list doesn't carry the values.
      expect(mine[0]).not.toHaveProperty('results');

      const report = (
        await as(patient, 'get', `/patients/me/lab-reports/${reportId}`).expect(
          200,
        )
      ).body as Report;
      expect(report.results.map((r) => [r.name, r.flag])).toEqual([
        ['LDL cholesterol', 'high'],
        ['HDL cholesterol', 'normal'],
      ]);
      expect(report.note).toBe(LIPIDS.note);
      expect(report.addedByName).toBeTruthy();
    });

    it('tell the patient, with no result in the message', async () => {
      const sent = await messages('lab.report_ready');
      expect(sent.map((r) => r.channel)).toContain('in_app');
      for (const row of sent) {
        expect(row.message).not.toMatch(/LDL|142|Lipid/i);
      }
    });

    it('are nobody else’s to read', async () => {
      await as(other, 'get', `/patients/me/lab-reports/${reportId}`).expect(
        404,
      );
      expect(
        (await as(other, 'get', '/patients/me/lab-reports').expect(200)).body,
      ).toEqual([]);
      // Not someone this clinic has seen.
      await staff('get', `${other.id}/lab-reports`).expect(404);
      await staff(
        'get',
        `${patient.id}/lab-reports`,
        tokens.receptionist(),
      ).expect(403);
      await staff('get', `${patient.id}/lab-reports`, patient.token).expect(
        403,
      );
    });

    it('stay with the family member they are about', async () => {
      const path = `${patient.id}/family/${child}/lab-reports`;
      const { id } = (await staff('post', path).send(LIPIDS).expect(201))
        .body as Report;
      const mine = (await as(patient, 'get', '/patients/me/lab-reports'))
        .body as Report[];
      expect(mine.find((r) => r.id === id)).toMatchObject({
        familyMemberId: child,
        forName: 'Home Care Child',
      });
      const own = (await staff('get', `${patient.id}/lab-reports`).expect(200))
        .body as Report[];
      expect(own.map((r) => r.id)).toEqual([reportId]);
      // Not reachable through the parent's record.
      await staff('delete', `${patient.id}/lab-reports/${id}`).expect(404);
      await staff('delete', `${path}/${id}`).expect(200);
    });

    it('can be put right: saving again replaces every result', async () => {
      await staff('put', `${patient.id}/lab-reports/${reportId}`)
        .send({
          ...LIPIDS,
          results: [
            { name: 'Hepatitis B', value: 'Positive', refText: 'Negative' },
          ],
        })
        .expect(200);
      const get = async () =>
        (await as(patient, 'get', `/patients/me/lab-reports/${reportId}`))
          .body as Report;
      // A word can't be compared: it isn't called normal.
      expect(await get()).toMatchObject({
        status: 'unknown',
        results: [{ name: 'Hepatitis B', flag: null }],
      });
      await staff('put', `${patient.id}/lab-reports/${reportId}`)
        .send({
          ...LIPIDS,
          results: [{ name: 'Hepatitis B', value: 'Positive', abnormal: true }],
        })
        .expect(200);
      expect(await get()).toMatchObject({
        status: 'review',
        results: [{ flag: 'abnormal' }],
      });
    });

    it.each([
      ['no results', { results: [] }],
      ['a date to come', { reportedOn: day(-2) }],
      [
        'a range upside down',
        { results: [{ name: 'X', value: '1', refLow: 9, refHigh: 3 }] },
      ],
    ])('refuse %s', (_name, change) =>
      staff('post', `${patient.id}/lab-reports`)
        .send({ ...LIPIDS, ...change })
        .expect(400),
    );

    it('are on the audit trail', async () => {
      const rows = await t.db
        .select({
          action: auditLog.action,
          resourceType: auditLog.resourceType,
          resourceId: auditLog.resourceId,
        })
        .from(auditLog)
        .where(eq(auditLog.patientId, patient.id));
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            action: 'create',
            resourceType: 'lab_report',
            resourceId: reportId,
          },
          expect.objectContaining({
            action: 'view',
            resourceType: 'lab_reports',
          }),
          expect.objectContaining({
            action: 'delete',
            resourceType: 'lab_report',
          }),
        ]),
      );
    });
  });

  describe('medicine supply', () => {
    let medicine: string;
    let asNeeded: string;
    const supply = async () =>
      (
        (await as(patient, 'get', '/patients/me/medications/today').expect(200))
          .body as Medicine[]
      ).find((m) => m.id === medicine)!.supply;
    const count = (unitsLeft: number, id = medicine, user = patient) =>
      as(user, 'put', `/patients/me/medications/${id}/supply`).send({
        unitsLeft,
        unitsPerDose: 1,
      });
    const remind = () =>
      t
        .http()
        .get('/internal/cron/refill-reminders')
        .auth('refill-test', { type: 'bearer' })
        .expect(200);

    beforeAll(async () => {
      const add = async (frequency: 'daily' | 'as_needed') => {
        const [row] = await t.db
          .insert(medications)
          .values({
            organisationId,
            branchId: SEED.clinicId,
            patientId: patient.id,
            drugName: 'Atorvastatin',
            frequency,
            timesPerDay: frequency === 'daily' ? 2 : null,
            startDate: day(10),
          })
          .returning();
        return row!.id;
      };
      medicine = await add('daily');
      asNeeded = await add('as_needed');
    });

    it('is counted by the patient, and goes down as doses are taken', async () => {
      expect(await supply()).toBeNull();
      await count(30).expect(204);
      expect(await supply()).toMatchObject({ unitsLeft: 30, status: 'ok' });
      await as(patient, 'post', `/patients/me/medications/${medicine}/doses`)
        .send({ slot: 1 })
        .expect(204);
      expect(await supply()).toMatchObject({ unitsLeft: 29 });
    });

    it('is only for their own, and not for medicines taken as needed', async () => {
      await count(5, medicine, other).expect(404);
      await count(5, asNeeded).expect(400);
      await count(-1).expect(400);
      await count(1.3).expect(400);
    });

    it('sends one reminder when it runs low, and another only after a new count', async () => {
      await remind();
      expect(await messages('medicine.refill_due')).toHaveLength(0);

      await count(6).expect(204);
      expect(await supply()).toMatchObject({ status: 'low' });
      await remind();
      const sent = await messages('medicine.refill_due');
      expect(sent.map((r) => r.channel)).toContain('in_app');
      expect(sent[0]!.message).not.toContain('Atorvastatin');
      await remind();
      expect(await messages('medicine.refill_due')).toHaveLength(sent.length);

      await count(4).expect(204);
      await remind();
      expect(await messages('medicine.refill_due')).toHaveLength(
        sent.length * 2,
      );
    });

    it('stops once the medicine is stopped, or the count is removed', async () => {
      await count(1).expect(204);
      await forget();
      await t.db
        .update(medications)
        .set({ stoppedAt: new Date() })
        .where(eq(medications.id, medicine));
      await remind();
      expect(await messages('medicine.refill_due')).toHaveLength(0);
      await t.db
        .update(medications)
        .set({ stoppedAt: null })
        .where(eq(medications.id, medicine));
      await as(
        patient,
        'delete',
        `/patients/me/medications/${medicine}/supply`,
      ).expect(204);
      expect(await supply()).toBeNull();
      expect(
        await t.db
          .select()
          .from(medicationSupplies)
          .where(eq(medicationSupplies.medicationId, medicine)),
      ).toEqual([]);
    });
  });

  describe('notification preferences', () => {
    const ON = {
      appointmentReminders: true,
      medicineReminders: true,
      labResults: true,
      sms: true,
      whatsapp: true,
      email: true,
      quietStart: null,
      quietEnd: null,
    };
    const save = (change: object) =>
      as(patient, 'put', '/notifications/preferences').send({
        ...ON,
        ...change,
      });
    const addReport = async () => {
      await forget();
      await staff('post', `${patient.id}/lab-reports`).send(LIPIDS).expect(201);
      return messages('lab.report_ready');
    };

    it('start with everything on, and are each person’s own', async () => {
      const get = async (user: TestUser) =>
        (await as(user, 'get', '/notifications/preferences').expect(200))
          .body as unknown;
      expect(await get(patient)).toEqual(ON);
      const mine = {
        ...ON,
        whatsapp: false,
        quietStart: '22:00',
        quietEnd: '07:00',
      };
      expect((await save(mine).expect(200)).body).toEqual(mine);
      expect(await get(patient)).toEqual(mine);
      expect(await get(other)).toEqual(ON);
    });

    it.each([
      ['every channel off', { sms: false, whatsapp: false, email: false }],
      ['half of the quiet hours', { quietStart: '22:00' }],
      [
        'quiet hours with no length',
        { quietStart: '22:00', quietEnd: '22:00' },
      ],
    ])('refuse %s', (_name, change) => save(change).expect(400));

    it('keep a switched-off kind to the app, and drop a switched-off channel', async () => {
      await save({ labResults: false }).expect(200);
      expect((await addReport()).map((r) => r.channel)).toEqual(['in_app']);
      await save({ whatsapp: false }).expect(200);
      const channels = (await addReport()).map((r) => r.channel);
      expect(channels).toContain('sms');
      expect(channels).not.toContain('whatsapp');
    });

    it('hold messages through their own quiet hours', async () => {
      await save({
        quietStart: clock(-60 * 60_000),
        quietEnd: clock(60 * 60_000),
      }).expect(200);
      const held = await addReport();
      expect(held.length).toBeGreaterThan(0);
      expect(held.every((r) => r.status === 'queued' && r.sendAfter)).toBe(
        true,
      );
    });
  });

  it('keeps an emergency contact, until it is taken off', async () => {
    const put = (user: TestUser, contact: unknown) =>
      as(user, 'put', '/patients/me/emergency-contact').send({ contact });
    const profile = async () =>
      (await as(patient, 'get', '/patients/me').expect(200)).body as Record<
        string,
        unknown
      >;
    await put(patient, { name: 'Sana', phone: '+923001112222' }).expect(204);
    expect(await profile()).toMatchObject({
      emergencyContactName: 'Sana',
      emergencyContactPhone: '+923001112222',
    });
    await put(patient, { name: 'Sana', phone: '123' }).expect(400);
    await put(patient, { name: 'Sana' }).expect(400);
    await put(patient, null).expect(204);
    expect(await profile()).toMatchObject({ emergencyContactName: null });
    const [row] = await t.db
      .select({ phone: patients.emergencyContactPhone })
      .from(patients)
      .where(eq(patients.id, patient.id));
    expect(row!.phone).toBeNull();
  });
});
