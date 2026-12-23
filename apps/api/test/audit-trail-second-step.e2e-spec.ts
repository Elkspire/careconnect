import { and, eq, inArray } from 'drizzle-orm';
import {
  auditLog,
  clinics,
  clinicStaff,
  organisationSettings,
  staffAuthenticators,
  trustedDevices,
} from '../src/common/database/schema';
import {
  createTestApp,
  createUser,
  setUpAuthenticator,
  totpCode,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const FROM_DESK = {
  'x-client-ip': '39.40.12.7',
  'x-client-user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
};

interface TrailEntry {
  id: string;
  actorUserId: string;
  actorName: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  metadata: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
}

describe('Audit trail and the second sign-in step (e2e)', () => {
  let t: TestApp;
  let staff: TestUser;
  let staffRowId: string;
  let organisationId: string;

  const setSecondStep = async (on: boolean) => {
    await t.db
      .insert(organisationSettings)
      .values({ organisationId, requireSecondStep: on })
      .onConflictDoUpdate({
        target: organisationSettings.organisationId,
        set: { requireSecondStep: on },
      });
  };

  beforeAll(async () => {
    t = await createTestApp();
    staff = await createUser();
    const [row] = await t.db
      .insert(clinicStaff)
      .values({
        clinicId: SEED.clinicId,
        userId: staff.id,
        role: 'receptionist',
        status: 'active',
        fullName: 'Kamran Ali',
      })
      .returning({ id: clinicStaff.id });
    staffRowId = row!.id;
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = branch!.organisationId;
    // Start from the default, whatever an earlier run left behind.
    await setSecondStep(false);
  });
  afterAll(async () => {
    // Other suites sign the seeded owner in without an authenticator.
    await t.db
      .delete(organisationSettings)
      .where(eq(organisationSettings.organisationId, organisationId));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, staff.id));
    await t.close();
  });

  const as = (token: string, headers: Record<string, string> = {}) => ({
    get: (path: string) =>
      t.http().get(path).auth(token, { type: 'bearer' }).set(headers),
    post: (path: string, body?: object) =>
      t
        .http()
        .post(path)
        .auth(token, { type: 'bearer' })
        .set(headers)
        .send(body),
    put: (path: string, body: object) =>
      t
        .http()
        .put(path)
        .auth(token, { type: 'bearer' })
        .set(headers)
        .send(body),
    delete: (path: string) =>
      t.http().delete(path).auth(token, { type: 'bearer' }).set(headers),
  });
  const owner = () => as(tokens.doctor(), FROM_DESK);
  const trail = async (query = '') =>
    (await owner().get(`${CLINIC}/audit-log${query}`).expect(200)).body as {
      entries: TrailEntry[];
      nextBefore: string | null;
    };

  describe('second sign-in step', () => {
    afterEach(async () => {
      await setSecondStep(false);
      await t.db
        .delete(trustedDevices)
        .where(eq(trustedDevices.userId, staff.id));
      await t.db
        .delete(staffAuthenticators)
        .where(eq(staffAuthenticators.userId, staff.id));
    });

    it('is off until the owner switches it on', async () => {
      await as(staff.token).get(`${CLINIC}/today`).expect(200);
      const settings = await owner()
        .get(`${CLINIC}/security-settings`)
        .expect(200);
      expect(settings.body).toMatchObject({ requireSecondStep: false });
    });

    it('stops a fresh SMS sign-in on a new device, and says why', async () => {
      await setSecondStep(true);
      const res = await as(staff.token).get(`${CLINIC}/today`).expect(403);
      expect(res.body).toMatchObject({ code: 'second_step_required' });

      const me = await as(staff.token).get('/me').expect(200);
      expect(
        (
          me.body as {
            clinicStaff: Array<{
              clinicId: string;
              secondStepRequired: boolean;
            }>;
          }
        ).clinicStaff.find((s) => s.clinicId === SEED.clinicId),
      ).toMatchObject({ secondStepRequired: true });
    });

    it('sets up an authenticator once, then remembers each device it verified', async () => {
      const { secret, deviceToken } = await setUpAuthenticator(t, staff);
      expect(
        (await as(staff.token).get('/me/authenticator').expect(200)).body,
      ).toEqual({
        enrolled: true,
      });
      // Once set up, only the owner can replace it.
      await as(staff.token).post('/me/authenticator').expect(409);

      await setSecondStep(true);
      // A later SMS sign-in on that device carries its token.
      await as(staff.token, { 'x-cc-device': deviceToken })
        .get(`${CLINIC}/today`)
        .expect(200);
      const me = await as(staff.token, { 'x-cc-device': deviceToken })
        .get('/me')
        .expect(200);
      expect(
        (
          me.body as {
            clinicStaff: Array<{
              clinicId: string;
              secondStepRequired: boolean;
            }>;
          }
        ).clinicStaff.find((s) => s.clinicId === SEED.clinicId),
      ).toMatchObject({ secondStepRequired: false });
      await as(staff.token, { 'x-cc-device': 'not-the-token' })
        .get(`${CLINIC}/today`)
        .expect(403);

      // A second device: a new code, from the same app, earns its own token.
      await new Promise((r) =>
        setTimeout(r, 30_000 - (Date.now() % 30_000) + 100),
      );
      const second = await as(staff.token, FROM_DESK)
        .post('/me/authenticator/verify', { code: totpCode(secret) })
        .expect(201);
      await as(staff.token, {
        'x-cc-device': (second.body as { token: string }).token,
      })
        .get(`${CLINIC}/today`)
        .expect(200);

      // Another staff member can't borrow the token.
      const other = await createUser();
      await t.db.insert(clinicStaff).values({
        clinicId: SEED.clinicId,
        userId: other.id,
        role: 'receptionist',
        status: 'active',
      });
      try {
        await as(other.token, { 'x-cc-device': deviceToken })
          .get(`${CLINIC}/today`)
          .expect(403);
      } finally {
        await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, other.id));
      }

      // The seeded owner has no authenticator: read the trail with it off.
      await setSecondStep(false);
      const verified = (await trail('?category=security')).entries.filter(
        (e) =>
          e.actorUserId === staff.id && e.resourceType === 'trusted_device',
      );
      expect(verified[0]).toMatchObject({
        actorName: 'Kamran Ali',
        ip: '39.40.x.x',
      });
      expect(verified[1]).toMatchObject({ metadata: { firstSetUp: true } });
    }, 60_000);

    it('keeps the same secret if set-up is asked for twice before the first code', async () => {
      const start = () =>
        as(staff.token)
          .post('/me/authenticator')
          .expect(201)
          .then((r) => (r.body as { secret: string }).secret);
      const [a, b] = await Promise.all([start(), start()]);
      expect(b).toBe(a);
      expect(await start()).toBe(a);
    });

    it('refuses a wrong code, a code used twice, and locks after five wrong ones', async () => {
      const { secret } = await setUpAuthenticator(t, staff);
      const verify = (code: string) =>
        as(staff.token).post('/me/authenticator/verify', { code });
      // The code that set it up has been used.
      const replay = await verify(totpCode(secret)).expect(400);
      expect(replay.body).toMatchObject({ code: 'wrong_code' });
      // The replay counted: three more wrong, then the fifth locks it.
      for (let i = 0; i < 3; i++) await verify('000000').expect(400);
      const locked = await verify('000000').expect(400);
      expect(locked.body).toMatchObject({ code: 'wrong_code' });
      const after = await verify(totpCode(secret)).expect(429);
      expect(after.body).toMatchObject({ code: 'locked' });
      const lockout = (
        await trail(`?category=security&actorUserId=${staff.id}`)
      ).entries[0];
      expect(lockout).toMatchObject({
        action: 'create',
        resourceType: 'failed_sign_in',
        metadata: { wrongCodes: 5 },
      });
    });

    it('applies to the owner too, so turning it on means setting it up', async () => {
      await owner()
        .put(`${CLINIC}/security-settings`, {
          maskPatientIdentifiers: true,
          autoLockIdle: true,
          recordingConsentPrompt: true,
          requireSecondStep: true,
        })
        .expect(200);
      const res = await owner().get(`${CLINIC}/security-settings`).expect(403);
      expect(res.body).toMatchObject({ code: 'second_step_required' });
    });

    it('the owner can reset a staff member who lost their authenticator', async () => {
      const { deviceToken: token } = await setUpAuthenticator(t, staff);

      await owner()
        .delete(`${CLINIC}/staff/${staffRowId}/second-step`)
        .expect(200);

      expect(
        (await as(staff.token).get('/me/authenticator').expect(200)).body,
      ).toEqual({
        enrolled: false,
      });
      await setSecondStep(true);
      // The device they had verified is forgotten too.
      await as(staff.token, { 'x-cc-device': token })
        .get(`${CLINIC}/today`)
        .expect(403);

      await setSecondStep(false);
      const reset = (await trail('?category=security')).entries.find(
        (e) => e.resourceType === 'second_step' && e.action === 'delete',
      );
      expect(reset).toMatchObject({
        metadata: { fullName: 'Kamran Ali', role: 'receptionist' },
      });
      await as(tokens.receptionist())
        .delete(`${CLINIC}/staff/${staffRowId}/second-step`)
        .expect(403);
    });
  });

  describe('audit trail', () => {
    it('records a sign-in with where it came from', async () => {
      await as(staff.token, FROM_DESK).post('/me/sign-ins').expect(204);
      const entry = (await trail(`?category=security&actorUserId=${staff.id}`))
        .entries[0];
      expect(entry).toMatchObject({
        actorName: 'Kamran Ali',
        actorRole: 'receptionist',
        action: 'create',
        resourceType: 'session',
        ip: '39.40.x.x',
        userAgent: FROM_DESK['x-client-user-agent'],
      });
    });

    it('records staff invited and removed, and security changes', async () => {
      const email = `e2e-sana-audit-${Date.now()}@example.com`;
      const invited = await owner()
        .post(`${CLINIC}/staff`, {
          clinicId: SEED.clinicId,
          email,
          fullName: 'Sana Audit',
          role: 'nurse',
        })
        .expect(201);
      const invitedId = (invited.body as { id: string; userId: string }).id;
      await owner().delete(`${CLINIC}/staff/${invitedId}`).expect(200);
      const settings = await owner()
        .get(`${CLINIC}/security-settings`)
        .expect(200);
      await owner()
        .put(`${CLINIC}/security-settings`, {
          ...(settings.body as object),
          autoLockIdle: false,
        })
        .expect(200);
      await owner()
        .put(`${CLINIC}/security-settings`, { ...(settings.body as object) })
        .expect(200);

      const security = (await trail('?category=security')).entries;
      expect(
        security.slice(0, 4).map((e) => [e.action, e.resourceType]),
      ).toEqual([
        ['update', 'security_settings'],
        ['update', 'security_settings'],
        ['delete', 'staff'],
        ['create', 'staff'],
      ]);
      expect(security[1]!.metadata).toEqual({
        changed: { autoLockIdle: false },
      });
      expect(security[3]!.metadata).toMatchObject({
        fullName: 'Sana Audit',
        role: 'nurse',
      });
      expect(security.every((e) => e.resourceType !== 'clinical_note')).toBe(
        true,
      );

      await t.db
        .delete(clinicStaff)
        .where(
          and(
            eq(clinicStaff.id, invitedId),
            eq(clinicStaff.clinicId, SEED.clinicId),
          ),
        );
    });

    it('records inviting someone already on the team as an access change, from and to', async () => {
      const runId = Date.now();
      const email = `e2e-nadia-change-${runId}@example.com`;
      // Audit entries are never deleted: a name of its own keeps reruns apart.
      const fullName = `Nadia Change ${runId}`;
      const invite = (role: string, deniedPermissions: string[]) =>
        owner()
          .post(`${CLINIC}/staff`, {
            clinicId: SEED.clinicId,
            email,
            fullName,
            role,
            deniedPermissions,
          })
          .expect(201);
      const first = await invite('nurse', []);
      const rowId = (first.body as { id: string }).id;
      try {
        await invite('nurse', ['messagePatients']);
        await invite('billing', []);

        const changes = (await trail('?category=security')).entries.filter(
          (e) => e.resourceType === 'staff' && e.metadata.fullName === fullName,
        );
        expect(changes.map((e) => e.action)).toEqual([
          'update',
          'update',
          'create',
        ]);
        // A permission switched off...
        expect(changes[1]!.metadata).toMatchObject({
          from: { role: 'nurse', revokedPermissions: [] },
          to: { role: 'nurse', revokedPermissions: ['messagePatients'] },
        });
        // ...then a new role.
        expect(changes[0]!.metadata).toMatchObject({
          from: { role: 'nurse', revokedPermissions: ['messagePatients'] },
          to: { role: 'billing', revokedPermissions: [] },
        });
      } finally {
        await t.db.delete(clinicStaff).where(eq(clinicStaff.id, rowId));
      }
    });

    it('filters by kind, person and day, a page at a time', async () => {
      const day = new Date(Date.now() - 24 * 60 * 60 * 1000).toLocaleDateString(
        'en-CA',
        { timeZone: 'Asia/Karachi' },
      );
      // Just after midnight in Pakistan (still the previous day in UTC), so
      // the day filter must count the whole Pakistan day, not from 5am.
      const yesterday = new Date(`${day}T00:02:00+05:00`);
      await t.db.insert(auditLog).values(
        Array.from({ length: 55 }, (_, i) => ({
          actorUserId: staff.id,
          actorRole: 'receptionist',
          action: 'view' as const,
          resourceType: 'patient_record',
          clinicId: SEED.clinicId,
          patientId: SEED.patientId,
          createdAt: new Date(yesterday.getTime() - i * 1000),
        })),
      );
      try {
        const query = `?category=views&actorUserId=${staff.id}&from=${day}&to=${day}`;
        const first = await trail(query);
        expect(first.entries).toHaveLength(50);
        expect(first.nextBefore).toBe(first.entries[49]!.id);
        expect(
          first.entries.every(
            (e) => e.action === 'view' && e.actorUserId === staff.id,
          ),
        ).toBe(true);
        const second = await trail(`${query}&before=${first.nextBefore}`);
        expect(second.entries.length).toBeGreaterThanOrEqual(5);
        const ids = new Set(first.entries.map((e) => e.id));
        expect(second.entries.some((e) => ids.has(e.id))).toBe(false);

        const edits = await trail(`?category=edits&actorUserId=${staff.id}`);
        expect(edits.entries.every((e) => e.action !== 'view')).toBe(true);
      } finally {
        await t.db
          .delete(auditLog)
          .where(
            and(
              eq(auditLog.actorUserId, staff.id),
              inArray(auditLog.resourceType, ['patient_record']),
            ),
          );
      }
    });

    it('is the owner’s alone', async () => {
      await as(tokens.receptionist()).get(`${CLINIC}/audit-log`).expect(403);
      await owner().get(`${CLINIC}/audit-log?category=nonsense`).expect(400);
    });
  });
});
