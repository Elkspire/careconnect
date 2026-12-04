import { and, eq } from 'drizzle-orm';
import {
  auditLog,
  authSessions,
  clinicStaff,
  sessionLocks,
} from '../src/common/database/schema';
import {
  createTestApp,
  createUser,
  SEED,
  type TestApp,
  type TestUser,
} from './support/app';

const TODAY = `/clinics/${SEED.clinicId}/today`;

describe('Front desk PIN lock (e2e)', () => {
  let t: TestApp;
  const staff: TestUser[] = [];

  /** A receptionist at the seeded clinic, signed in with a session of their own. */
  const receptionist = async () => {
    const user = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: user.id,
      role: 'receptionist',
      status: 'active',
      fullName: 'Lock Tester',
    });
    staff.push(user);
    return user;
  };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    for (const user of staff) {
      await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, user.id));
    }
    await t.close();
  });

  const as = (user: TestUser) => ({
    get: (path: string) =>
      t.http().get(path).auth(user.token, { type: 'bearer' }),
    post: (path: string, body?: object) =>
      t
        .http()
        .post(path)
        .auth(user.token, { type: 'bearer' })
        .send(body ?? {}),
    put: (path: string, body: object) =>
      t.http().put(path).auth(user.token, { type: 'bearer' }).send(body),
  });

  it('needs a PIN, and refuses an easy one', async () => {
    const user = await receptionist();
    const res = await as(user).post('/me/lock').expect(400);
    expect(res.body).toMatchObject({ code: 'no_pin' });
    await as(user).put('/me/pin', { pin: '1111' }).expect(400);
    await as(user).put('/me/pin', { pin: '1234' }).expect(400);
    await as(user).put('/me/pin', { pin: '2580' }).expect(204);
    const me = await as(user).get('/me').expect(200);
    expect(me.body).toMatchObject({ hasPin: true, screenLocked: false });
  });

  it('locks the session: clinic requests refused until the PIN is entered', async () => {
    const user = await receptionist();
    await as(user).put('/me/pin', { pin: '2580' }).expect(204);
    await as(user).get(TODAY).expect(200);

    await as(user).post('/me/lock').expect(204);
    const refused = await as(user).get(TODAY).expect(423);
    expect(refused.body).toMatchObject({ code: 'screen_locked' });
    expect((await as(user).get('/me').expect(200)).body).toMatchObject({
      screenLocked: true,
    });
    // The PIN can't be changed from behind the lock.
    await as(user).put('/me/pin', { pin: '1357' }).expect(403);

    const wrong = await as(user)
      .post('/me/unlock', { pin: '1111' })
      .expect(400);
    expect(wrong.body).toMatchObject({ code: 'wrong_pin', attemptsLeft: 4 });
    await as(user).post('/me/unlock', { pin: '2580' }).expect(200);
    await as(user).get(TODAY).expect(200);

    const entries = await t.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorUserId, user.id),
          eq(auditLog.resourceType, 'screen_lock'),
        ),
      );
    expect(entries.map((e) => e.action).sort()).toEqual(['create', 'delete']);
  });

  it('ends the session after five wrong PINs', async () => {
    const user = await receptionist();
    await as(user).put('/me/pin', { pin: '2580' }).expect(204);
    await as(user).post('/me/lock').expect(204);
    const [lock] = await t.db
      .select({ sessionId: sessionLocks.sessionId })
      .from(sessionLocks)
      .where(eq(sessionLocks.userId, user.id));
    for (let left = 4; left >= 1; left--) {
      const res = await as(user)
        .post('/me/unlock', { pin: '0001' })
        .expect(400);
      expect(res.body).toMatchObject({ attemptsLeft: left });
    }
    const last = await as(user).post('/me/unlock', { pin: '0001' }).expect(401);
    expect(last.body).toMatchObject({ code: 'pin_attempts_exceeded' });

    const sessions = await t.db
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(eq(authSessions.id, lock!.sessionId));
    expect(sessions).toEqual([]);
    // Still locked, whatever a cache somewhere believes about the session.
    const after = await as(user).get(TODAY);
    expect([401, 423]).toContain(after.status);
  });

  it('locks only that session: other staff at the desk carry on', async () => {
    const user = await receptionist();
    await as(user).put('/me/pin', { pin: '2580' }).expect(204);
    await as(user).post('/me/lock').expect(204);
    const other = await receptionist();
    await as(other).get(TODAY).expect(200);
    await as(user).get(TODAY).expect(423);
  });
});
