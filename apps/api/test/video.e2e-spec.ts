import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { CALL_TOKEN_TTL_SECONDS } from '@careconnect/shared-types';
import {
  appointments,
  auditLog,
  callGuests,
  callTranscriptLines,
  callTranscripts,
} from '../src/common/database/schema';
import { NoShowService } from '../src/modules/booking/no-show.service';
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
  identity: string;
  name: string;
  recordingAllowed: boolean;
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
  // ---- caregivers, recording, ending the call (0075) ----

  const invite = (id: string, who: TestUser, fullName: string) =>
    t
      .http()
      .post(`/video/appointments/${id}/guests`)
      .auth(who.token, { type: 'bearer' })
      .send({ fullName, email: 'caregiver@example.com' });
  const linkOf = async (guestId: string) =>
    (
      await t.db
        .select({ token: callGuests.token })
        .from(callGuests)
        .where(eq(callGuests.id, guestId))
    )[0]!.token;
  const joinAsGuest = (token: string, body: object = {}) =>
    t
      .http()
      .post('/video/guests/session')
      .send({ token, ...body });
  const signals = async (token: string, after: number) =>
    (
      (await poll(token, after).expect(200)).body as {
        signals: { kind: string; from: string; payload: unknown }[];
      }
    ).signals;
  /** A video visit going on now, with a caregiver the patient invited in it. */
  const callWithCaregiver = async (time: string) => {
    const id = await book(time);
    await startIn(id, 0);
    const { guest } = (await invite(id, patient, 'Shazia Imran').expect(201))
      .body as { guest: { id: string; identity: string } };
    const g = (await joinAsGuest(await linkOf(guest.id)).expect(200))
      .body as Call;
    const p = (await join(id, patient).expect(200)).body as Call;
    const d = (await join(id, owner).expect(200)).body as Call;
    return { id, guest, g, p, d };
  };

  it('lets the patient or the doctor text up to two caregivers a link to join', async () => {
    const id = await book('15:00');
    await startIn(id, 0);

    const first = (await invite(id, patient, 'Shazia Imran').expect(201))
      .body as {
      guest: {
        id: string;
        identity: string;
        fullName: string;
        email: string;
        invitedByRole: string;
        delivery: { status: string };
        joinedAt: string | null;
      };
      link: string | null;
    };
    expect(first.guest).toMatchObject({
      identity: `guest:${first.guest.id}`,
      fullName: 'Shazia Imran',
      invitedByRole: 'patient',
      joinedAt: null,
    });
    // No email service in the tests: the sandbox hands the link back.
    expect(first.guest.email).toBe('caregiver@example.com');
    expect(first.guest.delivery.status).toBe('failed');
    const token = await linkOf(first.guest.id);
    if (first.link) expect(first.link).toMatch(new RegExp(`/c/${token}$`));

    await invite(id, owner, 'Imran Qureshi').expect(201);
    expect(
      (await invite(id, patient, 'Third Person').expect(409)).body,
    ).toMatchObject({ code: 'too_many_guests' });
    await invite(id, other, 'Not Theirs').expect(404);
    await t
      .http()
      .post(`/video/appointments/${id}/guests`)
      .auth(patient.token, { type: 'bearer' })
      .send({ fullName: 'Bad Email', email: 'not-an-email' })
      .expect(400);

    // The caregiver joins by the link: no sign-in.
    const call = (await joinAsGuest(token).expect(200)).body as Call & {
      record: unknown;
    };
    expect(call).toMatchObject({
      role: 'caregiver',
      identity: `guest:${first.guest.id}`,
      name: 'Shazia Imran',
      room: `visit-${id}`,
      recordingAllowed: false,
      record: null,
    });
    expect(verifyCallToken(call.token, DEV_SANDBOX_VIDEO_SECRET)).toMatchObject(
      { sub: `guest:${first.guest.id}`, role: 'caregiver' },
    );
    await joinAsGuest(token, { renew: true }).expect(200);
    const caregiverJoins = (await joins(id)).filter(
      (e) => e.actorRole === 'caregiver',
    );
    expect(caregiverJoins).toHaveLength(1);
    expect(caregiverJoins[0]).toMatchObject({ actorUserId: null, clinicId });
    expect(caregiverJoins[0]!.metadata).toMatchObject({
      caregiver: 'Shazia Imran',
    });

    const listed = (
      await t
        .http()
        .get(`/video/appointments/${id}/guests`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200)
    ).body as { guests: { fullName: string; joinedAt: string | null }[] };
    expect(listed.guests.map((g) => [g.fullName, g.joinedAt !== null])).toEqual(
      [
        ['Shazia Imran', true],
        ['Imran Qureshi', false],
      ],
    );
    await joinAsGuest('x'.repeat(24)).expect(404);
    await joinAsGuest('short').expect(400);
  });

  it('sends a message to one person, and cuts a removed caregiver off', async () => {
    const { id, guest, g, p, d } = await callWithCaregiver('15:30');
    const gHello = (
      (await send(g.token, { kind: 'hello' }).expect(201)).body as {
        id: number;
      }
    ).id;
    const pHello = (
      (await send(p.token, { kind: 'hello' }).expect(201)).body as {
        id: number;
      }
    ).id;
    await send(d.token, { kind: 'here', to: guest.identity }).expect(201);

    // The caregiver sees the doctor's "here", from the doctor; the patient doesn't.
    expect(await signals(g.token, gHello)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'here', from: owner.id }),
      ]),
    );
    expect((await signals(p.token, pHello)).map((s) => s.kind)).toEqual([]);

    // Only the patient or the doctor can take them out.
    await t
      .http()
      .delete(`/video/appointments/${id}/guests/${guest.id}`)
      .auth(other.token, { type: 'bearer' })
      .expect(404);
    await t
      .http()
      .delete(`/video/appointments/${id}/guests/${guest.id}`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    // Their token stops working at once, and so does their link.
    expect((await poll(g.token, gHello).expect(403)).body).toMatchObject({
      code: 'call_guest_removed',
    });
    await joinAsGuest(await linkOf(guest.id)).expect(404);
    // Everyone else sees them leave.
    expect(await signals(p.token, pHello)).toEqual([
      expect.objectContaining({ kind: 'bye', from: guest.identity }),
    ]);
  });

  it('records only once the patient and every caregiver asked have agreed', async () => {
    const { id, guest, g, p } = await callWithCaregiver('16:00');
    const ask = (participants: string[], who = owner) =>
      t
        .http()
        .post(`/video/appointments/${id}/recordings`)
        .auth(who.token, { type: 'bearer' })
        .send({ participants });
    const answer = (token: string, recordingId: string, allow: boolean) =>
      t
        .http()
        .post(`/video/call/recordings/${recordingId}/consent`)
        .set('authorization', `Bearer ${token}`)
        .send({ allow });
    const start = (recordingId: string, who = owner) =>
      t
        .http()
        .post(`/video/recordings/${recordingId}/start`)
        .auth(who.token, { type: 'bearer' });

    await ask([patient.id], patient).expect(404);
    expect((await ask([guest.identity]).expect(409)).body).toMatchObject({
      code: 'patient_not_here',
    });
    await ask([patient.id, other.id]).expect(400);

    // A no ends it.
    const first = (await ask([patient.id, guest.identity]).expect(201))
      .body as { id: string; asked: { name: string }[] };
    expect(first.asked.map((a) => a.name)).toEqual([
      'Call Patient',
      'Shazia Imran',
    ]);
    expect((await start(first.id).expect(409)).body).toMatchObject({
      code: 'no_consent',
    });
    await answer(p.token, first.id, true).expect(200);
    await start(first.id).expect(409);
    await answer(g.token, first.id, false).expect(200);
    await start(first.id).expect(409);
    // Nobody can change their answer once it's over.
    expect(
      (await answer(g.token, first.id, true).expect(409)).body,
    ).toMatchObject({ code: 'not_asking' });

    // Everyone says yes: it starts, uploads straight to storage and is saved.
    const second = (await ask([patient.id, guest.identity]).expect(201))
      .body as { id: string };
    await answer(p.token, second.id, true).expect(200);
    await answer(g.token, second.id, true).expect(200);
    await start(second.id, patient).expect(404);
    await start(second.id).expect(200);
    const { url } = (
      await t
        .http()
        .post(`/video/recordings/${second.id}/upload`)
        .auth(owner.token, { type: 'bearer' })
        .send({ mimeType: 'audio/webm' })
        .expect(200)
    ).body as { url: string };
    const finish = () =>
      t
        .http()
        .post(`/video/recordings/${second.id}/finish`)
        .auth(owner.token, { type: 'bearer' })
        .send({ durationSeconds: 42 });
    expect((await finish().expect(409)).body).toMatchObject({
      code: 'not_uploaded',
    });
    const uploaded = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'audio/webm' },
      body: new Uint8Array(2048),
    });
    expect(uploaded.ok).toBe(true);
    await finish().expect(200);

    // The clinic sees who agreed, and can play it (each on the audit trail).
    const listed = (
      await t
        .http()
        .get(`/clinics/${clinicId}/appointments/${id}/recordings`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200)
    ).body as {
      recordings: {
        id: string;
        status: string;
        durationSeconds: number;
        sizeBytes: number;
        consents: { personName: string; role: string }[];
      }[];
    };
    expect(listed.recordings).toHaveLength(1);
    expect(listed.recordings[0]).toMatchObject({
      id: second.id,
      status: 'saved',
      durationSeconds: 42,
      sizeBytes: 2048,
    });
    expect(
      listed.recordings[0]!.consents.map((c) => [c.personName, c.role]).sort(),
    ).toEqual([
      ['Call Patient', 'patient'],
      ['Shazia Imran', 'caregiver'],
    ]);
    const play = (
      await t
        .http()
        .get(
          `/clinics/${clinicId}/appointments/${id}/recordings/${second.id}/url`,
        )
        .auth(owner.token, { type: 'bearer' })
        .expect(200)
    ).body as { url: string };
    expect((await fetch(play.url)).ok).toBe(true);
    const plays = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'call_recording'),
          eq(auditLog.resourceId, id),
        ),
      );
    expect(plays).toHaveLength(2);

    // A practice that doesn't record: no asking.
    await t
      .http()
      .put(`/clinics/${clinicId}/security-settings`)
      .auth(owner.token, { type: 'bearer' })
      .send({
        maskPatientIdentifiers: true,
        autoLockIdle: true,
        recordingConsentPrompt: false,
        requireSecondStep: false,
      })
      .expect(200);
    try {
      expect((await ask([patient.id]).expect(409)).body).toMatchObject({
        code: 'recording_off',
      });
      expect(
        ((await join(id, owner).expect(200)).body as Call).recordingAllowed,
      ).toBe(false);
    } finally {
      await t
        .http()
        .put(`/clinics/${clinicId}/security-settings`)
        .auth(owner.token, { type: 'bearer' })
        .send({
          maskPatientIdentifiers: true,
          autoLockIdle: true,
          recordingConsentPrompt: true,
          requireSecondStep: false,
        })
        .expect(200);
    }
  });

  it('lets the doctor end the call for everyone; a call that connected is no no-show', async () => {
    const { id, guest, p } = await callWithCaregiver('16:30');
    const pHello = (
      (await send(p.token, { kind: 'hello' }).expect(201)).body as {
        id: number;
      }
    ).id;
    const end = (who: TestUser) =>
      t
        .http()
        .post(`/video/appointments/${id}/end`)
        .auth(who.token, { type: 'bearer' });

    await t
      .http()
      .post(`/video/appointments/${id}/connected`)
      .auth(patient.token, { type: 'bearer' })
      .expect(200);
    await end(patient).expect(403);
    await end(owner).expect(200);
    expect(await signals(p.token, pHello)).toEqual([
      expect.objectContaining({ kind: 'end', from: 'server' }),
    ]);

    // The patient's appointments show the call ended (it moves to Past).
    const callEndedAt = async () =>
      (
        (
          await t
            .http()
            .get('/booking/appointments')
            .auth(patient.token, { type: 'bearer' })
            .expect(200)
        ).body as { id: string; callEndedAt: string | null }[]
      ).find((a) => a.id === id)?.callEndedAt;
    expect(await callEndedAt()).not.toBeNull();

    // Only the doctor can open it again.
    expect((await join(id, patient).expect(409)).body).toMatchObject({
      code: 'call_ended',
    });
    expect(
      (await joinAsGuest(await linkOf(guest.id)).expect(409)).body,
    ).toMatchObject({ code: 'call_ended' });
    await join(id, owner).expect(200);
    await join(id, patient).expect(200);
    // Opened again: no longer ended.
    expect(await callEndedAt()).toBeNull();

    // Ended (and past its end) without a desk check-in: still not a no-show.
    await startIn(id, -40 * MINUTE);
    await t.get(NoShowService).markNoShows();
    const [visit] = await t.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, id));
    expect(visit!.status).toBe('booked');
  });
  // ---- live transcript (0080) ----

  it('transcribes only once everyone agreed, keeps each line as its speaker’s, encrypted', async () => {
    const { id, guest, g, p, d } = await callWithCaregiver('14:30');
    const ask = (participants: string[], who = owner) =>
      t
        .http()
        .post(`/video/appointments/${id}/transcripts`)
        .auth(who.token, { type: 'bearer' })
        .send({ participants });
    const answer = (token: string, transcriptId: string, allow: boolean) =>
      t
        .http()
        .post(`/video/call/transcripts/${transcriptId}/consent`)
        .set('authorization', `Bearer ${token}`)
        .send({ allow });
    const start = (transcriptId: string, who = owner) =>
      t
        .http()
        .post(`/video/transcripts/${transcriptId}/start`)
        .auth(who.token, { type: 'bearer' });
    const say = (token: string, transcriptId: string, lines: object[]) =>
      t
        .http()
        .post(`/video/call/transcripts/${transcriptId}/lines`)
        .set('authorization', `Bearer ${token}`)
        .send({ lines });
    const line = (text: string, lang = 'en', lineId = randomUUID()) => ({
      id: lineId,
      lang,
      text,
      spokenAt: new Date().toISOString(),
    });

    await ask([patient.id], patient).expect(404);
    expect((await ask([guest.identity]).expect(409)).body).toMatchObject({
      code: 'patient_not_here',
    });

    // A no ends it, and nothing can be said into it.
    const first = (await ask([patient.id, guest.identity]).expect(201))
      .body as { id: string };
    await answer(p.token, first.id, true).expect(200);
    expect((await start(first.id).expect(409)).body).toMatchObject({
      code: 'no_consent',
    });
    await answer(g.token, first.id, false).expect(200);
    await start(first.id).expect(409);
    expect(
      (await say(p.token, first.id, [line('Hello')]).expect(409)).body,
    ).toMatchObject({ code: 'not_live' });

    // Everyone agrees: live, and each line is its speaker's.
    const second = (await ask([patient.id, guest.identity]).expect(201))
      .body as { id: string };
    await answer(p.token, second.id, true).expect(200);
    await answer(g.token, second.id, true).expect(200);
    await start(second.id, patient).expect(404);
    await start(second.id).expect(200);
    expect((await ask([patient.id]).expect(409)).body).toMatchObject({
      code: 'already_live',
    });

    const repeated = line('How have your headaches been this week?');
    const said = (await say(d.token, second.id, [repeated]).expect(200))
      .body as { lines: { id: string; translation: string | null }[] };
    // No translation service yet: kept as spoken.
    expect(said.lines).toEqual([
      { id: repeated.id, translation: null, translationLang: null },
    ]);
    // A retry is kept once.
    await say(d.token, second.id, [repeated]).expect(200);
    await say(p.token, second.id, [
      line('تقریباً ہر صبح، سر کے پچھلے حصے میں۔', 'ur'),
    ]).expect(200);
    await say(g.token, second.id, [line('He forgets after dinner.')]).expect(
      200,
    );
    await say(p.token, second.id, [{ ...line('x'), lang: 'fr' }]).expect(400);
    await say('not-a-token', second.id, [line('x')]).expect(401);

    // Stored sealed, never as text.
    const stored = await t.db
      .select({ sealed: callTranscriptLines.textSealed })
      .from(callTranscriptLines)
      .where(eq(callTranscriptLines.transcriptId, second.id));
    expect(stored).toHaveLength(3);
    expect(stored.some((s) => s.sealed.includes('headaches'))).toBe(false);

    // Anyone stops it, for everyone.
    await t
      .http()
      .post(`/video/call/transcripts/${second.id}/stop`)
      .set('authorization', `Bearer ${g.token}`)
      .expect(200);
    await say(d.token, second.id, [line('Still there?')]).expect(409);

    // The clinic reads it, in order, with who said what (on the audit trail).
    const listed = (
      await t
        .http()
        .get(`/clinics/${clinicId}/appointments/${id}/transcripts`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200)
    ).body as {
      transcripts: {
        id: string;
        status: string;
        consents: { personName: string }[];
        lines: {
          speakerName: string;
          speakerRole: string;
          lang: string;
          text: string;
        }[];
      }[];
    };
    expect(listed.transcripts).toHaveLength(1);
    expect(listed.transcripts[0]).toMatchObject({
      id: second.id,
      status: 'ended',
    });
    expect(
      listed.transcripts[0]!.lines.map((l) => [l.speakerRole, l.lang, l.text]),
    ).toEqual([
      ['doctor', 'en', 'How have your headaches been this week?'],
      ['patient', 'ur', 'تقریباً ہر صبح، سر کے پچھلے حصے میں۔'],
      ['caregiver', 'en', 'He forgets after dinner.'],
    ]);
    expect(listed.transcripts[0]!.lines[2]!.speakerName).toBe('Shazia Imran');
    expect(
      listed.transcripts[0]!.consents.map((c) => c.personName).sort(),
    ).toEqual(['Call Patient', 'Shazia Imran']);
    const reads = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'call_transcript'),
          eq(auditLog.resourceId, id),
        ),
      );
    expect(reads).toHaveLength(1);
    await t
      .http()
      .get(`/clinics/${clinicId}/appointments/${id}/transcripts`)
      .auth(otherDoctor.token, { type: 'bearer' })
      .expect(403);

    // Ending the call ends a live transcript.
    const third = (await ask([patient.id, guest.identity]).expect(201))
      .body as { id: string };
    await answer(p.token, third.id, true).expect(200);
    await answer(g.token, third.id, true).expect(200);
    await start(third.id).expect(200);
    await t
      .http()
      .post(`/video/appointments/${id}/end`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    const [ended] = await t.db
      .select({ status: callTranscripts.status })
      .from(callTranscripts)
      .where(eq(callTranscripts.id, third.id));
    expect(ended!.status).toBe('ended');
  });
});
