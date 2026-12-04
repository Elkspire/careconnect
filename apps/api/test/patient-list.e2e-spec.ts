import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  authUsers,
  patients,
  practicePatients,
  staffPatientFavorites,
  vitals,
} from '../src/common/database/schema';
import {
  createPatient,
  createTestApp,
  SEED,
  type TestApp,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const tag = String(Date.now()).slice(-7);
const phone = (n: number) => `+92311${tag}${n}`;
const email = (n: number) => `e2e-household-${tag}-${n}@example.com`;
const cnic = (n: number) => `35202-${tag}-${n}`;

interface Row {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  mrn: string;
  status: string;
  lastVisit: string | null;
  payer: string | null;
  city: string | null;
  favorite: boolean;
  guardianFullName: string | null;
  vitalsRecordedAt: string | null;
}

describe('Patients list: registering, filters, favourites, export (e2e)', () => {
  let t: TestApp;
  let household: { patientId: string; mrn: string };
  let child: { patientId: string; familyMemberId: string };
  const created: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.db
      .delete(staffPatientFavorites)
      .where(inArray(staffPatientFavorites.patientId, created));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, created));
    await t.db
      .delete(practicePatients)
      .where(inArray(practicePatients.patientId, created));
    await t.close();
  });

  const as = (who: keyof typeof tokens) => ({
    get: (path: string) =>
      t.http().get(path).auth(tokens[who](), { type: 'bearer' }),
    post: (path: string, body: object) =>
      t.http().post(path).auth(tokens[who](), { type: 'bearer' }).send(body),
    put: (path: string, body: object) =>
      t.http().put(path).auth(tokens[who](), { type: 'bearer' }).send(body),
    delete: (path: string, body: object) =>
      t.http().delete(path).auth(tokens[who](), { type: 'bearer' }).send(body),
  });
  const list = async (query = '', who: keyof typeof tokens = 'receptionist') =>
    (
      (await as(who).get(`${CLINIC}/patients${query}`).expect(200))
        .body as Row[]
    ).filter((r) => created.includes(r.patientId));

  it('registers a new household from the front desk: an account on their email, on the list before any visit', async () => {
    const res = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'Saima Riaz',
        nationalId: cnic(1).replace(/-/g, ''),
        email: email(1),
        phone: phone(1),
        dob: '1985-02-10',
        gender: 'female',
        payer: 'sehat_card',
        city: 'Lahore',
      })
      .expect(201);
    household = res.body as { patientId: string; mrn: string };
    created.push(household.patientId);
    expect(household.mrn).toMatch(/^CC-\d{5,}$/);

    // Their sign-in is the email (they're emailed a link to set a password);
    // the mobile is a contact number on the patient.
    const [user] = await t.db
      .select({ email: authUsers.email, phone: authUsers.phone })
      .from(authUsers)
      .where(eq(authUsers.id, household.patientId));
    expect(user).toMatchObject({ email: email(1) });
    expect(user!.phone ?? null).toBeNull();
    const [contact] = await t.db
      .select({ phone: patients.phone })
      .from(patients)
      .where(eq(patients.id, household.patientId));
    expect(contact!.phone).toBe(phone(1));
    const [row] = await list();
    expect(row).toMatchObject({
      fullName: 'Saima Riaz',
      status: 'new',
      lastVisit: null,
      payer: 'sehat_card',
      city: 'Lahore',
    });
    const [entry] = await t.db
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'patient'),
          eq(auditLog.patientId, household.patientId),
        ),
      );
    expect(entry!.metadata).toMatchObject({
      mrn: household.mrn,
      newHousehold: true,
    });
  });

  it('opens their record before any visit', async () => {
    await as('receptionist')
      .get(`${CLINIC}/patients/${household.patientId}`)
      .expect(200);
  });

  it('adds a child to that family account', async () => {
    const res = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'Ayaan Riaz',
        nationalId: cnic(2),
        dob: '2019-08-01',
        gender: 'male',
        household: { patientId: household.patientId, relationship: 'son' },
      })
      .expect(201);
    child = res.body as { patientId: string; familyMemberId: string };
    expect(child.patientId).toBe(household.patientId);
    const rows = await list();
    expect(
      rows.find((r) => r.familyMemberId === child.familyMemberId),
    ).toMatchObject({
      fullName: 'Ayaan Riaz',
      guardianFullName: 'Saima Riaz',
    });
  });

  it('checks CNIC and email before creating anyone', async () => {
    const sameCnic = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'Again',
        nationalId: cnic(1),
        email: email(5),
      })
      .expect(409);
    expect(sameCnic.body).toMatchObject({
      code: 'exists_here',
      existing: { patientId: household.patientId, mrn: household.mrn },
    });
    const sameEmail = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'Again',
        email: email(1).toUpperCase(),
      })
      .expect(409);
    expect(sameEmail.body).toMatchObject({ code: 'exists_here' });

    // Someone registered elsewhere: refused, without saying who.
    const elsewhere = await createPatient(t, 'Elsewhere Person');
    await t.db
      .update(patients)
      .set({ nationalId: cnic(3) })
      .where(eq(patients.id, elsewhere.id));
    const [elsewhereUser] = await t.db
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, elsewhere.id));
    const otherCnic = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'X',
        nationalId: cnic(3),
        email: email(6),
      })
      .expect(409);
    expect(otherCnic.body).toMatchObject({ code: 'exists_elsewhere' });
    expect(otherCnic.body).not.toHaveProperty('existing.fullName');
    const otherEmail = await as('receptionist')
      .post(`${CLINIC}/patients`, {
        fullName: 'X',
        email: elsewhereUser!.email,
      })
      .expect(409);
    expect(otherEmail.body).toMatchObject({ code: 'email_has_account' });

    // A new household needs an email (their sign-in); a mobile alone won't do.
    await as('receptionist')
      .post(`${CLINIC}/patients`, { fullName: 'No Email', phone: phone(7) })
      .expect(400);
  });

  it('filters by payer, city, age, doctor and tab, all in the API', async () => {
    await as('doctor')
      .put(`${CLINIC}/patients/${household.patientId}/care`, {
        acuity: 'high',
        primaryDoctorId: SEED.doctorId,
        discharged: false,
      })
      .expect(200);
    const names = async (q: string) =>
      (await list(q)).map((r) => r.fullName).sort();
    expect(await names('?payer=sehat_card')).toEqual(['Saima Riaz']);
    expect(await names('?city=lahore')).toEqual(['Ayaan Riaz', 'Saima Riaz']);
    expect(await names('?ageMax=12')).toEqual(['Ayaan Riaz']);
    expect(await names('?ageMin=30&ageMax=60')).toEqual(['Saima Riaz']);
    expect(await names(`?doctorId=${SEED.doctorId}`)).toEqual(['Saima Riaz']);
    expect(await names('?tab=highPriority')).toEqual(['Saima Riaz']);
    expect(await names('?tab=new')).toEqual(['Ayaan Riaz', 'Saima Riaz']);
    await as('receptionist').get(`${CLINIC}/patients?ageMin=abc`).expect(400);
  });

  it('stars patients per staff member', async () => {
    await as('receptionist')
      .put(`${CLINIC}/patients/favorites`, {
        patientId: household.patientId,
        familyMemberId: null,
      })
      .expect(200);
    expect((await list('?favorites=1')).map((r) => r.fullName)).toEqual([
      'Saima Riaz',
    ]);
    // Someone else's stars are their own.
    expect(await list('?favorites=1', 'doctor')).toEqual([]);
    await as('receptionist')
      .delete(`${CLINIC}/patients/favorites`, {
        patientId: household.patientId,
        familyMemberId: null,
      })
      .expect(204);
    expect(await list('?favorites=1')).toEqual([]);
  });

  it('exports the filtered list as CSV for the owner, on the audit trail', async () => {
    const res = await as('doctor')
      .get(`${CLINIC}/patients/export?city=Lahore`)
      .expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="patients-/,
    );
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toMatch(/^MRN,Name,Family member of/);
    const ours = lines.filter((l) => l.includes('Riaz'));
    expect(ours).toHaveLength(2);
    expect(ours.find((l) => l.startsWith(household.mrn))).toContain(cnic(1));
    const [entry] = await t.db
      .select({ action: auditLog.action, metadata: auditLog.metadata })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'patient_list'),
          eq(auditLog.actorUserId, SEED.doctorId),
        ),
      )
      .orderBy(auditLog.createdAt);
    expect(entry).toBeDefined();
    await as('receptionist').get(`${CLINIC}/patients/export`).expect(403);
  });

  it('edits payer and city from the record, and shows the latest vitals to clinical staff', async () => {
    await as('receptionist')
      .put(`${CLINIC}/patients/${household.patientId}/identity`, {
        nationalId: cnic(1),
        payer: 'jubilee',
        city: 'Islamabad',
      })
      .expect(200);
    expect((await list()).find((r) => !r.familyMemberId)).toMatchObject({
      payer: 'jubilee',
      city: 'Islamabad',
    });

    const start = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const [appt] = await t.db
      .insert(appointments)
      .values({
        clinicId: SEED.clinicId,
        practitionerId: SEED.doctorId,
        patientId: household.patientId,
        scheduledStart: start,
        scheduledEnd: new Date(start.getTime() + 20 * 60 * 1000),
        status: 'checked_in',
      })
      .returning({ id: appointments.id });
    await t.db.insert(vitals).values({
      appointmentId: appt!.id,
      systolicMmhg: 182,
      diastolicMmhg: 110,
      pulseBpm: 92,
      recordedBy: SEED.doctorId,
    });
    const latest = await as('doctor')
      .get(`${CLINIC}/patients/${household.patientId}/vitals/latest`)
      .expect(200);
    expect(latest.body).toMatchObject({
      systolicMmhg: 182,
      diastolicMmhg: 110,
      pulseBpm: 92,
    });
    expect(
      (await list()).find((r) => !r.familyMemberId)!.vitalsRecordedAt,
    ).toBeTruthy();
    // Clinical records start off for a receptionist.
    await as('receptionist')
      .get(`${CLINIC}/patients/${household.patientId}/vitals/latest`)
      .expect(403);
  });
});
