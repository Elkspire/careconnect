import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  familyMembers,
  patients,
  practicePatients,
} from '../src/common/database/schema';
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

interface Alert {
  id: string;
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  readings: Array<{ measure: string; value: number; flag: string }>;
  doctorName: string | null;
  recordedByName: string | null;
}

/**
 * High-acuity alerts (0052): vitals out of the patient's targets or the
 * usual ranges raise one on the Today page, and the patient's acuity goes
 * to high. Saving vitals also signals the open record (0051).
 *
 * The record signal needs the local Realtime service, as live-queue does.
 */
describe('Vital alerts (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let child: string;
  let visit: string;
  let childVisit: string;

  const as = (
    method: 'get' | 'post' | 'put',
    path: string,
    token = tokens.doctor(),
  ) => t.http()[method](`${C}${path}`).auth(token, { type: 'bearer' });
  const saveVitals = (appointmentId: string, body: object) =>
    as('put', `/appointments/${appointmentId}/vitals`).send(body).expect(200);
  const alerts = async () =>
    (await as('get', '/vital-alerts').expect(200)).body as Alert[];
  const alertFor = async (familyMemberId: string | null = null) =>
    (await alerts()).find(
      (a) => a.patientId === patient.id && a.familyMemberId === familyMemberId,
    );
  const acuity = async () => {
    const [row] = await t.db
      .select({ acuity: practicePatients.acuity })
      .from(practicePatients)
      .where(
        and(
          eq(practicePatients.patientId, patient.id),
          isNull(practicePatients.familyMemberId),
        ),
      );
    return row?.acuity ?? null;
  };

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Alert Patient');
    // An adult, so the usual adult ranges apply.
    await t.db
      .update(patients)
      .set({ dob: '1968-03-04' })
      .where(eq(patients.id, patient.id));
    const [member] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Alert Child',
        relationship: 'daughter',
        dob: '2019-06-01',
      })
      .returning();
    child = member!.id;
    const ids: string[] = [];
    for (const familyMemberId of [null, child]) {
      const [row] = await t.db
        .insert(appointments)
        .values({
          clinicId: SEED.clinicId,
          practitionerId: SEED.doctorId,
          patientId: patient.id,
          subjectType: familyMemberId ? 'family_member' : 'self',
          familyMemberId,
          ...(await freeVisitWindow(t, new Date(Date.now() - 3 * DAY))),
          status: 'completed',
        })
        .returning();
      ids.push(row!.id);
    }
    [visit, childVisit] = ids as [string, string];
  });

  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, [patient.id]));
    await t.db
      .delete(practicePatients)
      .where(eq(practicePatients.patientId, patient.id));
    await t.close();
  });

  it('raises none for readings in range', async () => {
    await saveVitals(visit, {
      systolicMmhg: 122,
      diastolicMmhg: 78,
      spo2Percent: 97,
    });
    expect(await alertFor()).toBeUndefined();
    expect(await acuity()).toBeNull();
  });

  it('raises one for a reading out of range, and makes the patient high acuity', async () => {
    await saveVitals(visit, { spo2Percent: 89 });
    expect(await alertFor()).toMatchObject({
      fullName: 'Alert Patient',
      readings: [{ measure: 'spo2', value: 89, flag: 'low' }],
      doctorName: expect.stringContaining('Ayesha') as string,
      recordedByName: expect.stringContaining('Ayesha') as string,
    });
    expect(await acuity()).toBe('high');
  });

  it('goes again when the reading is corrected', async () => {
    await saveVitals(visit, { spo2Percent: 97 });
    expect(await alertFor()).toBeUndefined();
    // Acuity is only ever lowered by staff.
    expect(await acuity()).toBe('high');
  });

  it("judges by the patient's own targets", async () => {
    await as('put', `/patients/${patient.id}/vital-targets`)
      .send({ systolic: { low: null, high: 115 } })
      .expect(200);
    await saveVitals(visit, { systolicMmhg: 122 });
    expect((await alertFor())!.readings).toEqual([
      { measure: 'systolic', value: 122, flag: 'high' },
    ]);
  });

  it('is acknowledged once, and leaves the list', async () => {
    const { id } = (await alertFor())!;
    await as('post', `/vital-alerts/${id}/acknowledge`).expect(201);
    expect(await alertFor()).toBeUndefined();
    await as('post', `/vital-alerts/${id}/acknowledge`).expect(404);
    // Saved again with the same readings: still acknowledged.
    await saveVitals(visit, { systolicMmhg: 122 });
    expect(await alertFor()).toBeUndefined();
    // Out of range in a new way: open again.
    await saveVitals(visit, { systolicMmhg: 160 });
    expect((await alertFor())!.readings).toEqual([
      { measure: 'systolic', value: 160, flag: 'high' },
    ]);
  });

  it("flags a child's fever, but not adult ranges", async () => {
    await saveVitals(childVisit, { pulseBpm: 120, systolicMmhg: 100 });
    expect(await alertFor(child)).toBeUndefined();
    await saveVitals(childVisit, { temperatureF: 101.2 });
    expect((await alertFor(child))!.readings).toEqual([
      { measure: 'temperature', value: 101.2, flag: 'high' },
    ]);
  });

  it('is for clinical staff, and audited', async () => {
    await as('get', '/vital-alerts', tokens.receptionist()).expect(403);
    const { id } = (await alertFor(child))!;
    await as(
      'post',
      `/vital-alerts/${id}/acknowledge`,
      tokens.receptionist(),
    ).expect(403);
    await as('post', `/vital-alerts/${id}/acknowledge`).expect(201);
    const rows = await t.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'vital_alert'),
          eq(auditLog.patientId, patient.id),
        ),
      );
    expect(rows.map((r) => r.action)).toContain('update');
  });

  it("signals the person's open record", async () => {
    const [row] = await t.db.execute<{ now: string }>(
      sql`select now()::text as now`,
    );
    await saveVitals(visit, { pulseBpm: 72 });
    const sent = await t.db.execute<{ topic: string }>(sql`
      select topic from realtime.messages
      where topic like ${`record:${SEED.clinicId}:${patient.id}%`}
        and inserted_at >= ${row!.now}::timestamptz
    `);
    expect([...sent].map((m) => m.topic)).toContain(
      `record:${SEED.clinicId}:${patient.id}`,
    );
  });
});
