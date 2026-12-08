import { eq, sql } from 'drizzle-orm';
import { waitlistEntries } from '../src/common/database/schema';
import {
  bookFirstSlot,
  createClinicWithOwner,
  createPatient,
  createTestApp,
  daysAhead,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const DATE = daysAhead(14);
const topic = (branchId: string) => `queue:${branchId}`;

/**
 * The live queue (0038_live_queue.sql): changes to a branch's appointments,
 * waitlist and vitals send a data-free "changed" signal on the private
 * Realtime channel queue:<branch id>, and only that branch's active staff
 * may receive it.
 *
 * Needs the local Realtime service running (it creates realtime.messages and
 * its daily partitions); `supabase start` without `-x realtime`.
 */
describe('Live queue (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let waiting: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Live Queue Patient');
    waiting = await createPatient(t, 'Live Queue Waitlist');
    otherClinic = await createClinicWithOwner(t);
  });
  // Frees each test's slot, so the next booking isn't refused.
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    await releaseAppointments(t, [patient.id]);
    await t.db
      .delete(waitlistEntries)
      .where(eq(waitlistEntries.patientId, waiting.id));
    await t.close();
  });

  /** The database clock, so "since" can't be thrown off by clock skew. */
  const dbNow = async (): Promise<string> => {
    const [row] = await t.db.execute<{ now: string }>(
      sql`select now()::text as now`,
    );
    return row!.now;
  };

  /** Signals sent to a branch's channel since `since`, by what changed. */
  const signals = async (branchId: string, since: string) =>
    t.db.execute<{ event: string; private: boolean; source: string }>(sql`
      select event, private, payload->>'source' as source
      from realtime.messages
      where topic = ${topic(branchId)} and inserted_at >= ${since}::timestamptz
    `);

  /**
   * How many of a channel's signals `userId` can read, checked the way
   * Realtime checks a private channel: as the signed-in user (role
   * authenticated, their JWT claims) with realtime.topic() set to the
   * channel. Rolled back, so it leaves nothing behind.
   */
  const visibleTo = async (userId: string, branchId: string) => {
    let count = -1;
    await t.db
      .transaction(async (tx) => {
        await tx.execute(sql`set local role authenticated`);
        await tx.execute(sql`select
          set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true),
          set_config('realtime.topic', ${topic(branchId)}, true)`);
        const [row] = await tx.execute<{ count: number }>(sql`
          select count(*)::int as count from realtime.messages
          where topic = ${topic(branchId)}
        `);
        count = row!.count;
        tx.rollback();
      })
      .catch((error: unknown) => {
        // drizzle's rollback() ends the transaction by throwing.
        if (!(error instanceof Error && /rollback/i.test(error.message))) {
          throw error;
        }
      });
    return count;
  };

  describe('sends a signal to the branch when', () => {
    it('a patient books', async () => {
      const since = await dbNow();
      await bookFirstSlot(t, patient, DATE);
      expect(await signals(SEED.clinicId, since)).toContainEqual({
        event: 'changed',
        private: true,
        source: 'appointments',
      });
    });

    it('the front desk checks a patient in', async () => {
      const { appointmentId } = await bookFirstSlot(t, patient, DATE);
      const since = await dbNow();
      await t
        .http()
        .post(`/clinics/${SEED.clinicId}/check-in`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .send({ appointmentId })
        .expect(201);
      expect(await signals(SEED.clinicId, since)).toContainEqual(
        expect.objectContaining({ source: 'appointments' }),
      );
    });

    it('a patient moves to the next stage', async () => {
      const { appointmentId } = await bookFirstSlot(t, patient, DATE);
      await t
        .http()
        .post(`/clinics/${SEED.clinicId}/check-in`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .send({ appointmentId })
        .expect(201);
      const since = await dbNow();
      await t
        .http()
        .post(`/clinics/${SEED.clinicId}/appointments/${appointmentId}/stage`)
        .auth(tokens.receptionist(), { type: 'bearer' })
        .send({ stage: 'vitals', from: 'waiting' })
        .expect(201);
      expect(await signals(SEED.clinicId, since)).toContainEqual(
        expect.objectContaining({ source: 'appointments' }),
      );
    });

    it('vitals are recorded', async () => {
      const { appointmentId } = await bookFirstSlot(t, patient, DATE);
      const since = await dbNow();
      await t
        .http()
        .put(`/clinics/${SEED.clinicId}/appointments/${appointmentId}/vitals`)
        .auth(tokens.doctor(), { type: 'bearer' })
        .send({ pulseBpm: 72 })
        .expect(200);
      expect(await signals(SEED.clinicId, since)).toContainEqual(
        expect.objectContaining({ source: 'vitals' }),
      );
    });

    it('someone joins the waitlist', async () => {
      const since = await dbNow();
      await t
        .http()
        .post('/booking/waitlist')
        .auth(waiting.token, { type: 'bearer' })
        .send({
          subjectType: 'self',
          practitionerId: SEED.doctorId,
          clinicId: SEED.clinicId,
          requestedDate: DATE,
        })
        .expect(201);
      expect(await signals(SEED.clinicId, since)).toContainEqual(
        expect.objectContaining({ source: 'waitlist_entries' }),
      );
    });
  });

  it('carries no patient data', async () => {
    const since = await dbNow();
    await bookFirstSlot(t, patient, DATE);
    const rows = await t.db.execute<{
      id: string;
      payload: Record<string, unknown>;
    }>(sql`
      select id::text as id, payload from realtime.messages
      where topic = ${topic(SEED.clinicId)} and inserted_at >= ${since}::timestamptz
    `);
    expect(rows.length).toBeGreaterThan(0);
    for (const { id, payload } of rows) {
      // Only which table changed: no patient, appointment or status.
      // realtime.send adds the message's own id; nothing else is allowed.
      const { id: messageId, ...rest } = payload;
      expect(rest).toEqual({ source: expect.any(String) as unknown });
      if (messageId !== undefined) expect(messageId).toBe(id);
    }
  });

  it('leaves other branches’ channels alone', async () => {
    const since = await dbNow();
    await bookFirstSlot(t, patient, DATE);
    expect(await signals(otherClinic.clinicId, since)).toHaveLength(0);
  });

  describe('who can receive a branch’s signals', () => {
    beforeAll(async () => {
      // Something on each channel to (not) see.
      await bookFirstSlot(t, patient, DATE);
      await t.db.execute(
        sql`select realtime.send('{"source":"test"}'::jsonb, 'changed', ${topic(otherClinic.clinicId)}, true)`,
      );
    });

    it('the branch’s owner and receptionist', async () => {
      expect(await visibleTo(SEED.doctorId, SEED.clinicId)).toBeGreaterThan(0);
      expect(
        await visibleTo(SEED.receptionistId, SEED.clinicId),
      ).toBeGreaterThan(0);
    });

    it('another clinic’s owner gets their own branch’s, and not this one’s', async () => {
      const otherId = otherClinic.owner.id;
      expect(await visibleTo(otherId, otherClinic.clinicId)).toBeGreaterThan(0);
      expect(await visibleTo(otherId, SEED.clinicId)).toBe(0);
    });

    it('not this branch’s staff from the other branch’s channel', async () => {
      expect(await visibleTo(SEED.doctorId, otherClinic.clinicId)).toBe(0);
    });

    it('not a patient, even one with bookings there', async () => {
      expect(await visibleTo(SEED.patientId, SEED.clinicId)).toBe(0);
      expect(await visibleTo(patient.id, SEED.clinicId)).toBe(0);
    });

    it('not staff who were removed', async () => {
      await t.db.execute(sql`
        update public.branch_staff set status = 'revoked'
        where branch_id = ${SEED.clinicId} and user_id = ${SEED.receptionistId}
      `);
      try {
        expect(await visibleTo(SEED.receptionistId, SEED.clinicId)).toBe(0);
      } finally {
        await t.db.execute(sql`
          update public.branch_staff set status = 'active'
          where branch_id = ${SEED.clinicId} and user_id = ${SEED.receptionistId}
        `);
      }
    });
  });

  it('browsers can’t send on a branch’s channel', async () => {
    const error: unknown = await t.db
      .transaction(async (tx) => {
        await tx.execute(sql`set local role authenticated`);
        await tx.execute(sql`select
          set_config('request.jwt.claims', ${JSON.stringify({ sub: SEED.doctorId, role: 'authenticated' })}, true),
          set_config('realtime.topic', ${topic(SEED.clinicId)}, true)`);
        await tx.execute(sql`
          insert into realtime.messages (topic, extension, event, payload, private)
          values (${topic(SEED.clinicId)}, 'broadcast', 'changed', '{}'::jsonb, true)
        `);
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    // drizzle wraps it as "Failed query: ..."; Postgres's reason is the cause.
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).cause)).toMatch(
      /row-level security|permission denied/,
    );
  });
});
