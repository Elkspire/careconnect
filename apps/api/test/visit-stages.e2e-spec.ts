import { eq } from 'drizzle-orm';
import { appointments, familyMembers } from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  freeVisitWindow,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';
import {
  clinicDateTime,
  toClinicDateString,
} from '../src/modules/booking/availability';

const CLINIC = `/clinics/${SEED.clinicId}`;

interface TodayRow {
  appointmentId: string;
  status: string;
  visitStage: string | null;
  stageChangedAt: string | null;
  practitionerFullName: string;
  patientFullName: string;
}

/**
 * Visit stages (0043_visit_stages.sql): a checked-in patient moves through
 * waiting, vitals, ready, with the doctor and billing on the Today page's
 * queue board, and finishing at billing completes the visit.
 */
describe('Visit stages (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };
  let appointmentId: string;

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Visit Stage Patient');
    otherClinic = await createClinicWithOwner(t);
  });
  beforeEach(async () => {
    // listToday's day is the clinic's (PKT) one; noon is safely inside it.
    const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, noon)),
        status: 'booked',
      })
      .returning();
    appointmentId = row!.id;
  });
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(familyMembers)
      .where(eq(familyMembers.patientId, patient.id));
    await t.close();
  });

  const as = (token: string) => ({
    move: (stage: string, from?: string, clinic = CLINIC) =>
      t
        .http()
        .post(`${clinic}/appointments/${appointmentId}/stage`)
        .auth(token, { type: 'bearer' })
        .send({ stage, from }),
  });
  const desk = () => as(tokens.receptionist());
  /** No consultation fee: nothing to collect at Billing before finishing. */
  const makeFree = () =>
    t.db
      .update(appointments)
      .set({ fee: '0' })
      .where(eq(appointments.id, appointmentId));
  const checkIn = () =>
    t
      .http()
      .post(`${CLINIC}/check-in`)
      .auth(tokens.receptionist(), { type: 'bearer' })
      .send({ appointmentId })
      .expect(201);
  const today = async (): Promise<TodayRow | undefined> => {
    const res = await t
      .http()
      .get(`${CLINIC}/today`)
      .auth(tokens.receptionist(), { type: 'bearer' })
      .expect(200);
    return (res.body as TodayRow[]).find(
      (r) => r.appointmentId === appointmentId,
    );
  };

  it('starts a patient off waiting when they check in', async () => {
    expect((await today())?.visitStage).toBeNull();
    await checkIn();
    const row = await today();
    expect(row).toMatchObject({ status: 'checked_in', visitStage: 'waiting' });
    expect(row?.stageChangedAt).toBeTruthy();
    expect(row?.practitionerFullName).toBeTruthy();
  });

  it('moves through every stage, and finishing completes the visit', async () => {
    await checkIn();
    for (const [from, stage] of [
      ['waiting', 'vitals'],
      ['vitals', 'ready'],
      ['ready', 'with_doctor'],
      ['with_doctor', 'billing'],
    ]) {
      await desk().move(stage!, from).expect(201);
      expect((await today())?.visitStage).toBe(stage);
    }
    // Not while the visit still owes its fee: Billing takes it, and
    // finishes the visit as it does.
    const unpaid = await desk().move('done', 'billing').expect(409);
    expect(unpaid.body).toMatchObject({ code: 'unpaid' });
    expect((await today())?.visitStage).toBe('billing');
    await makeFree();
    await desk().move('done', 'billing').expect(201);
    // Still on today's board, under Done.
    expect(await today()).toMatchObject({
      status: 'completed',
      visitStage: null,
    });
  });

  it('can go back a step after a wrong click', async () => {
    await checkIn();
    await desk().move('with_doctor', 'waiting').expect(201);
    await desk().move('ready', 'with_doctor').expect(201);
    expect((await today())?.visitStage).toBe('ready');
  });

  it('leaves a patient where someone else has just put them', async () => {
    await checkIn();
    await desk().move('vitals', 'waiting').expect(201);
    // A second desk still showing them as waiting.
    const res = await desk().move('ready', 'waiting').expect(409);
    expect(res.body).toMatchObject({ code: 'stage_changed' });
    expect((await today())?.visitStage).toBe('vitals');
  });

  it('refuses a patient who is not checked in, or whose visit is over', async () => {
    const res = await desk().move('vitals').expect(409);
    expect(res.body).toMatchObject({ code: 'not_checked_in' });
    await checkIn();
    await makeFree();
    await desk().move('done').expect(201);
    await desk().move('waiting').expect(409);
  });

  it('takes the patient to Ready when their vitals are saved', async () => {
    await checkIn();
    await t
      .http()
      .put(`${CLINIC}/appointments/${appointmentId}/vitals`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .send({ systolicMmhg: 120, diastolicMmhg: 80 })
      .expect(200);
    expect((await today())?.visitStage).toBe('ready');
  });

  it("can't be moved from another clinic", async () => {
    await checkIn();
    await as(otherClinic.owner.token)
      .move('vitals', undefined, `/clinics/${otherClinic.clinicId}`)
      .expect(404);
    expect((await today())?.visitStage).toBe('waiting');
  });

  it('is for staff who run the schedule', async () => {
    await checkIn();
    await as(patient.token).move('vitals').expect(403);
  });

  it("shows a family member's visit under their own name", async () => {
    const [child] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Stage Child',
        relationship: 'child',
      })
      .returning();
    await t.db
      .update(appointments)
      .set({ familyMemberId: child!.id, subjectType: 'family_member' })
      .where(eq(appointments.id, appointmentId));
    expect(await today()).toMatchObject({ patientFullName: 'Stage Child' });
  });
});
