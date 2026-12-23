import { eq } from 'drizzle-orm';
import {
  appointments,
  clinicStaff,
  practitioners,
  scheduleBlocks,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  createUser,
  daysAhead,
  releaseAppointments,
  type TestApp,
  type TestUser,
} from './support/app';

const DATE = daysAhead(9);
const at = (hhmm: string, date = DATE) =>
  new Date(`${date}T${hhmm}:00+05:00`).toISOString();
const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

describe('Visit types, breaks and blocks (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let clinicId: string;
  let patient: TestUser;
  let desk: TestUser;
  let billing: TestUser;

  /** Mornings for any visit type, evenings for video and audio only. */
  const config = (over: object = {}) => ({
    clinicId,
    visitTypes: [
      { visitType: 'in_clinic', fee: 2500 },
      { visitType: 'video', fee: 1500 },
      { visitType: 'home', fee: 5000 },
    ],
    slotLengthMinutes: 30,
    timings: Object.fromEntries(
      EVERY_DAY.map((d) => [
        d,
        [
          { start: '09:00', end: '12:00' },
          { start: '17:00', end: '19:00', visitTypes: ['video', 'audio'] },
        ],
      ]),
    ),
    breaks: [
      {
        label: 'Tea & prayer',
        days: [...EVERY_DAY],
        start: '10:00',
        end: '10:30',
      },
    ],
    cancellationWindowHours: 1,
    ...over,
  });

  const saveConfig = (body: object) =>
    t
      .http()
      .put(`/clinics/${clinicId}/practitioner-config`)
      .auth(owner.token, { type: 'bearer' })
      .send(body);

  const slots = async (visitType?: string) => {
    const res = await t
      .http()
      .get('/booking/availability')
      .query({
        practitionerId: owner.id,
        clinicId,
        fromDate: DATE,
        toDate: DATE,
        ...(visitType ? { visitType } : {}),
      })
      .expect(200);
    return (
      res.body as Array<{ slots: Array<{ start: string }> }>
    )[0]!.slots.map((s) => s.start);
  };

  const book = (scheduledStart: string, extra: object = {}) =>
    t
      .http()
      .post('/booking/appointments')
      .auth(patient.token, { type: 'bearer' })
      .send({
        subjectType: 'self',
        practitionerId: owner.id,
        clinicId,
        scheduledStart,
        ...extra,
      });

  const staffAt = async (role: 'receptionist' | 'billing') => {
    const user = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId,
      userId: user.id,
      role,
      status: 'active',
      fullName: `E2E ${role}`,
    });
    return user;
  };

  beforeAll(async () => {
    t = await createTestApp();
    ({ owner, clinicId } = await createClinicWithOwner(t));
    patient = await createPatient(t, 'Visit Type Patient');
    desk = await staffAt('receptionist');
    billing = await staffAt('billing');
    await saveConfig(config()).expect(200);
  });
  afterEach(async () => {
    await releaseAppointments(t, [patient.id]);
    await t.db
      .delete(scheduleBlocks)
      .where(eq(scheduleBlocks.clinicId, clinicId));
  });
  afterAll(() => t.close());

  describe('visit types and fees', () => {
    it('saves each visit type with its own fee; the lowest is the "from" fee', async () => {
      const res = await t
        .http()
        .get(`/clinics/${clinicId}/practitioner-config`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200);
      expect(res.body).toMatchObject({
        consultationFee: 1500,
        visitTypes: [
          { visitType: 'in_clinic', fee: 2500 },
          { visitType: 'video', fee: 1500 },
          { visitType: 'home', fee: 5000 },
        ],
        breaks: [{ label: 'Tea & prayer', start: '10:00', end: '10:30' }],
      });
    });

    it('needs at least one visit type, each once', async () => {
      await saveConfig(config({ visitTypes: [] })).expect(400);
      await saveConfig(
        config({
          visitTypes: [
            { visitType: 'video', fee: 1 },
            { visitType: 'video', fee: 2 },
          ],
        }),
      ).expect(400);
    });

    it('refuses a sitting limited to a visit type that is not offered', () =>
      saveConfig(
        config({ visitTypes: [{ visitType: 'in_clinic', fee: 2500 }] }),
      ).expect(400));

    it('a video-only sitting is offered for video, not for in-clinic', async () => {
      const inClinic = await slots('in_clinic');
      const video = await slots('video');
      expect(inClinic).not.toContain(at('17:00'));
      expect(video).toContain(at('17:00'));
      expect(video).toContain(at('09:00'));
      // Left out, the visit type is in-clinic.
      expect(await slots()).toEqual(inClinic);
    });

    it('asking for a visit type the doctor does not offer is refused', async () => {
      const res = await t
        .http()
        .get('/booking/availability')
        .query({
          practitionerId: owner.id,
          clinicId,
          fromDate: DATE,
          toDate: DATE,
          visitType: 'audio',
        })
        .expect(400);
      expect(res.body).toMatchObject({ code: 'visit_type_not_offered' });
    });

    it('booking records the visit type and the fee quoted for it', async () => {
      const res = await book(at('17:00'), { visitType: 'video' }).expect(201);
      expect(res.body).toMatchObject({ visitType: 'video', fee: '1500.00' });

      // The evening is video-only: not bookable in person.
      await book(at('17:30')).expect(409);
      // Not offered at all.
      await book(at('09:00'), { visitType: 'audio' }).expect(400);
    });

    it('a home visit needs the address, and keeps it', async () => {
      await book(at('09:00'), { visitType: 'home' }).expect(400);
      const res = await book(at('09:00'), {
        visitType: 'home',
        visitAddress: 'House 4, Street 9, F-8/3',
      }).expect(201);
      expect(res.body).toMatchObject({
        visitType: 'home',
        fee: '5000.00',
        visitAddress: 'House 4, Street 9, F-8/3',
      });
    });

    it('a later fee change leaves what was quoted alone', async () => {
      const booked = await book(at('09:00'), { visitType: 'video' }).expect(
        201,
      );
      await saveConfig(
        config({
          visitTypes: [
            { visitType: 'in_clinic', fee: 2500 },
            { visitType: 'video', fee: 1800 },
            { visitType: 'home', fee: 5000 },
          ],
        }),
      ).expect(200);
      const [row] = await t.db
        .select()
        .from(appointments)
        .where(eq(appointments.id, (booked.body as { id: string }).id));
      expect(row!.fee).toBe('1500.00');
      await saveConfig(config()).expect(200);
    });

    it('the doctor profile lists each visit type with its fee', async () => {
      const [doctor] = await t.db
        .update(practitioners)
        .set({ verificationStatus: 'verified' })
        .where(eq(practitioners.id, owner.id))
        .returning({ slug: practitioners.slug });
      const res = await t
        .http()
        .get(`/directory/practitioners/${doctor!.slug}`)
        .expect(200);
      const clinic = (
        res.body as { clinics: Array<{ id: string; visitTypes: unknown[] }> }
      ).clinics.find((c) => c.id === clinicId);
      expect(clinic?.visitTypes).toEqual([
        { visitType: 'in_clinic', fee: 2500, prepay: false },
        { visitType: 'video', fee: 1500, prepay: false },
        { visitType: 'home', fee: 5000, prepay: false },
      ]);
    });
  });

  describe('breaks', () => {
    it('nothing is offered across the weekly break; slots restart at its end', async () => {
      const open = await slots();
      expect(open).toContain(at('09:30'));
      expect(open).not.toContain(at('10:00'));
      expect(open).toContain(at('10:30'));
      await book(at('10:00')).expect(409);
    });
  });

  describe('blocks', () => {
    const addBlock = (user: TestUser, body: object) =>
      t
        .http()
        .post(`/clinics/${clinicId}/schedule-blocks`)
        .auth(user.token, { type: 'bearer' })
        .send({ practitionerId: owner.id, ...body });

    it('the front desk blocks time: no new bookings in it, bookings already there are listed', async () => {
      await book(at('11:00')).expect(201);
      const res = await addBlock(desk, {
        startsAt: at('10:30'),
        endsAt: at('11:30'),
        reason: 'OT — elective C-section',
      }).expect(201);
      expect(res.body).toMatchObject({
        reason: 'OT — elective C-section',
        clashes: [{ patientName: 'Visit Type Patient' }],
      });

      const open = await slots();
      expect(open).not.toContain(at('10:30'));
      expect(open).toContain(at('11:30'));
      await book(at('10:30')).expect(409);

      const list = await t
        .http()
        .get(`/clinics/${clinicId}/schedule-blocks`)
        .query({ practitionerId: owner.id })
        .auth(owner.token, { type: 'bearer' })
        .expect(200);
      expect(list.body).toHaveLength(1);
      expect(
        (list.body as Array<{ clashes: unknown[] }>)[0]!.clashes,
      ).toHaveLength(1);

      const blockId = (res.body as { id: string }).id;
      await t
        .http()
        .delete(`/clinics/${clinicId}/schedule-blocks/${blockId}`)
        .auth(desk.token, { type: 'bearer' })
        .expect(204);
      expect(await slots()).toContain(at('10:30'));
    });

    it('needs the schedule permission', () =>
      addBlock(billing, {
        startsAt: at('09:00'),
        endsAt: at('10:00'),
        reason: 'Meeting',
      }).expect(403));

    it('refuses a block that is over already, ends before it starts, or has no reason', async () => {
      const past = new Date(Date.now() - 2 * 3_600_000);
      await addBlock(desk, {
        startsAt: past.toISOString(),
        endsAt: new Date(past.getTime() + 3_600_000).toISOString(),
        reason: 'Meeting',
      }).expect(400);
      await addBlock(desk, {
        startsAt: at('11:00'),
        endsAt: at('10:00'),
        reason: 'Meeting',
      }).expect(400);
      await addBlock(desk, {
        startsAt: at('09:00'),
        endsAt: at('10:00'),
        reason: ' ',
      }).expect(400);
    });

    it('only for a doctor who practises here', () =>
      addBlock(desk, {
        practitionerId: patient.id,
        startsAt: at('09:00'),
        endsAt: at('10:00'),
        reason: 'Meeting',
      }).expect(404));

    it("another clinic can't remove this clinic's block", async () => {
      const res = await addBlock(desk, {
        startsAt: at('09:00'),
        endsAt: at('10:00'),
        reason: 'Meeting',
      }).expect(201);
      const other = await createClinicWithOwner(t);
      await t
        .http()
        .delete(
          `/clinics/${other.clinicId}/schedule-blocks/${(res.body as { id: string }).id}`,
        )
        .auth(other.owner.token, { type: 'bearer' })
        .expect(404);
    });
  });
});
