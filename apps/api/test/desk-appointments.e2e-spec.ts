import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  clinicStaff,
  notificationLog,
} from '../src/common/database/schema';
import { toClinicDateString } from '../src/modules/booking/availability';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  createUser,
  daysAhead,
  freeVisitWindow,
  openSlots,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const C = `/clinics/${SEED.clinicId}`;

interface DeskRow {
  appointmentId: string;
  status: string;
  patientFullName: string;
  patientHasAccount: boolean;
}

/** The front desk's Appointments page: the day's list, no-shows and phone bookings. */
describe('Front desk appointments (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Desk Patient');
  });
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    // Off the branch's real-looking day: these are today's visits.
    await t.db
      .delete(notificationLog)
      .where(eq(notificationLog.recipientUserId, patient.id));
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.close();
  });

  /** A visit straight into the database: the API won't book the past. */
  const visit = async (
    minutesFromNow: number,
    status: (typeof appointments.$inferInsert)['status'] = 'booked',
  ) => {
    const window = await freeVisitWindow(
      t,
      new Date(Date.now() + minutesFromNow * 60_000),
    );
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        subjectType: 'self',
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...window,
        status,
        bookedByUserId: patient.id,
      })
      .returning();
    return row!;
  };
  const noShow = (id: string, token = tokens.receptionist(), base = C) =>
    t
      .http()
      .post(`${base}/appointments/${id}/no-show`)
      .auth(token, { type: 'bearer' });
  const list = async (date: string) =>
    (
      await t
        .http()
        .get(`${C}/appointments?date=${date}`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .expect(200)
    ).body as DeskRow[];

  describe('the list', () => {
    it('shows every appointment that day, whatever became of it, but not requests', async () => {
      const made: Array<typeof appointments.$inferSelect> = [];
      for (const status of [
        'booked',
        'cancelled',
        'no_show',
        'completed',
        'requested',
      ] as const) {
        made.push(await visit(60 * 24 * 40, status));
      }
      const day = toClinicDateString(made[0]!.scheduledStart);
      const seen = await list(day);
      const statusOf = (id: string) =>
        seen.find((r) => r.appointmentId === id)?.status;
      expect(made.map((m) => statusOf(m.id))).toEqual([
        'booked',
        'cancelled',
        'no_show',
        'completed',
        undefined,
      ]);
      expect(seen.find((r) => r.appointmentId === made[0]!.id)).toMatchObject({
        patientFullName: 'Desk Patient',
        patientHasAccount: true,
      });
      expect(
        (await list(daysAhead(41))).map((r) => r.appointmentId),
      ).not.toContain(made[0]!.id);
    });

    it('needs a date, and staff of the branch', async () => {
      await t
        .http()
        .get(`${C}/appointments`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .expect(400);
      await t
        .http()
        .get(`${C}/appointments?date=${daysAhead(0)}`)
        .auth(patient.token, { type: 'bearer' })
        .expect(403);
    });
  });

  describe('no-show', () => {
    it('marks the visit and sends "book again" with the booking link, once', async () => {
      const row = await visit(-30);
      const res = await noShow(row.id).expect(200);
      expect(res.body).toMatchObject({ id: row.id, status: 'no_show' });
      // No SMS, WhatsApp or email provider in tests (held if it's quiet hours).
      expect(['app_only', 'held']).toContain(
        (res.body as { message: string }).message,
      );

      const sent = await t.db
        .select()
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.relatedAppointmentId, row.id),
            eq(notificationLog.channel, 'in_app'),
          ),
        );
      expect(sent).toHaveLength(1);
      expect(sent[0]!.eventType).toBe('appointment.no_show');
      expect(sent[0]!.message).toMatch(/Book again/);
      if (process.env.WEB_ORIGIN) {
        expect(sent[0]!.message).toContain('/en/patient/book/');
      }

      await noShow(row.id).expect(409);
    });

    it('refuses a visit still to come, or someone who has arrived', async () => {
      await noShow((await visit(60)).id).expect(409);
      await noShow((await visit(-30, 'checked_in')).id).expect(409);
      await noShow((await visit(-90, 'cancelled')).id).expect(409);
    });

    it("is only for this branch's staff", async () => {
      const row = await visit(-30);
      await noShow(row.id, patient.token).expect(403);
      const other = await createClinicWithOwner(t);
      await noShow(row.id, other.owner.token).expect(403);
      await noShow(
        row.id,
        other.owner.token,
        `/clinics/${other.clinicId}`,
      ).expect(404);
      await noShow(randomUUID()).expect(404);
    });

    it('a junior doctor can only mark their own patients', async () => {
      const junior = await createUser();
      await t.db.insert(clinicStaff).values({
        clinicId: SEED.clinicId,
        userId: junior.id,
        role: 'junior_doctor',
        status: 'active',
      });
      await noShow((await visit(-30)).id, junior.token).expect(403);
      await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, junior.id));
    });
  });

  describe('phone booking', () => {
    const DATE = daysAhead(19);
    const book = (body: object) =>
      t
        .http()
        .post(`${C}/appointments`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .send({
          patientId: patient.id,
          practitionerId: SEED.doctorId,
          ...body,
        });

    it('registers a new caller, then books them', async () => {
      const added = await t
        .http()
        .post(`${C}/patients`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .send({
          fullName: 'New Caller',
          phone: '+923001112233',
          email: `e2e-caller-${randomUUID()}@example.com`,
        })
        .expect(201);
      const { patientId } = added.body as { patientId: string };
      const slot = (await openSlots(t, DATE))[0]!;
      const res = await book({ patientId, scheduledStart: slot }).expect(201);
      expect(res.body).toMatchObject({
        status: 'booked',
        visitType: 'in_clinic',
      });
      await releaseAppointments(t, [patientId]);
    });

    it('says which visit types each doctor offers, and refuses others', async () => {
      await visit(-30, 'completed'); // known at the branch
      const day = await t
        .http()
        .get(`${C}/schedule?date=${DATE}`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .expect(200);
      const doctor = (
        day.body as {
          doctors: Array<{ practitionerId: string; visitTypes: string[] }>;
        }
      ).doctors.find((d) => d.practitionerId === SEED.doctorId)!;
      expect(doctor.visitTypes).toContain('in_clinic');

      const slot = (await openSlots(t, DATE))[0]!;
      await book({ scheduledStart: slot, visitType: 'home' }).expect(400);
      for (const visitType of ['video', 'audio']) {
        if (!doctor.visitTypes.includes(visitType)) {
          await book({ scheduledStart: slot, visitType }).expect(400);
        }
      }
      expect(
        await t.db
          .select({ id: appointments.id })
          .from(appointments)
          .where(
            and(
              eq(appointments.patientId, patient.id),
              inArray(appointments.visitType, ['video', 'audio', 'home']),
            ),
          ),
      ).toHaveLength(0);
    });
  });
});
