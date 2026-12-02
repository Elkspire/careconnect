import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  authUsers,
  auditLog,
  clinicStaff,
  familyMembers,
  practicePatients,
} from '../src/common/database/schema';
import {
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const CNIC = '61101-1234567-3';

interface ListedPatient {
  patientId: string;
  familyMemberId: string | null;
  mrn: string;
  nationalId: string | null;
  acuity: string | null;
  status: string;
  primaryDoctorId: string | null;
  primaryDoctorName: string | null;
}

describe('Patient identifiers and care details (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let nurse: TestUser;
  let childId: string;
  const as: Record<string, () => string> = { ...tokens };
  const hour = 60 * 60 * 1000;

  /** A visit at the seeded clinic, `hoursFromNow` from now, in a given state. */
  const visit = async (
    hoursFromNow: number,
    status: 'booked' | 'checked_in' | 'completed',
    familyMemberId: string | null = null,
  ) => {
    const start = new Date(Date.now() + hoursFromNow * hour);
    await t.db.insert(appointments).values({
      clinicId: SEED.clinicId,
      practitionerId: SEED.doctorId,
      patientId: patient.id,
      subjectType: familyMemberId ? 'family_member' : 'self',
      familyMemberId,
      scheduledStart: start,
      scheduledEnd: new Date(start.getTime() + 20 * 60 * 1000),
      status,
    });
  };

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Identifier Patient');
    as.patient = () => patient.token;
    await t.db
      .update(authUsers)
      .set({ phone: `9233${String(Date.now()).slice(-8)}` })
      .where(eq(authUsers.id, patient.id));
    nurse = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: nurse.id,
      role: 'nurse',
      status: 'active',
    });
    as.nurse = () => nurse.token;

    const child = await t
      .http()
      .post('/patients/me/family-members')
      .auth(patient.token, { type: 'bearer' })
      .send({
        fullName: 'Identifier Child',
        relationship: 'son',
        dob: '2018-04-02',
      })
      .expect(201);
    childId = (child.body as { id: string }).id;
    // A booked (not yet seen) visit for each: they're patients of the clinic now.
    await visit(48, 'booked');
    await visit(48, 'booked', childId);
  });
  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(practicePatients)
      .where(eq(practicePatients.patientId, patient.id));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, nurse.id));
    await t.close();
  });

  const call = (
    method: 'get' | 'put' | 'post',
    who: string,
    path: string,
    body?: object,
  ) => {
    const req = t.http()[method](path).auth(as[who]!(), { type: 'bearer' });
    return body ? req.send(body) : req;
  };
  const listed = async (who: string, query = '') => {
    const res = await call('get', who, `${CLINIC}/patients${query}`).expect(
      200,
    );
    return res.body as ListedPatient[];
  };
  const mine = async (who = 'doctor', familyMemberId: string | null = null) =>
    (await listed(who)).find(
      (p) => p.patientId === patient.id && p.familyMemberId === familyMemberId,
    );
  const care = (body: object, familyMemberId?: string) =>
    call(
      'put',
      'doctor',
      `${CLINIC}/patients/${patient.id}${familyMemberId ? `/family/${familyMemberId}` : ''}/care`,
      body,
    );

  it('gives every patient and family member their own CC-##### number', async () => {
    const me = await call('get', 'patient', '/patients/me').expect(200);
    const family = await call(
      'get',
      'patient',
      '/patients/me/family-members',
    ).expect(200);
    const own = (me.body as { mrn: string }).mrn;
    const child = (family.body as Array<{ id: string; mrn: string }>).find(
      (f) => f.id === childId,
    )!.mrn;
    expect(own).toMatch(/^CC-\d{5,}$/);
    expect(child).toMatch(/^CC-\d{5,}$/);
    expect(child).not.toBe(own);
    expect((await mine())!.mrn).toBe(own);
    expect((await mine('doctor', childId))!.mrn).toBe(child);
  });

  it('lets the patient enter their CNIC however they type it, and refuses anything else', async () => {
    const saved = await call('put', 'patient', '/patients/me', {
      fullName: 'Identifier Patient',
      preferredLanguage: 'en',
      nationalId: '6110112345673',
    }).expect(200);
    expect(saved.body).toMatchObject({ nationalId: CNIC });
    await call('put', 'patient', '/patients/me', {
      fullName: 'Identifier Patient',
      preferredLanguage: 'en',
      nationalId: '12345',
    }).expect(400);
    // Left out: unchanged.
    const again = await call('put', 'patient', '/patients/me', {
      fullName: 'Identifier Patient',
      preferredLanguage: 'en',
    }).expect(200);
    expect(again.body).toMatchObject({ nationalId: CNIC });
  });

  it('shows the CNIC in full to doctors, masked to other staff, and finds it either way', async () => {
    expect((await mine('doctor'))!.nationalId).toBe(CNIC);
    expect((await mine('receptionist'))!.nationalId).toBe('61101-•••••••-3');
    for (const q of [
      CNIC,
      '6110112345673',
      (await mine())!.mrn,
      'identifier pat',
    ]) {
      const found = await listed('receptionist', `?q=${encodeURIComponent(q)}`);
      expect(found.some((p) => p.patientId === patient.id)).toBe(true);
    }
    expect(await listed('receptionist', '?q=99999-9999999-9')).toEqual([]);
  });

  it('lets the front desk record a B-Form for a child, but not change their care', async () => {
    await call(
      'put',
      'receptionist',
      `${CLINIC}/patients/${patient.id}/family/${childId}/identity`,
      {
        nationalId: '35202 9876543 1',
      },
    ).expect(200);
    const [row] = await t.db
      .select({ nationalId: familyMembers.nationalId })
      .from(familyMembers)
      .where(eq(familyMembers.id, childId));
    expect(row!.nationalId).toBe('35202-9876543-1');
    await call('put', 'receptionist', `${CLINIC}/patients/${patient.id}/care`, {
      acuity: 'high',
      primaryDoctorId: null,
      discharged: false,
    }).expect(403);
  });

  it('is new until the first visit, then current; discharged until they visit again', async () => {
    expect((await mine())!.status).toBe('new');
    await visit(-24, 'checked_in');
    expect((await mine())!.status).toBe('current');

    await care({
      acuity: null,
      primaryDoctorId: null,
      discharged: true,
    }).expect(200);
    expect((await mine())!.status).toBe('discharged');
    // The child is a patient in their own right: still new.
    expect((await mine('doctor', childId))!.status).toBe('new');

    await visit(1, 'checked_in');
    expect((await mine())!.status).toBe('current');
  });

  it('sets acuity and a primary doctor from the practice, audited', async () => {
    const saved = await care({
      acuity: 'high',
      primaryDoctorId: SEED.doctorId,
      discharged: false,
    }).expect(200);
    expect(saved.body).toMatchObject({
      acuity: 'high',
      primaryDoctorId: SEED.doctorId,
    });
    const listedRow = await mine('receptionist');
    expect(listedRow).toMatchObject({
      acuity: 'high',
      primaryDoctorId: SEED.doctorId,
    });
    expect(listedRow!.primaryDoctorName).toBeTruthy();

    // A doctor from somewhere else can't be their primary doctor here.
    const elsewhere = await createPractitioner(t, 'Dr Elsewhere');
    await care({
      acuity: 'high',
      primaryDoctorId: elsewhere.id,
      discharged: false,
    }).expect(404);

    // Nurses hold editRecords too.
    await call('put', 'nurse', `${CLINIC}/patients/${patient.id}/care`, {
      acuity: 'medium',
      primaryDoctorId: SEED.doctorId,
      discharged: false,
    }).expect(200);
    expect((await mine())!.acuity).toBe('medium');

    const entries = await t.db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.patientId, patient.id),
          inArray(auditLog.resourceType, ['patient_care', 'patient_identity']),
        ),
      );
    expect(entries.length).toBeGreaterThanOrEqual(3);
  });

  it('shows the same on the patient’s record', async () => {
    const detail = await call(
      'get',
      'receptionist',
      `${CLINIC}/patients/${patient.id}`,
    ).expect(200);
    expect((detail.body as { patient: { mrn: string } }).patient.mrn).toMatch(
      /^CC-\d{5,}$/,
    );
    expect(detail.body).toMatchObject({
      patient: { nationalId: '61101-•••••••-3' },
      care: {
        acuity: 'medium',
        status: 'current',
        primaryDoctorId: SEED.doctorId,
      },
    });
    const child = await call(
      'get',
      'doctor',
      `${CLINIC}/patients/${patient.id}/family/${childId}`,
    ).expect(200);
    expect(child.body).toMatchObject({
      familyMember: { nationalId: '35202-9876543-1' },
      care: { acuity: null, status: 'new' },
    });
  });

  it('lists the practice’s doctors to choose from, for clinical staff', async () => {
    const res = await call('get', 'nurse', `${CLINIC}/primary-doctors`).expect(
      200,
    );
    expect((res.body as Array<{ id: string }>).map((d) => d.id)).toContain(
      SEED.doctorId,
    );
    await call('get', 'receptionist', `${CLINIC}/primary-doctors`).expect(403);
  });
});
