import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { appointments } from '../src/common/database/schema';
import type { WaitingRoom } from '../src/modules/clinic/waiting-room.service';
import {
  bookToday,
  createClinicWithOwner,
  createPatient,
  createTestApp,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;

/**
 * The waiting-room TV (0046_waiting_room_tv.sql): a private link, no
 * sign-in, that shows tokens and nothing about the patients holding them.
 */
describe('Waiting-room TV (e2e)', () => {
  let t: TestApp;
  let first: TestUser;
  let second: TestUser;
  let parked: { id: string; visitStage: 'waiting' }[] = [];
  let key: string;

  const desk = (method: 'get' | 'post', path: string) =>
    t.http()[method](`${CLINIC}${path}`).auth(tokens.receptionist(), {
      type: 'bearer',
    });
  const linkKey = async () =>
    ((await desk('get', '/tv-link').expect(200)).body as { key: string }).key;
  const show = async () =>
    (await t.http().get(`/waiting-room/${key}`).expect(200))
      .body as WaitingRoom;
  const doctor = async () =>
    (await show()).doctors.find((d) => d.id === SEED.doctorId);
  const checkIn = async (patient: TestUser, triageFlags: string[] = []) => {
    const { appointmentId } = await bookToday(t, patient);
    const res = await desk('post', '/check-in')
      .send({ appointmentId, triageFlags })
      .expect(201);
    return { appointmentId, token: (res.body as { token: string }).token };
  };

  beforeAll(async () => {
    t = await createTestApp();
    first = await createPatient(t, 'Tv Private Alpha');
    second = await createPatient(t, 'Tv Private Beta');
    key = await linkKey();
    // The demo queue's own patients would fill the "next" list: to billing
    // for now.
    const demo = await t.db
      .select({ id: appointments.id, visitStage: appointments.visitStage })
      .from(appointments)
      .where(
        and(
          eq(appointments.clinicId, SEED.clinicId),
          eq(appointments.practitionerId, SEED.doctorId),
          eq(appointments.status, 'checked_in'),
        ),
      );
    parked = demo as typeof parked;
    if (parked.length > 0) {
      await t.db
        .update(appointments)
        .set({ visitStage: 'billing' })
        .where(
          inArray(
            appointments.id,
            parked.map((p) => p.id),
          ),
        );
    }
  });
  afterEach(() => releaseAppointments(t, [first.id, second.id]));
  afterAll(async () => {
    for (const { id, visitStage } of parked) {
      await t.db
        .update(appointments)
        .set({ visitStage })
        .where(eq(appointments.id, id));
    }
    await t.close();
  });

  it('keeps one link per branch until it is replaced', async () => {
    expect(await linkKey()).toBe(key);

    const old = key;
    key = ((await desk('post', '/tv-link').expect(201)).body as { key: string })
      .key;
    expect(key).not.toBe(old);
    expect(await linkKey()).toBe(key);
    await t.http().get(`/waiting-room/${old}`).expect(404);
    await t.http().get(`/waiting-room/${key}`).expect(200);
  });

  it('refuses a wrong or mistyped link alike', async () => {
    await t.http().get(`/waiting-room/${randomUUID()}`).expect(404);
    await t.http().get('/waiting-room/not-a-key').expect(404);
  });

  it('gives the link only to staff of that branch', async () => {
    await t.http().get(`${CLINIC}/tv-link`).expect(401);
    const other = await createClinicWithOwner(t);
    for (const token of [tokens.patient(), other.owner.token]) {
      for (const method of ['get', 'post'] as const) {
        await t
          .http()
          [method](`${CLINIC}/tv-link`)
          .auth(token, { type: 'bearer' })
          .expect(403);
      }
    }
  });

  it('shows who is with the doctor and who is next, urgent first', async () => {
    const calm = await checkIn(first);
    const urgent = await checkIn(second, ['chest_pain']);
    expect(await doctor()).toMatchObject({
      nowSeeing: [],
      next: [urgent.token, calm.token],
      waiting: 2,
    });

    await desk('post', `/appointments/${urgent.appointmentId}/stage`)
      .send({ stage: 'with_doctor' })
      .expect(201);
    expect(await doctor()).toMatchObject({
      status: 'in_consult',
      nowSeeing: [urgent.token],
      next: [calm.token],
      waiting: 1,
    });

    await desk('post', `/appointments/${urgent.appointmentId}/stage`)
      .send({ stage: 'billing' })
      .expect(201);
    expect((await doctor())?.nowSeeing).toEqual([]);
  });

  it('gives out nothing about the patients', async () => {
    const { appointmentId } = await checkIn(first, ['chest_pain']);
    const room = await show();
    expect(Object.keys(room).sort()).toEqual(['clinicName', 'doctors', 'now']);
    for (const d of room.doctors) {
      expect(Object.keys(d).sort()).toEqual([
        'id',
        'minutes',
        'name',
        'next',
        'nowSeeing',
        'since',
        'status',
        'waiting',
      ]);
    }
    const body = JSON.stringify(room);
    for (const secret of ['Tv Private', first.id, appointmentId, 'chest']) {
      expect(body).not.toContain(secret);
    }
  });

  describe('its live channel', () => {
    /** Signals on `topic` that someone not signed in can read (see live-queue.e2e-spec). */
    const visibleToAnyone = async (topic: string) => {
      let payloads: Record<string, unknown>[] = [];
      await t.db
        .transaction(async (tx) => {
          await tx.execute(sql`set local role anon`);
          await tx.execute(sql`select
            set_config('request.jwt.claims', '{"role":"anon"}', true),
            set_config('realtime.topic', ${topic}, true)`);
          const rows = await tx.execute<{ payload: Record<string, unknown> }>(
            sql`select payload from realtime.messages where topic = ${topic}`,
          );
          payloads = rows.map((r) => r.payload);
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Error && /rollback/i.test(error.message))) {
            throw error;
          }
        });
      return payloads;
    };

    it('signals a queue change, with no data, to whoever has the key', async () => {
      await checkIn(first);
      const signals = await visibleToAnyone(`tv:${key}`);
      expect(signals.length).toBeGreaterThan(0);
      for (const signal of signals) {
        expect(
          Object.keys(signal).filter((k) => k !== 'id' && k !== 'source'),
        ).toEqual([]);
      }
    });

    it("does not open the staff's channel, or a replaced link's", async () => {
      await checkIn(first);
      expect(await visibleToAnyone(`queue:${SEED.clinicId}`)).toEqual([]);
      const old = key;
      key = (
        (await desk('post', '/tv-link').expect(201)).body as { key: string }
      ).key;
      expect(await visibleToAnyone(`tv:${old}`)).toEqual([]);
    });

    it('keeps the keys themselves unreadable', async () => {
      // No grant or no policy: either way, nothing comes back.
      const read = await t.db
        .transaction(async (tx) => {
          await tx.execute(sql`set local role anon`);
          const rows = await tx.execute(
            sql`select access_key from public.branch_tv_links`,
          );
          return rows.length;
        })
        .catch((e: Error) => {
          expect(String(e.cause)).toMatch(/permission denied/);
          return 0;
        });
      expect(read).toBe(0);
    });
  });
});
