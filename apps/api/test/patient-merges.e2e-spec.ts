import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  authUsers,
  clinicStaff,
  patients,
  practiceDuplicateDismissals,
  practicePatientMerges,
} from '../src/common/database/schema';
import {
  createPatient,
  createTestApp,
  createUser,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const unique = String(Date.now()).slice(-7);
const CNIC = `61101-${unique}-3`;

interface Person {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  mrn: string;
  nationalId: string | null;
}
interface Pair {
  a: Person;
  b: Person;
  reasons: string[];
}

describe('Duplicate patients and merging (e2e)', () => {
  let t: TestApp;
  let first: TestUser; // the record to keep
  let second: TestUser; // the same person, signed up again
  let third: TestUser; // merged into `second` first, to test flattening
  let family: TestUser; // added themself as a family member, and has twins
  let selfAsMember: string;
  let billing: TestUser;
  const as: Record<string, () => string> = { ...tokens };
  const all = () => [first, second, third, family].map((u) => u.id);

  const visit = async (
    patientId: string,
    status: 'booked' | 'checked_in',
    hoursFromNow: number,
    familyMemberId: string | null = null,
  ) => {
    const start = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
    await t.db.insert(appointments).values({
      clinicId: SEED.clinicId,
      practitionerId: SEED.doctorId,
      patientId,
      subjectType: familyMemberId ? 'family_member' : 'self',
      familyMemberId,
      scheduledStart: start,
      scheduledEnd: new Date(start.getTime() + 20 * 60 * 1000),
      status,
    });
  };
  const addMember = async (owner: TestUser, fullName: string, dob: string) => {
    const res = await t
      .http()
      .post('/patients/me/family-members')
      .auth(owner.token, { type: 'bearer' })
      .send({ fullName, relationship: 'son', dob })
      .expect(201);
    return (res.body as { id: string }).id;
  };

  beforeAll(async () => {
    t = await createTestApp();
    first = await createPatient(t, 'Merge Imran Qureshi');
    second = await createPatient(t, 'Merge M. Imran Qureshi');
    third = await createPatient(t, 'Merge Imran Q');
    family = await createPatient(t, 'Merge Family Head');
    for (const u of [first, second, third]) {
      await t.db
        .update(patients)
        .set({ nationalId: CNIC })
        .where(eq(patients.id, u.id));
    }
    await t.db
      .update(patients)
      .set({ dob: '1980-01-01' })
      .where(eq(patients.id, family.id));
    await t.db
      .update(authUsers)
      .set({ phone: `9235${unique}1` })
      .where(eq(authUsers.id, family.id));
    selfAsMember = await addMember(family, 'Merge Family Head', '1980-01-01');
    const twinA = await addMember(family, 'Hassan Twin', '2019-05-01');
    const twinB = await addMember(family, 'Hussain Twin', '2019-05-01');

    await visit(first.id, 'booked', 72);
    await visit(second.id, 'checked_in', -24);
    await visit(third.id, 'booked', 72);
    await visit(family.id, 'booked', 72);
    for (const id of [selfAsMember, twinA, twinB])
      await visit(family.id, 'booked', 72, id);

    billing = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: billing.id,
      role: 'billing',
      status: 'active',
    });
    as.billing = () => billing.token;
  });
  afterAll(async () => {
    await t.db
      .delete(practicePatientMerges)
      .where(inArray(practicePatientMerges.keptPatientId, all()));
    await t.db
      .delete(practiceDuplicateDismissals)
      .where(eq(practiceDuplicateDismissals.dismissedBy, SEED.receptionistId));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, all()));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, billing.id));
    await t.close();
  });

  const call = (
    method: 'get' | 'post' | 'delete',
    who: string,
    path: string,
    body?: object,
  ) => {
    const req = t.http()[method](path).auth(as[who]!(), { type: 'bearer' });
    return body ? req.send(body) : req;
  };
  const self = (u: TestUser) => ({ patientId: u.id, familyMemberId: null });
  const pairsFor = async (who = 'receptionist') => {
    const res = await call('get', who, `${CLINIC}/patients/duplicates`).expect(
      200,
    );
    return (res.body as Pair[]).filter((p) => all().includes(p.a.patientId));
  };
  const listed = async (q = '') => {
    const res = await call(
      'get',
      'receptionist',
      `${CLINIC}/patients${q}`,
    ).expect(200);
    return (
      res.body as Array<{
        patientId: string;
        familyMemberId: string | null;
        status: string;
      }>
    ).filter((p) => all().includes(p.patientId));
  };

  it('flags the same CNIC, and someone added as their own family member, but not twins', async () => {
    const pairs = await pairsFor();
    const byCnic = pairs.filter((p) => p.reasons.includes('nationalId'));
    // first/second/third all share one CNIC: three pairs.
    expect(byCnic).toHaveLength(3);
    // Masked for the receptionist, as everywhere else.
    expect(byCnic[0]!.a.nationalId).toBe('61101-•••••••-3');
    const byPhone = pairs.filter((p) => p.reasons.includes('phoneDob'));
    expect(byPhone).toHaveLength(1);
    expect([
      byPhone[0]!.a.familyMemberId,
      byPhone[0]!.b.familyMemberId,
    ]).toContain(selfAsMember);
    await call('get', 'billing', `${CLINIC}/patients/duplicates`).expect(403);
  });

  it('shows the warning on both records', async () => {
    const res = await call(
      'get',
      'receptionist',
      `${CLINIC}/patients/${first.id}`,
    ).expect(200);
    const dupes = (res.body as { possibleDuplicates: Person[] })
      .possibleDuplicates;
    expect(dupes.map((d) => d.patientId).sort()).toEqual(
      [second.id, third.id].sort(),
    );
  });

  it('dismissing a pair stops flagging it, and is audited', async () => {
    await call(
      'post',
      'receptionist',
      `${CLINIC}/patient-duplicates/dismissals`,
      {
        a: self(family),
        b: { patientId: family.id, familyMemberId: selfAsMember },
      },
    ).expect(201);
    expect(
      (await pairsFor()).filter((p) => p.reasons.includes('phoneDob')),
    ).toEqual([]);
    const [entry] = await t.db
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'duplicate_dismissal'),
          eq(auditLog.patientId, family.id),
        ),
      );
    expect(entry).toBeDefined();
  });

  it('merges inside the clinic: one row, both histories, found by either MRN; audited; undoable', async () => {
    const before = await listed();
    const secondMrn = (
      (
        await call(
          'get',
          'receptionist',
          `${CLINIC}/patients/${second.id}`,
        ).expect(200)
      ).body as {
        patient: { mrn: string };
      }
    ).patient.mrn;
    expect(
      before.filter((p) => !p.familyMemberId && p.patientId !== family.id),
    ).toHaveLength(3);

    const merged = await call(
      'post',
      'receptionist',
      `${CLINIC}/patient-merges`,
      {
        kept: self(first),
        merged: self(second),
      },
    ).expect(201);
    const mergeId = (merged.body as { id: string }).id;

    const after = await listed();
    expect(after.some((p) => p.patientId === second.id)).toBe(false);
    // `first` only had a booking; `second`'s visit makes them current.
    expect(after.find((p) => p.patientId === first.id)!.status).toBe('current');
    const bySecondMrn = await listed(`?q=${secondMrn}`);
    expect(bySecondMrn.map((p) => p.patientId)).toEqual([first.id]);

    const kept = (
      await call(
        'get',
        'receptionist',
        `${CLINIC}/patients/${first.id}`,
      ).expect(200)
    ).body as {
      mergedHere: Array<{ mergeId: string; mrn: string }>;
      appointments: Array<{ fromMrn: string | null }>;
      possibleDuplicates: Person[];
    };
    expect(kept.mergedHere).toEqual([
      expect.objectContaining({ mergeId, mrn: secondMrn }),
    ]);
    expect(kept.appointments.some((a) => a.fromMrn === secondMrn)).toBe(true);
    expect(kept.possibleDuplicates.map((d) => d.patientId)).toEqual([third.id]);
    const gone = (
      await call(
        'get',
        'receptionist',
        `${CLINIC}/patients/${second.id}`,
      ).expect(200)
    ).body as {
      mergedInto: { mergeId: string; patientId: string } | null;
    };
    expect(gone.mergedInto).toMatchObject({ mergeId, patientId: first.id });

    // Neither can be merged again in a way that chains.
    await call('post', 'receptionist', `${CLINIC}/patient-merges`, {
      kept: self(third),
      merged: self(second),
    }).expect(409);
    await call('post', 'receptionist', `${CLINIC}/patient-merges`, {
      kept: self(second),
      merged: self(third),
    }).expect(409);

    const [entry] = await t.db
      .select({ metadata: auditLog.metadata, actorRole: auditLog.actorRole })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'patient_merge'),
          eq(auditLog.resourceId, mergeId),
        ),
      );
    expect(entry).toMatchObject({
      actorRole: 'receptionist',
      metadata: { merged: { mrn: secondMrn } },
    });

    await call(
      'delete',
      'receptionist',
      `${CLINIC}/patient-merges/${mergeId}`,
    ).expect(200);
    expect((await listed()).some((p) => p.patientId === second.id)).toBe(true);
    await call(
      'delete',
      'receptionist',
      `${CLINIC}/patient-merges/${mergeId}`,
    ).expect(404);
  });

  it('keeps merges flat: merging a record that holds others moves them too', async () => {
    const inner = await call('post', 'doctor', `${CLINIC}/patient-merges`, {
      kept: self(second),
      merged: self(third),
    }).expect(201);
    await call('post', 'doctor', `${CLINIC}/patient-merges`, {
      kept: self(first),
      merged: self(second),
    }).expect(201);
    const [row] = await t.db
      .select({ kept: practicePatientMerges.keptPatientId })
      .from(practicePatientMerges)
      .where(eq(practicePatientMerges.id, (inner.body as { id: string }).id));
    expect(row!.kept).toBe(first.id);
    const kept = (
      await call('get', 'doctor', `${CLINIC}/patients/${first.id}`).expect(200)
    ).body as {
      mergedHere: unknown[];
    };
    expect(kept.mergedHere).toHaveLength(2);
  });

  it('is for the front desk and clinical staff only', async () => {
    await call('post', 'billing', `${CLINIC}/patient-merges`, {
      kept: self(first),
      merged: self(family),
    }).expect(403);
  });
});
