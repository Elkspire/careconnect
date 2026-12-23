import { and, eq } from 'drizzle-orm';
import { CALL_TOKEN_TTL_SECONDS } from '@careconnect/shared-types';
import { appointments, auditLog } from '../src/common/database/schema';
import {
  DEV_SANDBOX_VIDEO_SECRET,
  signCallToken,
  verifyCallToken,
} from '../src/modules/video/video-provider';
import {
  createClinicWithOwner,
  createPatient,
  createPractitioner,
  createTestApp,
  daysAhead,
  releaseAppointments,
  type TestApp,
  type TestUser,
} from './support/app';

const DATE = daysAhead(12);
const at = (hhmm: string) => new Date(`${DATE}T${hhmm}:00+05:00`).toISOString();
const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const MINUTE = 60_000;

interface Call {
  provider: string;
  token: string;
  expiresAt: string;
  url: string | null;
  room: string;
  role: string;
  audioOnly: boolean;
  closesAt: string;
  visit: { id: string; personName: string; practitionerFullName: string };
}

/**
 * Video and audio visits (0074): the visit's doctor and patient get a
 * short-lived token for its room, near the visit's time only. The sandbox
 * passes the two browsers' setup messages along.
 */
describe('Video calls (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let clinicId: string;
  let patient: TestUser;
  let other: TestUser;
  let otherDoctor: TestUser;

  const book = (time: string, visitType = 'video', who = patient) =>
    t
      .http()
      .post('/booking/appointments')
      .auth(who.token, { type: 'bearer' })
      .send({
        subjectType: 'self',
        practitionerId: owner.id,
        clinicId,
        scheduledStart: at(time),
        visitType,
      })
      .expect(201)
      .then((r) => (r.body as { id: string }).id);
  /** Moves a visit so it starts `fromNow` from now (30 minutes long). */
  const startIn = (id: string, fromNow: number) =>
    t.db
      .update(appointments)
      .set({
        scheduledStart: new Date(Date.now() + fromNow),
        scheduledEnd: new Date(Date.now() + fromNow + 30 * MINUTE),
      })
      .where(eq(appointments.id, id));
  const join = (id: string, who: TestUser, body: object = {}) =>
    t
      .http()
      .post(`/video/appointments/${id}/session`)
      .auth(who.token, { type: 'bearer' })
      .send(body);
  const send = (token: string, body: object) =>
    t
      .http()
      .post('/video/sandbox/signals')
      .set('authorization', `Bearer ${token}`)
      .send(body);
  const poll = (token: string, after: number) =>
    t
      .http()
      .get(`/video/sandbox/signals?after=${after}`)
      .set('authorization', `Bearer ${token}`);
  const joins = (id: string) =>
    t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'video_call'),
          eq(auditLog.resourceId, id),
        ),
      );

  beforeAll(async () => {
    t = await createTestApp();
    ({ owner, clinicId } = await createClinicWithOwner(t));
    patient = await createPatient(t, 'Call Patient');
    other = await createPatient(t, 'Call Other');
    otherDoctor = await createPractitioner(t, 'Dr Not Theirs');
    await t
      .http()
      .put(`/clinics/${clinicId}/practitioner-config`)
      .auth(owner.token, { type: 'bearer' })
      .send({
        clinicId,
        visitTypes: [
          { visitType: 'in_clinic', fee: 2000 },
          { visitType: 'video', fee: 1500 },
          { visitType: 'audio', fee: 1000 },
        ],
        slotLengthMinutes: 30,
        timings: Object.fromEntries(
          EVERY_DAY.map((d) => [d, [{ start: '09:00', end: '17:00' }]]),
        ),
      })
      .expect(200);
  });
  afterEach(() => releaseAppointments(t, [patient.id, other.id]));
  afterAll(async () => {
    await t?.close();
  });

  it('gives the patient and the doctor a ten-minute token for the visit’s room', async () => {
    const id = await book('09:00');
    await startIn(id, 10 * MINUTE);

    const mine = (await join(id, patient).expect(200)).body as Call;
    expect(mine).toMatchObject({
      provider: 'sandbox',
      url: null,
      room: `visit-${id}`,
      role: 'patient',
      audioOnly: false,
      visit: { id, personName: 'Call Patient' },
    });
    const left = Date.parse(mine.expiresAt) - Date.now();
    expect(left).toBeGreaterThan((CALL_TOKEN_TTL_SECONDS - 30) * 1000);
    expect(left).toBeLessThanOrEqual(CALL_TOKEN_TTL_SECONDS * 1000);
    expect(verifyCallToken(mine.token, DEV_SANDBOX_VIDEO_SECRET)).toMatchObject(
      {
        sub: patient.id,
        room: `visit-${id}`,
        role: 'patient',
        name: 'Call Patient',
      },
    );

    const doctor = (await join(id, owner).expect(200)).body as Call;
    expect(doctor).toMatchObject({
      role: 'doctor',
      room: `visit-${id}`,
      record: { patientId: patient.id, familyMemberId: null },
    });
    expect((mine as Call & { record: unknown }).record).toBeNull();
    expect(
      verifyCallToken(doctor.token, DEV_SANDBOX_VIDEO_SECRET),
    ).toMatchObject({ sub: owner.id, name: 'Dr Other Clinic' });

    // Each join is on the clinic's audit trail, with the patient's record;
    // renewing a token in the call isn't.
    await join(id, patient, { renew: true }).expect(200);
    const trail = await joins(id);
    expect(trail.map((e) => e.actorRole).sort()).toEqual(['doctor', 'patient']);
    expect(trail.every((e) => e.clinicId === clinicId)).toBe(true);
    expect(trail.every((e) => e.patientId !== null)).toBe(true);
    expect(trail[0]!.action).toBe('view');
  });

  it('is nobody else’s', async () => {
    const id = await book('09:30');
    await startIn(id, 0);
    await join(id, other).expect(404);
    await join(id, otherDoctor).expect(404);
    await t
      .http()
      .post(`/video/appointments/${id}/session`)
      .send({})
      .expect(401);
  });

  it('opens 15 minutes before and closes an hour after the visit, while it’s on', async () => {
    const id = await book('10:00');
    const early = await join(id, patient).expect(409);
    expect(early.body).toMatchObject({ code: 'call_not_open' });
    expect(Date.parse((early.body as { opensAt: string }).opensAt)).toBe(
      Date.parse(at('10:00')) - 15 * MINUTE,
    );

    await startIn(id, 14 * MINUTE);
    await join(id, patient).expect(200);
    await startIn(id, 16 * MINUTE);
    await join(id, patient).expect(409);

    // Ended 59 minutes ago: still open; 61: closed.
    await startIn(id, -89 * MINUTE);
    await join(id, owner).expect(200);
    await startIn(id, -91 * MINUTE);
    expect((await join(id, owner).expect(409)).body).toMatchObject({
      code: 'call_closed',
    });

    await startIn(id, 0);
    await t.db
      .update(appointments)
      .set({ status: 'cancelled' })
      .where(eq(appointments.id, id));
    expect((await join(id, patient).expect(409)).body).toMatchObject({
      code: 'call_closed',
    });
  });

  it('is for video and audio visits only; audio has no camera', async () => {
    const inClinic = await book('11:00', 'in_clinic');
    await startIn(inClinic, 0);
    expect((await join(inClinic, patient).expect(409)).body).toMatchObject({
      code: 'not_a_call',
    });
    await releaseAppointments(t, [patient.id]);

    const audio = await book('11:30', 'audio');
    await startIn(audio, 0);
    const call = (await join(audio, patient).expect(200)).body as Call;
    expect(call.audioOnly).toBe(true);
    expect(
      verifyCallToken(call.token, DEV_SANDBOX_VIDEO_SECRET)?.audioOnly,
    ).toBe(true);
  });

  it('passes setup messages between the two sides of a room only', async () => {
    const id = await book('12:00');
    await startIn(id, 0);
    const p = ((await join(id, patient).expect(200)).body as Call).token;
    const d = ((await join(id, owner).expect(200)).body as Call).token;

    const pHello = (await send(p, { kind: 'hello' }).expect(201)).body as {
      id: number;
    };
    const dHello = (await send(d, { kind: 'hello' }).expect(201)).body as {
      id: number;
    };
    // Each side reads what came after its own hello, never its own.
    const forPatient = (await poll(p, pHello.id).expect(200)).body as {
      signals: { kind: string }[];
    };
    expect(forPatient.signals.map((s) => s.kind)).toEqual(['hello']);
    expect(
      ((await poll(d, dHello.id).expect(200)).body as { signals: unknown[] })
        .signals,
    ).toEqual([]);

    const offer = { type: 'offer', sdp: 'v=0 test' };
    await send(d, { kind: 'offer', payload: offer }).expect(201);
    const after = (await poll(p, pHello.id).expect(200)).body as {
      signals: { kind: string; payload: unknown }[];
    };
    expect(after.signals.at(-1)).toMatchObject({
      kind: 'offer',
      payload: offer,
    });

    // Another visit's call sees none of it.
    await releaseAppointments(t, [patient.id]);
    const elsewhere = await book('13:00', 'video', other);
    await startIn(elsewhere, 0);
    const o = ((await join(elsewhere, other).expect(200)).body as Call).token;
    expect(
      ((await poll(o, 0).expect(200)).body as { signals: unknown[] }).signals,
    ).toEqual([]);
  });

  it('refuses a missing, forged, run-out or oversized message', async () => {
    const id = await book('14:00');
    await startIn(id, 0);
    const p = ((await join(id, patient).expect(200)).body as Call).token;

    await t
      .http()
      .post('/video/sandbox/signals')
      .send({ kind: 'hello' })
      .expect(401);
    await send(`${p}x`, { kind: 'hello' }).expect(401);
    const stale = signCallToken(
      {
        sub: patient.id,
        room: `visit-${id}`,
        name: 'Call Patient',
        role: 'patient',
        audioOnly: false,
      },
      DEV_SANDBOX_VIDEO_SECRET,
      Date.now() - (CALL_TOKEN_TTL_SECONDS + 1) * 1000,
    ).token;
    expect(
      (await send(stale, { kind: 'hello' }).expect(401)).body,
    ).toMatchObject({ code: 'call_token_invalid' });
    await poll(stale, 0).expect(401);

    await send(p, { kind: 'shout' }).expect(400);
    await send(p, {
      kind: 'offer',
      payload: { sdp: 'x'.repeat(40 * 1024) },
    }).expect(400);
  });
});
