import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  clinics,
  clinicStaff,
  notificationLog,
  notificationPreferences,
  patients,
  practitioners,
  scheduledEmails,
} from '../src/common/database/schema';
import {
  bookFirstSlot,
  createClinicWithOwner,
  createPatient,
  createUser,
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
const DAY = 24 * HOUR;
const C = `/clinics/${SEED.clinicId}/scheduled-emails`;

/** "HH:mm" in clinic time (UTC+5), `offsetMs` from now. */
const clinicClock = (offsetMs: number) =>
  new Date(Date.now() + offsetMs + 5 * HOUR).toISOString().slice(11, 16);

interface Recipient {
  patientId: string;
  name: string;
  email: string | null;
  status: string;
  inApp: boolean;
  sendAfter: string | null;
  smsStatus: string | null;
  smsError: string | null;
}
interface Detail {
  id: string;
  subject: string;
  status: string;
  waiting: number;
  sent: number;
  failed: number;
  emails: number;
  sms: number;
  recipientCount: number;
  preview: string;
  recipients: Recipient[];
}

/** A clinic's emails to its patients: scheduled, previewed, cancelled (0079). */
describe('Scheduled emails (e2e)', () => {
  let t: TestApp;
  let ayesha: TestUser;
  let bilal: TestUser;
  let stranger: TestUser;
  let billing: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string } | undefined;
  const tag = randomUUID().slice(0, 6);
  const previousSecret = process.env.CRON_SECRET;

  const as = (method: 'get' | 'post', path = '', token = tokens.doctor()) =>
    t.http()[method](`${C}${path}`).auth(token, { type: 'bearer' });
  const schedule = (body: object, token?: string) =>
    as('post', '', token).send({
      subject: 'Flu shots are in',
      body: 'Dear {name}, flu shots are now available.',
      ...body,
    });
  const copies = (id: string) =>
    t.db
      .select({
        channel: notificationLog.channel,
        status: notificationLog.status,
        sendAfter: notificationLog.sendAfter,
        recipientUserId: notificationLog.recipientUserId,
        message: notificationLog.message,
        error: notificationLog.error,
      })
      .from(notificationLog)
      .where(eq(notificationLog.scheduledEmailId, id));
  const feed = async (user: TestUser) =>
    (
      (
        await t
          .http()
          .get('/notifications/mine')
          .auth(user.token, { type: 'bearer' })
          .expect(200)
      ).body as Array<{ eventType: string; message: string }>
    ).filter((n) => n.eventType === 'clinic.email');
  const setPrefs = (user: TestUser, prefs: object) =>
    t
      .http()
      .put('/notifications/preferences')
      .auth(user.token, { type: 'bearer' })
      .send({
        appointmentReminders: true,
        medicineReminders: true,
        labResults: true,
        sms: true,
        whatsapp: true,
        email: true,
        quietStart: null,
        quietEnd: null,
        ...prefs,
      })
      .expect(200);

  beforeAll(async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    t = await createTestApp();
    ayesha = await createPatient(t, `Ayesha Sched ${tag}`);
    bilal = await createPatient(t, `Bilal Sched ${tag}`);
    stranger = await createPatient(t, `Stranger Sched ${tag}`);
    await bookFirstSlot(t, ayesha, daysAhead(20));
    await bookFirstSlot(t, bilal, daysAhead(21));
    billing = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: billing.id,
      role: 'billing',
      status: 'active',
    });
  });
  afterAll(async () => {
    const people = [ayesha.id, bilal.id, stranger.id];
    await t.db
      .delete(scheduledEmails)
      .where(eq(scheduledEmails.createdBy, SEED.doctorId));
    await t.db
      .delete(notificationPreferences)
      .where(inArray(notificationPreferences.userId, people));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, billing.id));
    await releaseAppointments(t, people);
    if (otherClinic) {
      // Not left in the directory, where other suites count listings.
      await t.db.delete(clinics).where(eq(clinics.id, otherClinic.clinicId));
      await t.db
        .delete(practitioners)
        .where(eq(practitioners.id, otherClinic.owner.id));
    }
    await t.close();
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  });
  const setPhone = (user: TestUser, phone: string | null) =>
    t.db.update(patients).set({ phone }).where(eq(patients.id, user.id));
  afterEach(() =>
    t.db
      .delete(notificationPreferences)
      .where(inArray(notificationPreferences.userId, [ayesha.id, bilal.id])),
  );

  it('finds the clinic’s own patients, not others', async () => {
    const res = await as('get', `/recipients?q=Sched ${tag}`).expect(200);
    expect(
      (res.body as Array<{ patientId: string }>).map((r) => r.patientId).sort(),
    ).toEqual([ayesha.id, bilal.id].sort());
    await as('get', '/recipients?q=a').expect(400);
  });

  it('schedules, previews and cancels', async () => {
    const sendAt = new Date(Date.now() + 2 * DAY).toISOString();
    const created = (
      await schedule({ patientIds: [ayesha.id, bilal.id], sendAt }).expect(201)
    ).body as Detail;
    expect(created).toMatchObject({
      subject: 'Flu shots are in',
      status: 'scheduled',
      recipientCount: 2,
      waiting: 2,
      emails: 2,
    });
    // The preview is a real copy: their name in, the signature at the end.
    expect(created.preview).toMatch(/^Dear (Ayesha|Bilal) Sched/);
    expect(created.preview).toMatch(/\n\n— .+, .+$/);
    expect(created.recipients.map((r) => [r.status, r.inApp])).toEqual([
      ['queued', true],
      ['queued', true],
    ]);

    const rows = await copies(created.id);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.status === 'queued')).toBe(true);
    expect(rows.every((r) => r.sendAfter!.toISOString() === sendAt)).toBe(true);

    // Not in the app until it goes.
    expect(await feed(ayesha)).toEqual([]);

    // Listed, and the release job leaves it alone until it's due.
    const list = (await as('get').expect(200)).body as Detail[];
    expect(list.find((e) => e.id === created.id)).toMatchObject({
      status: 'scheduled',
      waiting: 2,
    });
    await t
      .http()
      .get('/internal/cron/notifications')
      .set('Authorization', `Bearer ${CRON_SECRET}`)
      .expect(200);
    expect((await copies(created.id)).every((r) => r.status === 'queued')).toBe(
      true,
    );

    const cancelled = await as('post', `/${created.id}/cancel`).expect(200);
    expect(cancelled.body).toEqual({ id: created.id, cancelled: 4 });
    expect(
      (await copies(created.id)).every((r) => r.status === 'cancelled'),
    ).toBe(true);
    expect(
      ((await as('get', `/${created.id}`).expect(200)).body as Detail).status,
    ).toBe('cancelled');
    const again = await as('post', `/${created.id}/cancel`).expect(409);
    expect((again.body as { code: string }).code).toBe('already_cancelled');
    expect(await feed(ayesha)).toEqual([]);
  });

  it('sends now, and then it can’t be cancelled', async () => {
    const created = (await schedule({ patientIds: [ayesha.id] }).expect(201))
      .body as Detail;
    // No SMTP in e2e: the email copy fails, the app's goes.
    expect(created.status).toBe('sent');
    const rows = await copies(created.id);
    expect(rows.map((r) => [r.channel, r.status]).sort()).toEqual([
      ['email', 'failed'],
      ['in_app', 'sent'],
    ]);
    const inApp = await feed(ayesha);
    expect(inApp).toHaveLength(1);
    expect(inApp[0]!.message).toMatch(/^Dear Ayesha Sched/);

    const res = await as('post', `/${created.id}/cancel`).expect(409);
    expect((res.body as { code: string }).code).toBe('already_sent');
  });

  it('holds a copy until the patient’s quiet hours end', async () => {
    const sendAt = new Date(Date.now() + DAY);
    // Quiet from an hour before to an hour after that time of day.
    await setPrefs(ayesha, {
      quietStart: clinicClock(-HOUR),
      quietEnd: clinicClock(HOUR),
    });
    const created = (
      await schedule({
        patientIds: [ayesha.id, bilal.id],
        sendAt: sendAt.toISOString(),
      }).expect(201)
    ).body as Detail;
    const held = created.recipients.find((r) => r.patientId === ayesha.id)!;
    const wait = new Date(held.sendAfter!).getTime() - sendAt.getTime();
    expect(wait).toBeGreaterThan(HOUR - 2 * 60_000);
    expect(wait).toBeLessThanOrEqual(HOUR);
    const onTime = created.recipients.find((r) => r.patientId === bilal.id)!;
    expect(onTime.sendAfter).toBe(sendAt.toISOString());
  });

  it('skips email for someone who turned it off, and says when nobody is left', async () => {
    await t.db
      .update(patients)
      .set({ phone: '+923001234567' })
      .where(eq(patients.id, bilal.id));
    await setPrefs(bilal, { email: false });

    const res = await schedule({ patientIds: [bilal.id] }).expect(400);
    expect((res.body as { code: string }).code).toBe('nobody_to_email');

    const sendAt = new Date(Date.now() + DAY).toISOString();
    const created = (
      await schedule({ patientIds: [ayesha.id, bilal.id], sendAt }).expect(201)
    ).body as Detail;
    expect(created.emails).toBe(1);
    expect(
      created.recipients.find((r) => r.patientId === bilal.id),
    ).toMatchObject({ status: 'in_app_only', inApp: true, email: null });
  });

  it.each([
    [
      'a time that has passed',
      { sendAt: new Date(Date.now() - HOUR).toISOString() },
      'send_at_past',
    ],
    [
      'a time too far ahead',
      { sendAt: new Date(Date.now() + 120 * DAY).toISOString() },
      'send_at_too_far',
    ],
  ])('refuses %s', async (_name, body, code) => {
    const res = await schedule({ patientIds: [ayesha.id], ...body }).expect(
      400,
    );
    expect((res.body as { code: string }).code).toBe(code);
  });

  it('refuses a time with no offset, and an empty list', async () => {
    await schedule({
      patientIds: [ayesha.id],
      sendAt: '2027-01-05T10:00',
    }).expect(400);
    await schedule({ patientIds: [] }).expect(400);
  });

  it('only writes to patients who visited this clinic', async () => {
    const res = await schedule({ patientIds: [ayesha.id, stranger.id] }).expect(
      404,
    );
    expect((res.body as { code: string }).code).toBe('not_your_patient');
  });

  it('is for staff who may message patients', async () => {
    await as('get', '', billing.token).expect(403);
    await schedule({ patientIds: [ayesha.id] }, billing.token).expect(403);
    await as('get', '', tokens.patient()).expect(403);
  });

  it('keeps other clinics’ emails out of reach', async () => {
    const created = (
      await schedule({
        patientIds: [ayesha.id],
        sendAt: new Date(Date.now() + DAY).toISOString(),
      }).expect(201)
    ).body as Detail;
    const other = await createClinicWithOwner(t);
    otherClinic = other;
    const path = `/clinics/${other.clinicId}/scheduled-emails/${created.id}`;
    await t
      .http()
      .get(path)
      .auth(other.owner.token, { type: 'bearer' })
      .expect(404);
    await t
      .http()
      .post(`${path}/cancel`)
      .auth(other.owner.token, { type: 'bearer' })
      .expect(404);
    expect(
      (
        await t.db
          .select({ id: scheduledEmails.id })
          .from(scheduledEmails)
          .where(
            and(
              eq(scheduledEmails.id, created.id),
              eq(scheduledEmails.clinicId, SEED.clinicId),
            ),
          )
      ).length,
    ).toBe(1);
  });

  describe('also by SMS', () => {
    beforeEach(async () => {
      await setPhone(ayesha, null);
      await setPhone(bilal, '+923001234567');
    });
    afterEach(() => setPhone(bilal, null));

    it('texts those with a number, and cancel stops the texts too', async () => {
      const sendAt = new Date(Date.now() + 2 * DAY).toISOString();
      const created = (
        await schedule({
          patientIds: [ayesha.id, bilal.id],
          sendAt,
          alsoSms: true,
        }).expect(201)
      ).body as Detail;
      expect(created).toMatchObject({ sms: 1, emails: 2, waiting: 3 });
      const byId = (id: string) =>
        created.recipients.find((r) => r.patientId === id)!;
      expect(byId(bilal.id).smsStatus).toBe('queued');
      expect(byId(ayesha.id).smsStatus).toBeNull();
      // The text leads with the subject: there is no subject line in an SMS.
      const sms = (await copies(created.id)).find((r) => r.channel === 'sms')!;
      expect(sms.recipientUserId).toBe(bilal.id);

      const cancelled = await as('post', `/${created.id}/cancel`).expect(200);
      expect((cancelled.body as { cancelled: number }).cancelled).toBe(5);
      expect(
        (await copies(created.id)).every((r) => r.status === 'cancelled'),
      ).toBe(true);
    });

    it('keeps why a text failed, and the clinic sees it', async () => {
      // No SMS provider in e2e: it is never tried, and says so.
      const created = (
        await schedule({ patientIds: [bilal.id], alsoSms: true }).expect(201)
      ).body as Detail;
      const sms = (await copies(created.id)).find((r) => r.channel === 'sms')!;
      expect(sms).toMatchObject({ status: 'failed', error: 'not_configured' });
      const detail = (await as('get', `/${created.id}`).expect(200))
        .body as Detail;
      expect(detail.recipients[0]).toMatchObject({
        smsStatus: 'failed',
        smsError: 'not_configured',
      });

      // A provider's refusal is listed; a channel that isn't set up is counted.
      await t.db.insert(notificationLog).values({
        eventType: 'clinic.email',
        channel: 'sms',
        status: 'failed',
        error: 'twilio_http_500',
        scheduledEmailId: created.id,
        recipientUserId: bilal.id,
        recipient: { userId: bilal.id, phone: '+923001234567' },
      });
      const problems = (
        await t
          .http()
          .get(`/clinics/${SEED.clinicId}/delivery-problems`)
          .auth(tokens.doctor(), { type: 'bearer' })
          .expect(200)
      ).body as {
        failed: Array<{ channel: string; error: string; patientName: string }>;
        notAttempted: number;
      };
      expect(problems.failed).toContainEqual(
        expect.objectContaining({
          channel: 'sms',
          error: 'twilio_http_500',
          patientName: `Bilal Sched ${tag}`,
        }),
      );
      expect(problems.failed.some((f) => f.error === 'not_configured')).toBe(
        false,
      );
      expect(problems.notAttempted).toBeGreaterThanOrEqual(1);
    });

    it('refuses a letter too long to text', async () => {
      await schedule({
        patientIds: [bilal.id],
        body: 'x'.repeat(601),
        alsoSms: true,
      }).expect(400);
    });

    it('shows delivery problems only to staff who may message patients', async () => {
      const path = `/clinics/${SEED.clinicId}/delivery-problems`;
      await t
        .http()
        .get(path)
        .auth(billing.token, { type: 'bearer' })
        .expect(403);
      await t
        .http()
        .get(path)
        .auth(tokens.patient(), { type: 'bearer' })
        .expect(403);
    });
  });
});
