import { and, eq } from 'drizzle-orm';
import {
  appointments,
  clinicStaff,
  notificationLog,
  patientAssignments,
  practitionerClinic,
  scheduleBlocks,
} from '../src/common/database/schema';
import { weekdayKeyOf } from '../src/modules/booking/availability';
import {
  createClinicWithOwner,
  createPatient,
  createUser,
  createTestApp,
  daysAhead,
  openSlots,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const DATE = daysAhead(17);
const C = `/clinics/${SEED.clinicId}`;

interface ScheduleDay {
  date: string;
  doctors: Array<{
    practitionerId: string;
    isYou: boolean;
    hours: Array<{ start: string; end: string }>;
    onLeave: boolean;
    requiresApproval: boolean;
    openSlots: Array<{ start: string; end: string }>;
    breaks: Array<{ label: string; start: string; end: string }>;
    blocks: Array<{ startsAt: string; endsAt: string; reason: string }>;
  }>;
  appointments: Array<{
    id: string;
    patientId: string | null;
    patientFullName: string | null;
    status: string;
    reason: string | null;
    hidden: boolean;
  }>;
}

/**
 * The Schedule screen: the day view, staff booking, and patients' booking
 * requests being accepted or declined.
 */
describe('Clinic schedule (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let stranger: TestUser;
  let juniorDoctor: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Schedule Patient');
    stranger = await createPatient(t, 'Never Visited');
    juniorDoctor = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: juniorDoctor.id,
      role: 'junior_doctor',
      status: 'active',
    });
    // Seen here before (a cancelled visit still counts), so staff can book them.
    const slot = (await openSlots(t, DATE)).at(-1)!;
    const res = await book(patient.token, slot).expect(201);
    await t.db
      .update(appointments)
      .set({ status: 'cancelled' })
      .where(eq(appointments.id, (res.body as { id: string }).id));
  });
  afterEach(async () => {
    await releaseAppointments(t, [patient.id, stranger.id]);
    await setApproval(false);
  });
  afterAll(async () => {
    await t.db
      .delete(clinicStaff)
      .where(eq(clinicStaff.userId, juniorDoctor.id));
    await t.close();
  });

  const setApproval = (on: boolean) =>
    t.db
      .update(practitionerClinic)
      .set({ requiresApproval: on })
      .where(
        and(
          eq(practitionerClinic.practitionerId, SEED.doctorId),
          eq(practitionerClinic.clinicId, SEED.clinicId),
        ),
      );

  function book(token: string, scheduledStart: string, extra: object = {}) {
    return t
      .http()
      .post('/booking/appointments')
      .auth(token, { type: 'bearer' })
      .send({
        subjectType: 'self',
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        scheduledStart,
        ...extra,
      });
  }
  const staffBook = (token: string, body: object) =>
    t
      .http()
      .post(`${C}/appointments`)
      .auth(token, { type: 'bearer' })
      .send({ practitionerId: SEED.doctorId, ...body });
  const day = async (token: string, date = DATE) =>
    (
      await t
        .http()
        .get(`${C}/schedule`)
        .query({ date })
        .auth(token, { type: 'bearer' })
        .expect(200)
    ).body as ScheduleDay;
  const requests = (token: string) =>
    t.http().get(`${C}/appointment-requests`).auth(token, { type: 'bearer' });
  const answer = (
    token: string,
    id: string,
    verb: 'accept' | 'decline',
    body: object = {},
  ) =>
    t
      .http()
      .post(`${C}/appointment-requests/${id}/${verb}`)
      .auth(token, { type: 'bearer' })
      .send(body);
  const statusOf = async (id: string) =>
    (
      await t.db
        .select({
          status: appointments.status,
          cancellationReason: appointments.cancellationReason,
        })
        .from(appointments)
        .where(eq(appointments.id, id))
    )[0];
  const sent = async (eventType: string, appointmentId: string) =>
    (
      await t.db
        .select({ id: notificationLog.id })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.eventType, eventType),
            eq(notificationLog.relatedAppointmentId, appointmentId),
          ),
        )
    ).length > 0;

  describe('the day view', () => {
    it('shows each doctor with their hours and open slots, the caller first', async () => {
      const view = await day(tokens.doctor());
      expect(view.date).toBe(DATE);
      const [first] = view.doctors;
      expect(first).toMatchObject({
        practitionerId: SEED.doctorId,
        isYou: true,
        onLeave: false,
        requiresApproval: false,
      });
      expect(first!.hours.length).toBeGreaterThan(0);
      expect(first!.openSlots.map((s) => s.start)).toEqual(
        await openSlots(t, DATE),
      );
    });

    it('shows the weekly breaks and one-off blocks that day', async () => {
      const where = and(
        eq(practitionerClinic.practitionerId, SEED.doctorId),
        eq(practitionerClinic.clinicId, SEED.clinicId),
      );
      const [current] = await t.db
        .select({ breaks: practitionerClinic.breaks })
        .from(practitionerClinic)
        .where(where);
      const weekday = weekdayKeyOf(DATE);
      const otherDay = weekday === 'mon' ? 'tue' : 'mon';
      await t.db
        .update(practitionerClinic)
        .set({
          breaks: [
            {
              label: 'Lunch & prayer break',
              days: [weekday],
              start: '13:00',
              end: '14:00',
            },
            {
              label: 'Not today',
              days: [otherDay],
              start: '11:00',
              end: '11:30',
            },
          ],
        })
        .where(where);
      const [block] = await t.db
        .insert(scheduleBlocks)
        .values({
          practitionerId: SEED.doctorId,
          clinicId: SEED.clinicId,
          startsAt: new Date(`${DATE}T15:00:00+05:00`),
          endsAt: new Date(`${DATE}T16:00:00+05:00`),
          reason: 'OT — elective C-section',
        })
        .returning({ id: scheduleBlocks.id });
      try {
        const doctor = (await day(tokens.receptionist())).doctors.find(
          (d) => d.practitionerId === SEED.doctorId,
        )!;
        expect(doctor.breaks).toEqual([
          { label: 'Lunch & prayer break', start: '13:00', end: '14:00' },
        ]);
        expect(doctor.blocks).toEqual([
          {
            startsAt: new Date(`${DATE}T15:00:00+05:00`).toISOString(),
            endsAt: new Date(`${DATE}T16:00:00+05:00`).toISOString(),
            reason: 'OT — elective C-section',
          },
        ]);
      } finally {
        await t.db
          .delete(scheduleBlocks)
          .where(eq(scheduleBlocks.id, block!.id));
        await t.db
          .update(practitionerClinic)
          .set({ breaks: current!.breaks })
          .where(where);
      }
    });

    it("lists the day's appointments, not cancelled ones", async () => {
      const slot = (await openSlots(t, DATE))[0]!;
      const res = await book(patient.token, slot, {
        reason: 'BP review',
      }).expect(201);
      const body = res.body as { id: string };
      const view = await day(tokens.receptionist());
      const mine = view.appointments.filter((a) => a.patientId === patient.id);
      expect(mine).toEqual([
        expect.objectContaining({
          id: body.id,
          patientFullName: 'Schedule Patient',
          status: 'booked',
          reason: 'BP review',
          hidden: false,
        }),
      ]);
      const doctor = view.doctors.find(
        (d) => d.practitionerId === SEED.doctorId,
      )!;
      expect(doctor.isYou).toBe(false);
      expect(doctor.openSlots.map((s) => s.start)).not.toContain(slot);
    });

    it("shows a junior doctor others' visits only as busy time", async () => {
      const slot = (await openSlots(t, DATE))[0]!;
      await book(patient.token, slot).expect(201);
      const visit = (await day(juniorDoctor.token)).appointments.find(
        (a) => a.status === 'booked' && a.hidden,
      );
      expect(visit).toMatchObject({
        patientId: null,
        patientFullName: null,
        reason: null,
        hidden: true,
      });
    });

    it('is for staff only', async () => {
      await t
        .http()
        .get(`${C}/schedule`)
        .query({ date: DATE })
        .auth(patient.token, { type: 'bearer' })
        .expect(403);
    });

    it('wants a real date', () =>
      t
        .http()
        .get(`${C}/schedule`)
        .query({ date: 'tomorrow' })
        .auth(tokens.doctor(), { type: 'bearer' })
        .expect(400));
  });

  describe('staff booking', () => {
    it('books a patient the clinic knows, confirmed straight away', async () => {
      const slot = (await openSlots(t, DATE))[1]!;
      const res = await staffBook(tokens.receptionist(), {
        patientId: patient.id,
        scheduledStart: slot,
        reason: 'Follow-up',
      }).expect(201);
      const row = res.body as Record<string, unknown>;
      expect(row).toMatchObject({
        patientId: patient.id,
        clinicId: SEED.clinicId,
        status: 'booked',
        reason: 'Follow-up',
        bookedByUserId: SEED.receptionistId,
      });
      expect(await sent('appointment.booked', row.id as string)).toBe(true);
      expect(await openSlots(t, DATE)).not.toContain(slot);
    });

    it('is confirmed even for a doctor who accepts app bookings first', async () => {
      await setApproval(true);
      const res = await staffBook(tokens.receptionist(), {
        patientId: patient.id,
        scheduledStart: (await openSlots(t, DATE))[0]!,
      }).expect(201);
      expect((res.body as { status: string }).status).toBe('booked');
    });

    it('refuses a taken slot', async () => {
      const slot = (await openSlots(t, DATE))[0]!;
      await book(patient.token, slot).expect(201);
      await staffBook(tokens.doctor(), {
        patientId: patient.id,
        scheduledStart: slot,
      }).expect(409);
    });

    it('refuses a time off the slot grid', async () => {
      const slot = new Date((await openSlots(t, DATE))[0]!);
      slot.setMinutes(slot.getMinutes() + 7);
      await staffBook(tokens.doctor(), {
        patientId: patient.id,
        scheduledStart: slot.toISOString(),
      }).expect(409);
    });

    it('404s for someone the clinic has never seen or registered', async () => {
      await staffBook(tokens.receptionist(), {
        patientId: stranger.id,
        scheduledStart: (await openSlots(t, DATE))[0]!,
      }).expect(404);
    });

    it('404s for a doctor who does not practise here', async () => {
      const other = await createClinicWithOwner(t);
      await staffBook(tokens.receptionist(), {
        patientId: patient.id,
        practitionerId: other.owner.id,
        scheduledStart: (await openSlots(t, DATE))[0]!,
      }).expect(404);
    });

    it("keeps a junior doctor to the patients they're assigned", async () => {
      const slot = (await openSlots(t, DATE))[0]!;
      await staffBook(juniorDoctor.token, {
        patientId: patient.id,
        scheduledStart: slot,
      }).expect(403);

      await t.db.insert(patientAssignments).values({
        clinicId: SEED.clinicId,
        juniorDoctorUserId: juniorDoctor.id,
        patientId: patient.id,
      });
      try {
        await staffBook(juniorDoctor.token, {
          patientId: patient.id,
          scheduledStart: slot,
        }).expect(201);
      } finally {
        await t.db
          .delete(patientAssignments)
          .where(eq(patientAssignments.juniorDoctorUserId, juniorDoctor.id));
      }
    });

    it('is refused to a patient', async () => {
      await staffBook(patient.token, {
        patientId: patient.id,
        scheduledStart: (await openSlots(t, DATE))[0]!,
      }).expect(403);
    });
  });

  describe('booking requests', () => {
    const request = async () => {
      await setApproval(true);
      const slot = (await openSlots(t, DATE))[2]!;
      const res = await book(patient.token, slot, {
        reason: 'Gestational diabetes follow-up',
      }).expect(201);
      return { id: (res.body as { id: string }).id, slot };
    };

    it('wait for the clinic and hold their slot', async () => {
      const { id, slot } = await request();
      expect((await statusOf(id))!.status).toBe('requested');
      expect(await sent('appointment.requested', id)).toBe(true);
      expect(await sent('appointment.booked', id)).toBe(false);
      expect(await openSlots(t, DATE)).not.toContain(slot);
      await book(patient.token, slot).expect(409);
    });

    it('are listed for whoever accepts them', async () => {
      const { id } = await request();
      const res = await requests(tokens.receptionist()).expect(200);
      expect(res.body).toContainEqual(
        expect.objectContaining({
          id,
          practitionerId: SEED.doctorId,
          patientFullName: 'Schedule Patient',
          reason: 'Gestational diabetes follow-up',
        }),
      );
    });

    it("can't be seen or answered without Approve app bookings", async () => {
      const { id } = await request();
      await requests(juniorDoctor.token).expect(403);
      await answer(juniorDoctor.token, id, 'accept').expect(403);
      await answer(patient.token, id, 'accept').expect(403);
    });

    it('can be accepted once: the patient gets the confirmation', async () => {
      const { id } = await request();
      const res = await answer(tokens.receptionist(), id, 'accept').expect(201);
      expect((res.body as { status: string }).status).toBe('booked');
      expect(await sent('appointment.booked', id)).toBe(true);
      await answer(tokens.receptionist(), id, 'accept').expect(409);
      await answer(tokens.receptionist(), id, 'decline').expect(409);
      expect(
        ((await requests(tokens.doctor()).expect(200)).body as unknown[]).map(
          (r) => (r as { id: string }).id,
        ),
      ).not.toContain(id);
    });

    it('can be declined with a reason, freeing the slot', async () => {
      const { id, slot } = await request();
      await answer(tokens.doctor(), id, 'decline', {
        reason: 'Dr. Ayesha is in theatre that morning.',
      }).expect(201);
      expect(await statusOf(id)).toEqual({
        status: 'cancelled',
        cancellationReason: 'Dr. Ayesha is in theatre that morning.',
      });
      expect(await sent('appointment.request_declined', id)).toBe(true);
      expect(await openSlots(t, DATE)).toContain(slot);
    });

    it("404 at another clinic's routes", async () => {
      const { id } = await request();
      const other = await createClinicWithOwner(t);
      await t
        .http()
        .post(`/clinics/${other.clinicId}/appointment-requests/${id}/accept`)
        .auth(other.owner.token, { type: 'bearer' })
        .expect(404);
      expect((await statusOf(id))!.status).toBe('requested');
    });

    it('can be withdrawn by the patient, but not moved', async () => {
      const { id } = await request();
      await t
        .http()
        .post('/booking/appointments/reschedule')
        .auth(patient.token, { type: 'bearer' })
        .send({
          appointmentId: id,
          scheduledStart: (await openSlots(t, DATE))[0]!,
        })
        .expect(409);
      await t
        .http()
        .post('/booking/appointments/cancel')
        .auth(patient.token, { type: 'bearer' })
        .send({ appointmentId: id })
        .expect(201);
      expect((await statusOf(id))!.status).toBe('cancelled');
    });

    it('show on the day view as requests', async () => {
      const { id } = await request();
      const view = await day(tokens.doctor());
      expect(view.appointments.find((a) => a.id === id)?.status).toBe(
        'requested',
      );
      expect(
        view.doctors.find((d) => d.practitionerId === SEED.doctorId)
          ?.requiresApproval,
      ).toBe(true);
    });
  });
});
