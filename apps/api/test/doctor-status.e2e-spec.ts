import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  notificationLog,
  practitionerClinic,
} from '../src/common/database/schema';
import {
  clinicDateTime,
  toClinicDateString,
} from '../src/modules/booking/availability';
import {
  createPatient,
  createTestApp,
  freeVisitWindow,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const DOCTOR = `${CLINIC}/doctors/${SEED.doctorId}`;

interface DoctorRow {
  practitionerId: string;
  status: string;
  minutes: number | null;
  stillToSee: number;
  delayNotifiedMinutes: number | null;
}

/**
 * The doctors' status on Today (0045_doctor_status.sql): available, in
 * consult, prayer break, running late, and emailing patients about a delay.
 */
describe('Doctor status and delay emails (e2e)', () => {
  let t: TestApp;
  let first: TestUser;
  let second: TestUser;
  let made: string[] = [];

  const thisDoctor = and(
    eq(practitionerClinic.practitionerId, SEED.doctorId),
    eq(practitionerClinic.clinicId, SEED.clinicId),
  );
  const reset = () =>
    t.db
      .update(practitionerClinic)
      .set({
        status: 'available',
        statusMinutes: null,
        statusChangedAt: null,
        delayNotifiedAt: null,
        delayNotifiedMinutes: null,
      })
      .where(thisDoctor);

  beforeAll(async () => {
    t = await createTestApp();
    first = await createPatient(t, 'Delay First');
    second = await createPatient(t, 'Delay Second');
    await reset();
  });
  afterEach(async () => {
    await releaseAppointments(t, [first.id, second.id]);
    if (made.length > 0) {
      await t.db.delete(appointments).where(inArray(appointments.id, made));
    }
    made = [];
    await reset();
  });
  afterAll(() => t.close());

  /** A booking on the clinic's today (Karachi), near `hour` there. */
  const book = async (patient: TestUser, hour: number) => {
    const around = clinicDateTime(
      toClinicDateString(new Date()),
      `${String(hour).padStart(2, '0')}:00`,
    );
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, around)),
        status: 'booked',
      })
      .returning();
    made.push(row!.id);
    return row!.id;
  };
  const as = tokens.receptionist;
  const setStatus = (body: Record<string, unknown>) =>
    t.http().post(`${DOCTOR}/status`).auth(as(), { type: 'bearer' }).send(body);
  const notify = (minutes: number) =>
    t
      .http()
      .post(`${DOCTOR}/notify-delay`)
      .auth(as(), { type: 'bearer' })
      .send({ minutes });
  const doctor = async () => {
    const res = await t
      .http()
      .get(`${CLINIC}/doctors/status`)
      .auth(as(), { type: 'bearer' })
      .expect(200);
    return (res.body as DoctorRow[]).find(
      (d) => d.practitionerId === SEED.doctorId,
    );
  };
  const move = (id: string, stage: string) =>
    t
      .http()
      .post(`${CLINIC}/appointments/${id}/stage`)
      .auth(as(), { type: 'bearer' })
      .send({ stage })
      .expect(201);

  it('lists the branch doctors, available to start with', async () => {
    await book(first, 12);
    const row = await doctor();
    expect(row).toMatchObject({ status: 'available', minutes: null });
    expect(row!.stillToSee).toBeGreaterThanOrEqual(1);
  });

  it('sets running late (with minutes) and a prayer break, then back', async () => {
    await setStatus({ status: 'running_late' }).expect(400);
    await setStatus({ status: 'running_late', minutes: 20 }).expect(201);
    expect(await doctor()).toMatchObject({
      status: 'running_late',
      minutes: 20,
    });

    await setStatus({ status: 'prayer_break', minutes: 15 }).expect(201);
    expect(await doctor()).toMatchObject({
      status: 'prayer_break',
      minutes: 15,
    });

    // Minutes mean nothing once available.
    await setStatus({ status: 'available', minutes: 30 }).expect(201);
    expect(await doctor()).toMatchObject({
      status: 'available',
      minutes: null,
    });
  });

  it('refuses a doctor who does not practise at the branch', async () => {
    await t
      .http()
      .post(`${CLINIC}/doctors/${randomUUID()}/status`)
      .auth(as(), { type: 'bearer' })
      .send({ status: 'available' })
      .expect(404);
  });

  it('starts each day available, whatever was set the day before', async () => {
    await setStatus({ status: 'running_late', minutes: 40 }).expect(201);
    await t.db
      .update(practitionerClinic)
      .set({ statusChangedAt: new Date(Date.now() - 36 * 3600_000) })
      .where(thisDoctor);
    expect(await doctor()).toMatchObject({
      status: 'available',
      minutes: null,
    });
  });

  it('follows the board: calling a patient in, and the last one out', async () => {
    // Anyone already with this doctor (the demo queue) keeps them in a
    // consult: park them for the test.
    const parked = await t.db
      .update(appointments)
      .set({ visitStage: 'ready' })
      .where(
        and(
          eq(appointments.practitionerId, SEED.doctorId),
          eq(appointments.clinicId, SEED.clinicId),
          eq(appointments.visitStage, 'with_doctor'),
        ),
      )
      .returning({ id: appointments.id });
    try {
      await followsTheBoard();
    } finally {
      if (parked.length > 0) {
        await t.db
          .update(appointments)
          .set({ visitStage: 'with_doctor' })
          .where(
            inArray(
              appointments.id,
              parked.map((p) => p.id),
            ),
          );
      }
    }
  });

  const followsTheBoard = async () => {
    // Someone never moved on two days ago, and the status from then: neither
    // counts today.
    const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
    const [leftOpen] = await t.db
      .insert(appointments)
      .values({
        patientId: second.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, twoDaysAgo)),
        status: 'checked_in',
        visitStage: 'with_doctor',
      })
      .returning({ id: appointments.id });
    made.push(leftOpen!.id);
    await t.db
      .update(practitionerClinic)
      .set({ status: 'in_consult', statusChangedAt: twoDaysAgo })
      .where(thisDoctor);
    expect((await doctor())?.status).toBe('available');

    const id = await book(first, 12);
    await t
      .http()
      .post(`${CLINIC}/check-in`)
      .auth(as(), { type: 'bearer' })
      .send({ appointmentId: id })
      .expect(201);

    await move(id, 'with_doctor');
    expect((await doctor())?.status).toBe('in_consult');
    await move(id, 'billing');
    expect((await doctor())?.status).toBe('available');

    // A break the desk set by hand stays when the patient leaves.
    await move(id, 'with_doctor');
    await setStatus({ status: 'prayer_break', minutes: 10 }).expect(201);
    await move(id, 'billing');
    expect((await doctor())?.status).toBe('prayer_break');
  };

  it("adds the doctor's delay to a new patient's estimated wait", async () => {
    const before = await book(first, 12);
    const late = await book(second, 12);
    const plain = (
      await t
        .http()
        .post(`${CLINIC}/check-in`)
        .auth(as(), { type: 'bearer' })
        .send({ appointmentId: before })
        .expect(201)
    ).body as { estimatedWaitMinutes: number; patientsAhead: number };

    await setStatus({ status: 'running_late', minutes: 45 }).expect(201);
    const delayed = (
      await t
        .http()
        .post(`${CLINIC}/check-in`)
        .auth(as(), { type: 'bearer' })
        .send({ appointmentId: late })
        .expect(201)
    ).body as { estimatedWaitMinutes: number; patientsAhead: number };

    expect(delayed.patientsAhead).toBe(plain.patientsAhead + 1);
    expect(delayed.estimatedWaitMinutes).toBeGreaterThanOrEqual(
      plain.estimatedWaitMinutes + 45,
    );
  });

  it('emails the patients still to be seen today, once per delay', async () => {
    const waiting = await book(first, 12);
    const booked = await book(second, 13);
    await t
      .http()
      .post(`${CLINIC}/check-in`)
      .auth(as(), { type: 'bearer' })
      .send({ appointmentId: waiting })
      .expect(201);

    const sent = (await notify(25).expect(201)).body as { notified: number };
    expect(sent.notified).toBeGreaterThanOrEqual(2);

    const logged = await t.db
      .select({
        appointmentId: notificationLog.relatedAppointmentId,
        message: notificationLog.message,
        channel: notificationLog.channel,
      })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.eventType, 'appointment.delayed'),
          inArray(notificationLog.relatedAppointmentId, [waiting, booked]),
        ),
      );
    expect(new Set(logged.map((l) => l.appointmentId))).toEqual(
      new Set([waiting, booked]),
    );
    expect(logged[0]!.message).toContain('25 minutes late');
    const channels = logged.map((l) => l.channel);
    expect(channels).toContain('email');
    expect(channels).not.toContain('sms');
    expect((await doctor())?.delayNotifiedMinutes).toBe(25);

    // The same delay again, or a shorter one: nobody is emailed twice.
    const again = await notify(25).expect(409);
    expect((again.body as { code: string }).code).toBe('already_notified');
    await notify(15).expect(409);
    // A longer delay is news.
    await notify(40).expect(201);
  });

  it('leaves out patients already seen', async () => {
    const seen = await book(first, 12);
    await t
      .http()
      .post(`${CLINIC}/check-in`)
      .auth(as(), { type: 'bearer' })
      .send({ appointmentId: seen })
      .expect(201);
    await move(seen, 'with_doctor');

    await notify(20).expect(201);
    const logged = await t.db
      .select({ id: notificationLog.id })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.eventType, 'appointment.delayed'),
          eq(notificationLog.relatedAppointmentId, seen),
        ),
      );
    expect(logged).toEqual([]);
  });

  it('is not for patients', async () => {
    await t
      .http()
      .post(`${DOCTOR}/notify-delay`)
      .auth(tokens.patient(), { type: 'bearer' })
      .send({ minutes: 20 })
      .expect(403);
    await t
      .http()
      .get(`${CLINIC}/doctors/status`)
      .auth(tokens.patient(), { type: 'bearer' })
      .expect(403);
  });
});
