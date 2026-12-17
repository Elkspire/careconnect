import { eq, inArray } from 'drizzle-orm';
import {
  alertRules,
  appointments,
  auditLog,
  clinics,
  clinicStaff,
  medicationDoses,
  medications,
  organisationSettings,
  patientAssignments,
  patients,
  practicePatients,
  vitalAlerts,
  vitals,
} from '../src/common/database/schema';
import { toClinicDateString } from '../src/modules/booking/availability';
import {
  createClinicWithOwner,
  createPatient,
  createPractitioner,
  createTestApp,
  freeVisitWindow,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const C = `/clinics/${SEED.clinicId}`;
const DAY = 24 * 60 * 60 * 1000;
const day = (daysAgo: number) =>
  toClinicDateString(new Date(Date.now() - daysAgo * DAY));

interface Alert {
  id: string;
  patientId: string;
  readings: unknown[];
  ruleHits: Array<{ kind: string }>;
  acknowledgedByName: string | null;
  acknowledgeNote: string | null;
}

/** The practice's own alert rules, and acknowledging what they raise (0062). */
describe('Alert rules (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let junior: TestUser;
  let organisationId: string;
  const visits: string[] = [];

  const as = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    token = tokens.doctor(),
  ) => t.http()[method](`${C}${path}`).auth(token, { type: 'bearer' });
  const addRule = async (rule: object) =>
    (
      (await as('post', '/alert-rules').send({ rule }).expect(201)).body as {
        id: string;
      }
    ).id;
  const saveVitals = (i: number, body: object) =>
    as('put', `/appointments/${visits[i]}/vitals`).send(body).expect(200);
  const list = async (path = '/vital-alerts', token?: string) =>
    ((await as('get', path, token).expect(200)).body as Alert[]).filter(
      (a) => a.patientId === patient.id,
    );
  const clear = async () => {
    await t.db.delete(vitalAlerts).where(eq(vitalAlerts.patientId, patient.id));
    await t.db.delete(vitals).where(inArray(vitals.appointmentId, visits));
    await t.db
      .delete(alertRules)
      .where(eq(alertRules.organisationId, organisationId));
  };
  /** When a saved check was taken. */
  const takenDaysAgo = (i: number, days: number) =>
    t.db
      .update(vitals)
      .set({ createdAt: new Date(Date.now() - days * DAY) })
      .where(eq(vitals.appointmentId, visits[i]!));

  beforeAll(async () => {
    t = await createTestApp();
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = branch!.organisationId;
    patient = await createPatient(t, 'Rule Patient');
    await t.db
      .update(patients)
      .set({ dob: '1960-01-01' })
      .where(eq(patients.id, patient.id));
    junior = await createPractitioner(t, 'Dr Junior Rules');
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: junior.id,
      role: 'junior_doctor',
      status: 'active',
    });
    for (const ago of [9, 6, 3]) {
      const [row] = await t.db
        .insert(appointments)
        .values({
          clinicId: SEED.clinicId,
          practitionerId: SEED.doctorId,
          patientId: patient.id,
          subjectType: 'self',
          ...(await freeVisitWindow(t, new Date(Date.now() - ago * DAY))),
          status: 'completed',
        })
        .returning();
      visits.push(row!.id);
    }
  });
  beforeEach(clear);

  afterAll(async () => {
    await clear();
    await t.db
      .delete(organisationSettings)
      .where(eq(organisationSettings.organisationId, organisationId));
    await t.db.delete(medications).where(eq(medications.patientId, patient.id));
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(practicePatients)
      .where(eq(practicePatients.patientId, patient.id));
    await t.db
      .delete(patientAssignments)
      .where(eq(patientAssignments.juniorDoctorUserId, junior.id));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, junior.id));
    await t.close();
  });

  const BP = {
    kind: 'reading',
    measure: 'systolic',
    direction: 'above',
    threshold: 160,
    checks: 2,
    adultsOnly: true,
  };

  it('are the owner’s to change, checked, and audited', async () => {
    const id = await addRule(BP);
    await as('post', '/alert-rules')
      .send({ rule: { ...BP, threshold: 900 } })
      .expect(400);
    await as('post', '/alert-rules')
      .send({ rule: { kind: 'missed_doses', days: 1 } })
      .expect(400);
    await as('put', `/alert-rules/${id}`)
      .send({ rule: { kind: 'weight_gain', threshold: 2, days: 7 } })
      .expect(200);
    expect((await as('get', '/alert-rules').expect(200)).body).toEqual({
      outsideRange: true,
      rules: [
        {
          id,
          enabled: true,
          rule: { kind: 'weight_gain', threshold: 2, days: 7 },
        },
      ],
    });
    for (const token of [junior.token, tokens.receptionist()]) {
      await as('get', '/alert-rules', token).expect(403);
      await as('delete', `/alert-rules/${id}`, token).expect(403);
    }
    // Another practice's owner can't reach it.
    const other = await createClinicWithOwner(t);
    await t
      .http()
      .delete(`/clinics/${other.clinicId}/alert-rules/${id}`)
      .auth(other.owner.token, { type: 'bearer' })
      .expect(404);
    await as('delete', `/alert-rules/${id}`).expect(200);
    const rows = await t.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.resourceId, id));
    expect(rows.map((r) => r.action).sort()).toEqual([
      'create',
      'delete',
      'update',
    ]);
  });

  it('a reading rule waits for enough checks in a row', async () => {
    await addRule(BP);
    await saveVitals(0, { systolicMmhg: 170 });
    expect((await list())[0]!.ruleHits).toEqual([]);
    await saveVitals(1, { systolicMmhg: 172 });
    expect((await list())[0]!.ruleHits).toEqual([
      {
        kind: 'reading',
        measure: 'systolic',
        value: 172,
        direction: 'above',
        threshold: 160,
        checks: 2,
      },
    ]);
    // Correcting the older check looks only at those before it.
    await saveVitals(0, { systolicMmhg: 171 });
    expect((await list()).filter((a) => a.ruleHits.length > 0)).toHaveLength(1);
  });

  it('weight gain alerts on its own, and goes when corrected', async () => {
    await addRule({ kind: 'weight_gain', threshold: 2, days: 7 });
    await saveVitals(0, { weightKg: 70 });
    await takenDaysAgo(0, 20);
    await saveVitals(1, { weightKg: 71.4 });
    await takenDaysAgo(1, 3);
    expect(await list()).toEqual([]);
    await saveVitals(2, { weightKg: 73.5 });
    expect(await list()).toMatchObject([
      {
        readings: [],
        ruleHits: [
          {
            kind: 'weight_gain',
            value: 73.5,
            gain: 2.1,
            threshold: 2,
            days: 7,
          },
        ],
      },
    ]);
    await saveVitals(2, { weightKg: 72.5 });
    expect(await list()).toEqual([]);
  });

  it('the built-in alert can be switched off, leaving the rules', async () => {
    await addRule({
      ...BP,
      measure: 'spo2',
      direction: 'below',
      threshold: 90,
      checks: 1,
    });
    await as('put', '/alert-rules/defaults')
      .send({ outsideRange: false })
      .expect(200);
    try {
      await saveVitals(0, { spo2Percent: 93 });
      expect(await list()).toEqual([]);
      await saveVitals(0, { spo2Percent: 88 });
      expect(await list()).toMatchObject([
        { readings: [], ruleHits: [{ value: 88 }] },
      ]);
    } finally {
      await as('put', '/alert-rules/defaults')
        .send({ outsideRange: true })
        .expect(200);
    }
  });

  it('keeps who acknowledged it and what they did', async () => {
    await saveVitals(0, { spo2Percent: 88 });
    const [alert] = await list();
    await as('post', `/vital-alerts/${alert!.id}/acknowledge`)
      .send({ note: 'x'.repeat(501) })
      .expect(400);
    await as('post', `/vital-alerts/${alert!.id}/acknowledge`)
      .send({ note: ' Given oxygen, sent to A&E ' })
      .expect(201);
    expect(await list()).toEqual([]);
    expect(await list('/vital-alerts/acknowledged')).toMatchObject([
      {
        id: alert!.id,
        acknowledgeNote: 'Given oxygen, sent to A&E',
        acknowledgedByName: expect.stringContaining('Ayesha') as string,
      },
    ]);
    await as('get', '/vital-alerts/acknowledged', tokens.receptionist()).expect(
      403,
    );
  });

  it('alerts when doses stop being checked off, once for each spell', async () => {
    await addRule({ kind: 'missed_doses', days: 3 });
    const [medicine, notChecked] = await t.db
      .insert(medications)
      .values(
        ['Furosemide', 'Aspirin'].map((drugName) => ({
          organisationId,
          branchId: SEED.clinicId,
          patientId: patient.id,
          drugName,
          frequency: 'daily' as const,
          timesPerDay: 1,
          startDate: day(drugName === 'Aspirin' ? 2 : 10),
        })),
      )
      .returning();
    process.env.CRON_SECRET = 'missed-doses-test';
    const run = async () =>
      (
        (
          await t
            .http()
            .get('/internal/cron/missed-doses')
            .auth('missed-doses-test', { type: 'bearer' })
            .expect(200)
        ).body as { alerts: number }
      ).alerts;
    // They've never checked a dose off: nothing to go by.
    await run();
    expect(await list()).toEqual([]);

    await t.db
      .insert(medicationDoses)
      .values({ medicationId: medicine!.id, dueOn: day(4), slot: 1 });
    expect(await run()).toBe(1);
    const [alert] = await list();
    expect(alert).toMatchObject({
      readings: [],
      ruleHits: [
        {
          kind: 'missed_doses',
          drugName: 'Furosemide',
          days: 3,
          since: day(3),
        },
      ],
    });
    expect(await run()).toBe(0);
    expect(await list()).toHaveLength(1);
    expect(notChecked!.drugName).toBe('Aspirin');

    // A junior doctor: only once the patient is assigned to them.
    expect(await list('/vital-alerts', junior.token)).toEqual([]);
    await as(
      'post',
      `/vital-alerts/${alert!.id}/acknowledge`,
      junior.token,
    ).expect(404);
    await t.db.insert(patientAssignments).values({
      clinicId: SEED.clinicId,
      juniorDoctorUserId: junior.id,
      patientId: patient.id,
    });
    expect(await list('/vital-alerts', junior.token)).toHaveLength(1);
    await as(
      'post',
      `/vital-alerts/${alert!.id}/acknowledge`,
      junior.token,
    ).expect(201);
    // Acknowledged: the same spell doesn't come back tomorrow.
    expect(await run()).toBe(0);
    expect(await list()).toEqual([]);
  });
});
