import { and, eq, gte, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinicalNotes,
  clinics,
  clinicStaff,
  medicalSummaries,
  medications,
  patients,
  practicePatientBranches,
  practicePatients,
  savedPatientSearches,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  type TestApp,
  type TestUser,
} from './support/app';

const DAY = 24 * 60 * 60 * 1000;

/** The Patients page's advanced search and saved searches (0066). */
describe('Advanced patient search (e2e)', () => {
  let t: TestApp;
  let clinicId: string;
  let owner: TestUser;
  let receptionist: TestUser;
  let junior: TestUser;
  /** Seen 10 days ago, back tomorrow; diabetic, on metformin, allergic to penicillin. */
  let amina: TestUser;
  /** Seen 200 days ago, hypertension on a note; discharged. */
  let bashir: TestUser;
  /** Registered here, never seen. */
  let chand: TestUser;
  const visits: string[] = [];

  const names = async (query: string, who: TestUser = owner) =>
    (
      (
        await t
          .http()
          .get(`/clinics/${clinicId}/patients${query}`)
          .auth(who.token, { type: 'bearer' })
          .expect(200)
      ).body as Array<{ fullName: string }>
    )
      .map((r) => r.fullName)
      .sort();
  const visit = async (
    person: TestUser,
    at: number,
    status: 'completed' | 'booked',
  ) => {
    const start = new Date(Date.now() + at * DAY);
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: person.id,
        practitionerId: owner.id,
        clinicId,
        scheduledStart: start,
        scheduledEnd: new Date(start.getTime() + 15 * 60_000),
        status,
        bookedByUserId: owner.id,
      })
      .returning();
    visits.push(row!.id);
    return row!.id;
  };

  beforeAll(async () => {
    t = await createTestApp();
    const clinic = await createClinicWithOwner(t);
    owner = clinic.owner;
    clinicId = clinic.clinicId;
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId));
    const organisationId = branch!.organisationId;
    receptionist = await createUser();
    junior = await createPractitioner(t);
    await t.db.insert(clinicStaff).values([
      {
        clinicId,
        userId: receptionist.id,
        role: 'receptionist',
        status: 'active',
        fullName: 'Desk',
        revokedPermissions: ['viewRecords'],
      },
      { clinicId, userId: junior.id, role: 'junior_doctor', status: 'active' },
    ]);

    amina = await createPatient(t, 'Amina Search');
    bashir = await createPatient(t, 'Bashir Search');
    chand = await createPatient(t, 'Chand Search');
    await t.db
      .update(patients)
      .set({ gender: 'female', payer: 'sehat_card', city: 'Lahore' })
      .where(eq(patients.id, amina.id));
    await t.db
      .update(patients)
      .set({ gender: 'male', payer: 'self_pay', city: 'Karachi' })
      .where(eq(patients.id, bashir.id));
    await t.db
      .update(patients)
      .set({ gender: 'female', payer: 'state_life', city: 'Multan' })
      .where(eq(patients.id, chand.id));

    await visit(amina, -10, 'completed');
    await visit(amina, 1, 'booked');
    const old = await visit(bashir, -200, 'completed');
    await t.db.insert(clinicalNotes).values({
      appointmentId: old,
      patientId: bashir.id,
      practitionerId: owner.id,
      notes: 'BP high again',
      diagnosis: 'Essential hypertension',
      diagnosisCodes: [
        { code: 'I10', title: 'Essential (primary) hypertension' },
      ],
    });
    await t.db.insert(practicePatients).values({
      organisationId,
      patientId: bashir.id,
      dischargedAt: new Date(Date.now() - 100 * DAY),
    });
    const [registered] = await t.db
      .insert(practicePatients)
      .values({ organisationId, patientId: chand.id })
      .returning();
    await t.db
      .insert(practicePatientBranches)
      .values({ practicePatientId: registered!.id, clinicId });

    await t.db.insert(medicalSummaries).values({
      patientId: amina.id,
      chronicConditions: ['Type 2  Diabetes'],
      allergies: ['Penicillin'],
    });
    await t.db.insert(medications).values({
      organisationId,
      branchId: clinicId,
      patientId: amina.id,
      drugName: 'Metformin 500 mg',
      frequency: 'daily',
      timesPerDay: 2,
      startDate: '2026-01-01',
    });
  });

  afterAll(async () => {
    const people = [amina, bashir, chand].map((p) => p.id);
    await t.db
      .delete(medicalSummaries)
      .where(inArray(medicalSummaries.patientId, people));
    await t.db.delete(appointments).where(inArray(appointments.id, visits));
    await t.close();
  });

  it('finds everyone with no filters', async () => {
    expect(await names('')).toEqual([
      'Amina Search',
      'Bashir Search',
      'Chand Search',
    ]);
  });

  it('takes several payers or cities, and sex', async () => {
    expect(await names('?payer=sehat_card,self_pay')).toEqual([
      'Amina Search',
      'Bashir Search',
    ]);
    expect(await names('?city=lahore,MULTAN')).toEqual([
      'Amina Search',
      'Chand Search',
    ]);
    expect(await names('?gender=female&city=Multan')).toEqual(['Chand Search']);
    await t
      .http()
      .get(`/clinics/${clinicId}/patients?payer=nope`)
      .auth(owner.token, { type: 'bearer' })
      .expect(400);
  });

  it('asks when they were last seen, and whether they’re coming back', async () => {
    expect(await names('?visitedWithin=30')).toEqual(['Amina Search']);
    // Never seen counts as not seen for a while.
    expect(await names('?notVisitedFor=180')).toEqual([
      'Bashir Search',
      'Chand Search',
    ]);
    expect(await names('?upcoming=yes')).toEqual(['Amina Search']);
    expect(await names('?upcoming=no&excludeDischarged=1')).toEqual([
      'Chand Search',
    ]);
  });

  it('searches by condition, ICD-10 code, medicine and allergy', async () => {
    expect(await names('?condition=type 2 diabetes')).toEqual(['Amina Search']);
    expect(await names('?condition=I10')).toEqual(['Bashir Search']);
    expect(await names('?condition=hypertension')).toEqual(['Bashir Search']);
    expect(await names('?medicine=metformin&allergy=penicillin')).toEqual([
      'Amina Search',
    ]);
    expect(await names('?medicine=metformin&allergy=sulfa')).toEqual([]);
  });

  it('puts a search by health on the audit trail, and not other searches', async () => {
    const before = new Date();
    await names('?city=Lahore');
    await names('?condition=diabetes&city=Lahore');
    const entries = await t.db
      .select({
        metadata: auditLog.metadata,
        resourceType: auditLog.resourceType,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorUserId, owner.id),
          eq(auditLog.clinicId, clinicId),
          gte(auditLog.createdAt, before),
        ),
      );
    const searches = entries.filter((e) => e.resourceType === 'patient_search');
    expect(searches).toHaveLength(1);
    expect(searches[0]!.metadata).toMatchObject({
      filters: { condition: 'diabetes', city: ['Lahore'] },
      rows: 1,
    });
  });

  it('keeps health criteria from staff who can’t read records', async () => {
    await t
      .http()
      .get(`/clinics/${clinicId}/patients?condition=diabetes`)
      .auth(receptionist.token, { type: 'bearer' })
      .expect(403);
    expect(await names('?upcoming=yes', receptionist)).toEqual([
      'Amina Search',
    ]);
  });

  it('searches only a junior doctor’s assigned patients', async () => {
    expect(await names('?condition=diabetes', junior)).toEqual([]);
  });

  describe('saved searches', () => {
    const path = () => `/clinics/${clinicId}/patient-searches`;
    const mine = async (who: TestUser) =>
      (
        await t
          .http()
          .get(path())
          .auth(who.token, { type: 'bearer' })
          .expect(200)
      ).body as Array<{
        id: string;
        name: string;
        query: Record<string, unknown>;
      }>;

    it('are each person’s own', async () => {
      await t
        .http()
        .post(path())
        .auth(owner.token, { type: 'bearer' })
        .send({
          name: 'Lahore diabetics',
          query: { city: 'Lahore', condition: 'diabetes' },
        })
        .expect(201);
      const [saved] = await mine(owner);
      expect(saved).toMatchObject({
        name: 'Lahore diabetics',
        query: { city: ['Lahore'], condition: 'diabetes' },
      });
      expect(await mine(receptionist)).toEqual([]);
      await t
        .http()
        .delete(`${path()}/${saved!.id}`)
        .auth(receptionist.token, { type: 'bearer' })
        .expect(404);
      await t
        .http()
        .delete(`${path()}/${saved!.id}`)
        .auth(owner.token, { type: 'bearer' })
        .expect(200);
      expect(await mine(owner)).toEqual([]);
    });

    it('refuse an empty search, and more than twenty', async () => {
      await t
        .http()
        .post(path())
        .auth(owner.token, { type: 'bearer' })
        .send({ name: 'Nothing', query: {} })
        .expect(400);
      await t.db.insert(savedPatientSearches).values(
        Array.from({ length: 20 }, (_, i) => ({
          userId: owner.id,
          branchId: clinicId,
          name: `S${i}`,
          query: { gender: 'male' as const },
        })),
      );
      const res = await t
        .http()
        .post(path())
        .auth(owner.token, { type: 'bearer' })
        .send({ name: 'One more', query: { gender: 'female' } })
        .expect(409);
      expect(res.body).toMatchObject({ code: 'too_many_saved_searches' });
    });
  });
});
