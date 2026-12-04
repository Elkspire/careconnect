import { and, eq } from 'drizzle-orm';
import { notificationLog } from '../src/common/database/schema';
import {
  bookFirstSlot,
  createPatient,
  createTestApp,
  daysAhead,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CRON_SECRET = 'e2e-cron-secret';
const HOUR = 60 * 60 * 1000;

/** "HH:mm" in clinic time (UTC+5), `offsetMs` from now. */
const clinicClock = (offsetMs: number) =>
  new Date(Date.now() + offsetMs + 5 * HOUR).toISOString().slice(11, 16);

/**
 * A branch's quiet hours: what is booked during them is held, then sent by
 * the release job (GET /internal/cron/notifications) once they end.
 */
describe('Quiet hours (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  const previousSecret = process.env.CRON_SECRET;
  const path = `/clinics/${SEED.clinicId}/quiet-hours`;

  const asOwner = () =>
    t.http().put(path).auth(tokens.doctor(), { type: 'bearer' });
  const release = (authorization?: string) => {
    const req = t.http().get('/internal/cron/notifications');
    return authorization ? req.set('Authorization', authorization) : req;
  };
  const bookedRows = (appointmentId: string) =>
    t.db
      .select({
        status: notificationLog.status,
        sendAfter: notificationLog.sendAfter,
      })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.relatedAppointmentId, appointmentId),
          eq(notificationLog.eventType, 'appointment.booked'),
        ),
      );

  beforeAll(async () => {
    // CI has no CRON_SECRET; the release route refuses everything without one.
    process.env.CRON_SECRET = CRON_SECRET;
    t = await createTestApp();
    patient = await createPatient(t, 'Quiet Hours Patient');
  });
  afterAll(async () => {
    // Other suites share the seeded clinic: leave it with no quiet hours.
    await asOwner().send({ quietStart: null, quietEnd: null });
    await releaseAppointments(t, [patient.id]);
    await t.close();
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  });

  it('starts with none', async () => {
    const res = await t
      .http()
      .get(path)
      .auth(tokens.doctor(), { type: 'bearer' })
      .expect(200);
    expect(res.body).toEqual({ quietStart: null, quietEnd: null });
  });

  it.each([
    ['only a start', { quietStart: '22:00', quietEnd: null }],
    ['the same start and end', { quietStart: '22:00', quietEnd: '22:00' }],
    ['a time that is not HH:mm', { quietStart: '10pm', quietEnd: '08:00' }],
  ])('refuses %s', (_name, body) => asOwner().send(body).expect(400));

  it('is the owner’s to set, not the front desk’s', () =>
    t
      .http()
      .put(path)
      .auth(tokens.receptionist(), { type: 'bearer' })
      .send({ quietStart: '22:00', quietEnd: '08:00' })
      .expect(403));

  it('holds a booking made during them, then the release job sends it', async () => {
    const start = clinicClock(-HOUR);
    const end = clinicClock(HOUR);
    const saved = await asOwner()
      .send({ quietStart: start, quietEnd: end })
      .expect(200);
    expect(saved.body).toEqual({ quietStart: start, quietEnd: end });

    const { appointmentId } = await bookFirstSlot(t, patient, daysAhead(12));

    const held = await bookedRows(appointmentId);
    expect(held).toHaveLength(6);
    expect(held.every((r) => r.status === 'queued')).toBe(true);
    // Sent once the quiet hours end, an hour from now (to the minute).
    for (const row of held) {
      const wait = row.sendAfter!.getTime() - Date.now();
      expect(wait).toBeGreaterThan(HOUR - 2 * 60_000);
      expect(wait).toBeLessThanOrEqual(HOUR);
    }

    // Nothing goes out before then, and the route needs the secret.
    await release(`Bearer ${CRON_SECRET}`).expect(200);
    expect(
      (await bookedRows(appointmentId)).every((r) => r.status === 'queued'),
    ).toBe(true);
    await release().expect(401);
    await release('Bearer wrong').expect(401);

    // Once they're over, the next run sends them.
    await t.db
      .update(notificationLog)
      .set({ sendAfter: new Date(Date.now() - 60_000) })
      .where(eq(notificationLog.relatedAppointmentId, appointmentId));
    const run = await release(`Bearer ${CRON_SECRET}`).expect(200);
    expect((run.body as { sent: number }).sent).toBeGreaterThanOrEqual(6);

    const after = await bookedRows(appointmentId);
    expect(after).toHaveLength(6);
    expect(
      after.every((r) => r.status !== 'queued' && r.sendAfter === null),
    ).toBe(true);
  });
});
