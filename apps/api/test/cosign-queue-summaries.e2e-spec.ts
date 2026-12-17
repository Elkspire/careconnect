import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinicalNotes,
  clinicStaff,
  medicalSummaries,
  notificationLog,
  patientAssignments,
  patients,
  visitSummaries,
} from '../src/common/database/schema';
import {
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  daysAhead,
  freeVisitWindow,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const NOTES = `/clinics/${SEED.clinicId}/clinical-notes`;
const DAY = 24 * 60 * 60 * 1000;

interface Queued {
  appointmentId: string;
  patientFullName: string;
  prescribedByName: string;
  items: Array<{ id: string; drugName: string }>;
  allergyWarnings: string[];
  returnReason: string | null;
  returnedByName: string | null;
}
interface Summary {
  hasAccount: boolean;
  email: string | null;
  phone: string | null;
  sent: {
    advice: string | null;
    openedAt: string | null;
    deliveries: Record<string, { status: string; error?: string }>;
  } | null;
}

/**
 * The owner's co-sign queue, and the summary a doctor sends after a visit
 * (0062). Nothing here sends a real message: the texts are answered by a
 * stand-in for Twilio and WhatsApp.
 */
describe('Co-sign queue and visit summaries (e2e)', () => {
  let t: TestApp;
  let junior: TestUser;
  let otherDoctor: TestUser;
  let nurse: TestUser;
  let patient: TestUser;
  let visit: string;
  const extraPatients: string[] = [];

  const call = (method: 'get' | 'post', path: string, token?: string) => {
    const req = t.http()[method](path);
    return token ? req.auth(token, { type: 'bearer' }) : req;
  };
  const note = (path = '') => `${NOTES}/${visit}${path}`;
  const prescribe = (drugName = 'Ibuprofen') =>
    call('post', note('/prescription'), junior.token)
      .send({ items: [{ drugName, dosage: '400mg' }], repeatsSeen: [] })
      .expect(201);
  const queue = async (token = tokens.doctor()) =>
    (await call('get', `${NOTES}/cosign-queue`, token).expect(200)).body as {
      canDecide: boolean;
      prescriptions: Queued[];
    };
  const queued = async (token?: string) =>
    (await queue(token)).prescriptions.find((p) => p.appointmentId === visit);
  const itemIds = async () => (await queued())!.items.map((i) => i.id);

  const addVisit = async (patientId: string) => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        clinicId: SEED.clinicId,
        practitionerId: SEED.doctorId,
        patientId,
        subjectType: 'self',
        ...(await freeVisitWindow(t, new Date(Date.now() - 4 * DAY))),
        status: 'completed',
      })
      .returning();
    return row!.id;
  };

  beforeAll(async () => {
    t = await createTestApp();
    junior = await createPractitioner(t, 'Dr Junior Queue');
    otherDoctor = await createPractitioner(t, 'Dr Other Queue');
    nurse = await createUser();
    await t.db.insert(clinicStaff).values(
      (
        [
          [junior.id, 'junior_doctor'],
          [otherDoctor.id, 'doctor'],
          [nurse.id, 'nurse'],
        ] as const
      ).map(([userId, role]) => ({
        clinicId: SEED.clinicId,
        userId,
        role,
        status: 'active' as const,
      })),
    );
    patient = await createPatient(t, 'Queue Patient');
    await t.db
      .update(patients)
      .set({ dob: '1981-05-06', phone: '+923001112223' })
      .where(eq(patients.id, patient.id));
    await t.db.insert(medicalSummaries).values({
      patientId: patient.id,
      subjectType: 'self',
      allergies: ['Ibuprofen'],
    });
    visit = await addVisit(patient.id);
    await t.db.insert(patientAssignments).values({
      clinicId: SEED.clinicId,
      juniorDoctorUserId: junior.id,
      patientId: patient.id,
    });
    await call('post', NOTES, tokens.doctor())
      .send({ appointmentId: visit, notes: 'Seen', diagnosis: 'Back pain' })
      .expect(201);
  });

  afterAll(async () => {
    await t.db
      .delete(patientAssignments)
      .where(eq(patientAssignments.juniorDoctorUserId, junior.id));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, [patient.id, ...extraPatients]));
    if (extraPatients.length > 0) {
      await t.db.delete(patients).where(inArray(patients.id, extraPatients));
    }
    await t.db
      .delete(clinicStaff)
      .where(
        inArray(clinicStaff.userId, [junior.id, otherDoctor.id, nurse.id]),
      );
    await t.close();
  });

  describe('co-sign queue', () => {
    it('shows the owner everything needed to decide', async () => {
      await prescribe();
      expect((await queue()).canDecide).toBe(true);
      expect(await queued()).toMatchObject({
        patientFullName: 'Queue Patient',
        prescribedByName: 'Dr Junior Queue',
        diagnosis: 'Back pain',
        allergies: ['Ibuprofen'],
        allergyWarnings: ['Ibuprofen'],
        items: [{ drugName: 'Ibuprofen', dosage: '400mg' }],
        returnedAt: null,
      });
    });

    it('shows prescribers only their own, and nurses nothing', async () => {
      expect(await queued(junior.token)).toBeDefined();
      const theirs = await queue(otherDoctor.token);
      expect(theirs).toEqual({ canDecide: false, prescriptions: [] });
      await call('get', `${NOTES}/cosign-queue`, nurse.token).expect(403);
    });

    it('refuses to co-sign a prescription that changed since it was read', async () => {
      const seen = await itemIds();
      await prescribe('Diclofenac');
      for (const path of ['cosign', 'return']) {
        const res = await call(
          'post',
          note(`/prescription/${path}`),
          tokens.doctor(),
        )
          .send({ itemIds: seen, reason: 'Too strong' })
          .expect(409);
        expect(res.body).toMatchObject({ code: 'prescription_changed' });
      }
      await call('post', note('/prescription/cosign'), tokens.doctor())
        .send({})
        .expect(400);
      expect((await queued())!.returnReason).toBeNull();
    });

    it('sends one back with a reason, which the prescriber sees', async () => {
      const ids = await itemIds();
      await call('post', note('/prescription/return'), tokens.doctor())
        .send({ itemIds: ids, reason: '  ' })
        .expect(400);
      await call('post', note('/prescription/return'), junior.token)
        .send({ itemIds: ids, reason: 'No' })
        .expect(403);
      await call('post', note('/prescription/return'), tokens.doctor())
        .send({ itemIds: ids, reason: 'Allergic to NSAIDs' })
        .expect(201);

      expect(await queued(junior.token)).toMatchObject({
        returnReason: 'Allergic to NSAIDs',
        returnedByName: expect.stringContaining('Ayesha') as string,
      });
      // The Today page's card: it's no longer waiting for the owner.
      const waiting = (
        await call('get', `${NOTES}/awaiting-cosign`, tokens.doctor()).expect(
          200,
        )
      ).body as Queued[];
      expect(waiting.map((w) => w.appointmentId)).not.toContain(visit);
      // Nor has it gone to the patient.
      const history = (
        await call(
          'get',
          '/patients/me/clinical-history',
          patient.token,
        ).expect(200)
      ).body as Array<{ appointmentId: string; prescriptionItems: unknown[] }>;
      expect(
        history.find((v) => v.appointmentId === visit)!.prescriptionItems,
      ).toEqual([]);

      // The listener runs after the response.
      await new Promise((r) => setTimeout(r, 500));
      const told = await t.db
        .select({ message: notificationLog.message })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.recipientUserId, junior.id),
            eq(notificationLog.eventType, 'prescription.returned'),
            eq(notificationLog.channel, 'in_app'),
          ),
        );
      expect(told).toHaveLength(1);
      // Why stays on the page: the message may be on a lock screen.
      expect(told[0]!.message).not.toContain('NSAIDs');
    });

    it('waits for the owner again once changed, then goes out', async () => {
      await prescribe('Paracetamol');
      expect(await queued()).toMatchObject({
        returnReason: null,
        items: [{ drugName: 'Paracetamol' }],
      });
      await call('post', note('/prescription/cosign'), tokens.doctor())
        .send({ itemIds: await itemIds() })
        .expect(201);
      expect(await queued()).toBeUndefined();
      const res = await call(
        'post',
        note('/prescription/cosign'),
        tokens.doctor(),
      )
        .send({ itemIds: [visit] })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'not_awaiting_cosign' });
    });

    it('is on the audit trail', async () => {
      const rows = await t.db
        .select({ type: auditLog.resourceType })
        .from(auditLog)
        .where(eq(auditLog.patientId, patient.id));
      expect(rows.map((r) => r.type)).toEqual(
        expect.arrayContaining(['prescription_cosign', 'prescription_return']),
      );
    });
  });

  describe('visit summary', () => {
    const realFetch = global.fetch;
    const texts: string[] = [];
    const env = {
      TWILIO_ACCOUNT_SID: 'test',
      TWILIO_AUTH_TOKEN: 'test',
      TWILIO_SMS_FROM: '+10000000000',
      WEB_ORIGIN: 'https://web.test',
    };
    const before = Object.fromEntries(
      Object.keys(env).map((k) => [k, process.env[k]]),
    );

    beforeAll(() => {
      Object.assign(process.env, env);
      global.fetch = ((url: string, init: { body: unknown }) => {
        if (String(url).includes('api.twilio.com')) {
          texts.push((init.body as URLSearchParams).get('Body')!);
          return Promise.resolve({
            ok: true,
            status: 201,
            json: () => Promise.resolve({ sid: 'SM1' }),
          });
        }
        return realFetch(url, init as RequestInit);
      }) as typeof fetch;
    });
    afterAll(() => {
      global.fetch = realFetch;
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const send = (body: object, token = tokens.doctor(), path?: string) =>
      call('post', path ?? note('/summary'), token).send(body);
    const summary = async () =>
      (await call('get', note('/summary'), tokens.doctor()).expect(200))
        .body as Summary;
    const open = (token: string, birthYear?: number) =>
      call('post', '/visit-summaries/open').send({ token, birthYear });
    const linkToken = () => texts.at(-1)!.split('/v/')[1]!.trim();

    it('needs a signed note, and a doctor', async () => {
      const res = await send({ channels: ['app'] }).expect(409);
      expect(res.body).toMatchObject({ code: 'note_not_signed' });
      await call('get', `/visit-summaries/${visit}`, patient.token).expect(404);

      const current = (await call('get', note(), tokens.doctor()).expect(200))
        .body as { revision: number };
      await call('post', note('/sign'), tokens.doctor())
        .send({ revision: current.revision })
        .expect(200);
      await send({ channels: ['app'] }, nurse.token).expect(403);
      await send({ channels: [] }).expect(400);
      await send({ channels: ['app'], followUpOn: '2020-01-01' }).expect(400);
    });

    it('reaches the patient in the app and by SMS, saying nothing medical', async () => {
      expect(await summary()).toMatchObject({
        hasAccount: true,
        phone: expect.stringContaining('•') as string,
        sent: null,
      });
      const res = await send({
        channels: ['app', 'sms'],
        advice: 'Rest your back',
        followUpOn: daysAhead(14),
      }).expect(200);
      expect(res.body).toMatchObject({
        deliveries: { app: { status: 'sent' }, sms: { status: 'sent' } },
      });
      expect(texts).toHaveLength(1);
      expect(texts[0]).toContain('https://web.test/');
      for (const secret of ['Back pain', 'Paracetamol', 'Rest your back']) {
        expect(texts[0]).not.toContain(secret);
      }
      expect((await summary()).sent).toMatchObject({
        advice: 'Rest your back',
        openedAt: null,
      });
    });

    it('says so when a channel fails', async () => {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      delete process.env.TWILIO_ACCOUNT_SID;
      process.env.TWILIO_ACCOUNT_SID = '';
      try {
        const res = await send({ channels: ['sms'] }).expect(200);
        expect(res.body).toMatchObject({
          deliveries: { sms: { status: 'failed', error: 'not_configured' } },
        });
      } finally {
        process.env.TWILIO_ACCOUNT_SID = sid;
      }
      // Sending by SMS alone leaves how the app's went.
      expect((await summary()).sent!.deliveries).toMatchObject({
        app: { status: 'sent' },
        sms: { status: 'failed' },
      });
    });

    it('opens from the link with the right year of birth, with no sign-in', async () => {
      await send({ channels: ['sms'], advice: 'Rest your back' }).expect(200);
      const token = linkToken();
      expect((await open(token).expect(200)).body).toMatchObject({
        status: 'birth_year',
      });
      const wrong = await open(token, 1980).expect(200);
      expect(wrong.body).toEqual({
        status: 'wrong_year',
        clinicName: expect.any(String) as string,
        attemptsLeft: 4,
      });
      expect((await summary()).sent!.openedAt).toBeNull();
      const right = await open(token, 1981).expect(200);
      expect(right.headers['cache-control']).toBe('no-store');
      expect(right.body).toMatchObject({
        status: 'open',
        summary: {
          patientFullName: 'Queue Patient',
          diagnosis: 'Back pain',
          advice: 'Rest your back',
          medicines: [{ drugName: 'Paracetamol' }],
        },
      });
      expect(JSON.stringify(right.body)).not.toContain('923001112223');
      expect((await summary()).sent!.openedAt).not.toBeNull();
      await open('not-a-real-token', 1981).expect(404);
    });

    it('locks after five wrong years, even all at once, until sent again', async () => {
      const token = linkToken();
      const tries = await Promise.all(
        Array.from({ length: 12 }, (_, i) => open(token, 1940 + i)),
      );
      const wrong = tries.filter(
        (r) => (r.body as { status: string }).status === 'wrong_year',
      );
      expect(wrong.length).toBeLessThanOrEqual(4);
      expect((await open(token, 1981).expect(200)).body).toMatchObject({
        status: 'locked',
      });
      await send({ channels: ['sms'] }).expect(200);
      expect(linkToken()).not.toBe(token);
      await open(token, 1981).expect(404);
      expect((await open(linkToken(), 1981).expect(200)).body).toMatchObject({
        status: 'open',
      });
    });

    it('stops working after it expires', async () => {
      await t.db
        .update(visitSummaries)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(visitSummaries.appointmentId, visit));
      await open(linkToken(), 1981).expect(404);
    });

    it('is on the signed-in patient’s own page, and no one else’s', async () => {
      const mine = await call(
        'get',
        `/visit-summaries/${visit}`,
        patient.token,
      ).expect(200);
      expect(mine.body).toMatchObject({ diagnosis: 'Back pain' });
      const stranger = await createPatient(t, 'Summary Stranger');
      await call('get', `/visit-summaries/${visit}`, stranger.token).expect(
        404,
      );
      await call('get', `/visit-summaries/${visit}`).expect(401);
    });

    it('holds back a prescription changed since and not co-signed', async () => {
      await prescribe('Naproxen');
      const mine = await call(
        'get',
        `/visit-summaries/${visit}`,
        patient.token,
      ).expect(200);
      expect(mine.body).toMatchObject({
        medicinesPending: true,
        medicines: [],
      });
      const res = await send({ channels: ['app'] }).expect(409);
      expect(res.body).toMatchObject({ code: 'awaiting_cosign' });
    });

    it('emails a patient with no mobile number, and needs an address', async () => {
      const register = async (email: string | null) => {
        const [row] = await t.db
          .insert(patients)
          .values({ id: randomUUID(), fullName: 'Desk Email', email })
          .returning();
        extraPatients.push(row!.id);
        const theirs = await addVisit(row!.id);
        await t.db.insert(clinicalNotes).values({
          appointmentId: theirs,
          patientId: row!.id,
          practitionerId: SEED.doctorId,
          notes: 'Seen',
          signedAt: new Date(),
        });
        return `${NOTES}/${theirs}/summary`;
      };
      const path = await register(`summary.${Date.now()}@example.com`);
      const shown = await call('get', path, tokens.doctor()).expect(200);
      expect(shown.body).toMatchObject({
        email: 'su***@example.com',
        phone: null,
      });
      const res = await send(
        { channels: ['email'] },
        tokens.doctor(),
        path,
      ).expect(200);
      // Sent or not, depending on whether this machine has SMTP: never refused.
      expect(res.body).toMatchObject({
        deliveries: { email: { at: expect.any(String) as string } },
      });

      const none = await send(
        { channels: ['email'] },
        tokens.doctor(),
        await register(null),
      ).expect(409);
      expect(none.body).toMatchObject({ code: 'no_email' });
    });

    it('texts a patient the clinic registered, who has no sign-in', async () => {
      const [registered] = await t.db
        .insert(patients)
        .values({
          id: randomUUID(),
          fullName: 'Desk Summary',
          phone: '+923004445556',
        })
        .returning();
      extraPatients.push(registered!.id);
      const theirs = await addVisit(registered!.id);
      await t.db.insert(clinicalNotes).values({
        appointmentId: theirs,
        patientId: registered!.id,
        practitionerId: SEED.doctorId,
        notes: 'Seen',
        signedAt: new Date(),
      });
      const path = `${NOTES}/${theirs}/summary`;
      const noApp = await send(
        { channels: ['app'] },
        tokens.doctor(),
        path,
      ).expect(409);
      expect(noApp.body).toMatchObject({ code: 'no_account' });
      const res = await send(
        { channels: ['sms'] },
        tokens.doctor(),
        path,
      ).expect(200);
      expect(res.body).toMatchObject({
        deliveries: { sms: { status: 'sent' } },
      });
      const logged = await t.db
        .select({ to: notificationLog.recipientUserId })
        .from(notificationLog)
        .where(eq(notificationLog.relatedAppointmentId, theirs));
      expect(logged).toEqual([{ to: null }]);
      // No date of birth on file: nothing to ask for.
      expect((await open(linkToken()).expect(200)).body).toMatchObject({
        status: 'open',
      });
    });
  });
});
