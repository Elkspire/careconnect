import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinics,
  clinicStaff,
  familyMembers,
  medicationDoses,
  medications,
  patientAssignments,
  practicePatientMerges,
  practicePatients,
} from '../src/common/database/schema';
import { toClinicDateString } from '../src/modules/booking/availability';
import {
  createClinicWithOwner,
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  freeVisitWindow,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const C = `/clinics/${SEED.clinicId}`;
const DAY = 24 * 60 * 60 * 1000;
const day = (daysAgo: number) =>
  toClinicDateString(new Date(Date.now() - daysAgo * DAY));

interface Medication {
  id: string;
  drugName: string;
  frequency: string;
  timesPerDay: number | null;
  addedByName: string | null;
  stoppedAt: string | null;
  stoppedByName: string | null;
  stopReason: string | null;
  awaitingConfirmation: boolean;
  confirmedByName: string | null;
  adherence: { status: string; percent?: number; taken?: number; due?: number };
  lastTakenAt: string | null;
}
interface TodayDose {
  id: string;
  drugName: string;
  forName: string;
  practiceName: string;
  slots: Array<{ slot: number; takenAt: string | null }>;
  adherence: { status: string };
}

/** The record's Medications tab, and the patient checking off doses at home. */
describe('Medications and adherence (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let other: TestUser;
  let child: string;
  let twiceDaily: string;
  let asNeeded: string;

  const staff = (
    method: 'get' | 'post',
    path: string,
    token = tokens.doctor(),
  ) =>
    t.http()[method](`${C}/patients/${path}`).auth(token, { type: 'bearer' });
  const list = async (path = patient.id) =>
    (await staff('get', `${path}/medications`).expect(200))
      .body as Medication[];
  const mine = (user: TestUser) => ({
    today: async () =>
      (
        await t
          .http()
          .get('/patients/me/medications/today')
          .auth(user.token, { type: 'bearer' })
          .expect(200)
      ).body as TodayDose[],
    take: (id: string, slot: number) =>
      t
        .http()
        .post(`/patients/me/medications/${id}/doses`)
        .auth(user.token, { type: 'bearer' })
        .send({ slot }),
    untake: (id: string, slot: number) =>
      t
        .http()
        .delete(`/patients/me/medications/${id}/doses/${slot}`)
        .auth(user.token, { type: 'bearer' }),
  });

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Medication Patient');
    other = await createPatient(t, 'Medication Other');
    const [member] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Medication Child',
        relationship: 'son',
      })
      .returning();
    child = member!.id;
    for (const familyMemberId of [null, child]) {
      await t.db.insert(appointments).values({
        clinicId: SEED.clinicId,
        practitionerId: SEED.doctorId,
        patientId: patient.id,
        subjectType: familyMemberId ? 'family_member' : 'self',
        familyMemberId,
        ...(await freeVisitWindow(t, new Date(Date.now() - 50 * DAY))),
        status: 'completed',
      });
    }
  });

  afterAll(async () => {
    const people = [patient.id, other.id];
    await t.db
      .delete(medications)
      .where(inArray(medications.patientId, people));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, people));
    await t.db
      .delete(practicePatients)
      .where(inArray(practicePatients.patientId, people));
    await t.close();
  });

  it('adds medicines to the list', async () => {
    const res = await staff('post', `${patient.id}/medications`)
      .send({
        drugName: 'Amlodipine 5 mg',
        dose: '1 tablet',
        frequency: 'daily',
        timesPerDay: 2,
        timing: 'after_meal',
        startDate: day(40),
      })
      .expect(201);
    twiceDaily = (res.body as { id: string }).id;
    asNeeded = (
      (
        await staff('post', `${patient.id}/medications`)
          .send({
            drugName: 'Paracetamol 500 mg',
            frequency: 'as_needed',
            startDate: day(10),
          })
          .expect(201)
      ).body as { id: string }
    ).id;
    const meds = await list();
    expect(meds.map((m) => m.drugName)).toEqual([
      'Paracetamol 500 mg',
      'Amlodipine 5 mg',
    ]);
    expect(meds[1]).toMatchObject({
      timesPerDay: 2,
      addedByName: expect.stringContaining('Ayesha') as string,
      stoppedAt: null,
      // Nothing checked off yet: no number, rather than 0%.
      adherence: { status: 'no_check_ins' },
    });
    expect(meds[0]!.adherence).toEqual({ status: 'as_needed' });
  });

  it('refuses a schedule that makes no sense', async () => {
    const add = (body: object) =>
      staff('post', `${patient.id}/medications`).send({
        drugName: 'Metformin',
        startDate: day(0),
        ...body,
      });
    await add({ frequency: 'daily' }).expect(400);
    await add({ frequency: 'as_needed', timesPerDay: 1 }).expect(400);
    await add({ frequency: 'specific_days', timesPerDay: 1 }).expect(400);
    await add({ frequency: 'daily', timesPerDay: 5 }).expect(400);
    await add({
      frequency: 'daily',
      timesPerDay: 1,
      endDate: day(3),
    }).expect(400);
  });

  it("lets the patient check off today's doses", async () => {
    const me = mine(patient);
    let today = await me.today();
    const amlodipine = today.find((m) => m.id === twiceDaily)!;
    expect(amlodipine).toMatchObject({
      forName: 'Medication Patient',
      practiceName: expect.any(String) as string,
      slots: [
        { slot: 1, takenAt: null },
        { slot: 2, takenAt: null },
      ],
    });
    // As needed: on the list, with no doses to check off.
    expect(today.find((m) => m.id === asNeeded)!.slots).toEqual([]);

    await me.take(twiceDaily, 1).expect(204);
    await me.take(twiceDaily, 1).expect(204);
    await me.take(twiceDaily, 3).expect(404);
    await me.take(asNeeded, 1).expect(404);
    today = await me.today();
    expect(
      today.find((m) => m.id === twiceDaily)!.slots[0]!.takenAt,
    ).not.toBeNull();
    // The clinic's record sees it straight away.
    const onRecord = (await list()).find((m) => m.id === twiceDaily)!;
    expect(onRecord.lastTakenAt).not.toBeNull();
    await me.untake(twiceDaily, 1).expect(204);
    today = await me.today();
    expect(today.find((m) => m.id === twiceDaily)!.slots[0]!.takenAt).toBe(
      null,
    );
  });

  it("is never another patient's", async () => {
    expect(await mine(other).today()).toEqual([]);
    await mine(other).take(twiceDaily, 1).expect(404);
    await mine(other).untake(twiceDaily, 1).expect(404);
  });

  it('works out adherence from the check-ins', async () => {
    // Every morning dose for the last 20 days, no evening ones.
    await t.db.insert(medicationDoses).values(
      Array.from({ length: 20 }, (_, i) => ({
        medicationId: twiceDaily,
        dueOn: day(i + 1),
        slot: 1,
      })),
    );
    const [, amlodipine] = await list();
    // Counted from the first check-in, 20 days ago: 20 of 40 doses.
    expect(amlodipine!.adherence).toEqual({
      status: 'measured',
      percent: 50,
      taken: 20,
      due: 40,
    });
  });

  it("keeps a family member's apart, for the account holder to check off", async () => {
    await staff('post', `${patient.id}/family/${child}/medications`)
      .send({
        drugName: 'Salbutamol inhaler',
        frequency: 'specific_days',
        timesPerDay: 1,
        days: [0, 1, 2, 3, 4, 5, 6],
        startDate: day(5),
      })
      .expect(201);
    expect(
      (await list(`${patient.id}/family/${child}`)).map((m) => m.drugName),
    ).toEqual(['Salbutamol inhaler']);
    expect((await list()).map((m) => m.drugName)).not.toContain(
      'Salbutamol inhaler',
    );
    const theirs = (await mine(patient).today()).find(
      (m) => m.drugName === 'Salbutamol inhaler',
    )!;
    expect(theirs.forName).toBe('Medication Child');
    await mine(patient).take(theirs.id, 1).expect(204);
  });

  it('stops a medicine, with who and why', async () => {
    await staff('post', `${patient.id}/medications/${twiceDaily}/stop`)
      .send({ reason: 'Ankle swelling' })
      .expect(201);
    const stopped = (await list()).find((m) => m.id === twiceDaily)!;
    expect(stopped).toMatchObject({
      stopReason: 'Ankle swelling',
      stoppedByName: expect.stringContaining('Ayesha') as string,
    });
    expect(stopped.stoppedAt).not.toBeNull();
    // Off the patient's day, and can't be stopped twice.
    expect((await mine(patient).today()).map((m) => m.id)).not.toContain(
      twiceDaily,
    );
    await staff('post', `${patient.id}/medications/${twiceDaily}/stop`)
      .send({})
      .expect(404);
    // Not through someone else's record either.
    await staff('post', `${other.id}/medications/${asNeeded}/stop`)
      .send({})
      .expect(404);
  });

  describe('added by a nurse or junior doctor', () => {
    let nurse: TestUser;
    let junior: TestUser;
    const add = async (token: string, drugName: string) =>
      (
        await staff('post', `${patient.id}/medications`, token)
          .send({
            drugName,
            frequency: 'daily',
            timesPerDay: 1,
            startDate: day(10),
          })
          .expect(201)
      ).body as { id: string; awaitingConfirmation: boolean };
    const decide = (id: string, what: 'confirm' | 'stop', token?: string) =>
      staff('post', `${patient.id}/medications/${id}/${what}`, token).send({});
    const waiting = async () =>
      (
        (
          await t
            .http()
            .get(`${C}/medications/awaiting-confirmation`)
            .auth(tokens.doctor(), { type: 'bearer' })
            .expect(200)
        ).body as Array<{ id: string }>
      ).map((m) => m.id);

    beforeAll(async () => {
      nurse = await createUser();
      junior = await createPractitioner(t, 'Dr Junior Medicines');
      await t.db.insert(clinicStaff).values([
        {
          clinicId: SEED.clinicId,
          userId: nurse.id,
          role: 'nurse',
          status: 'active',
        },
        {
          clinicId: SEED.clinicId,
          userId: junior.id,
          role: 'junior_doctor',
          status: 'active',
        },
      ]);
      await t.db.insert(patientAssignments).values({
        clinicId: SEED.clinicId,
        juniorDoctorUserId: junior.id,
        patientId: patient.id,
      });
    });
    afterAll(async () => {
      await t.db
        .delete(patientAssignments)
        .where(eq(patientAssignments.juniorDoctorUserId, junior.id));
      await t.db
        .delete(clinicStaff)
        .where(inArray(clinicStaff.userId, [nurse.id, junior.id]));
    });

    it('waits for a doctor before the patient has it', async () => {
      for (const who of [nurse, junior]) {
        const { id, awaitingConfirmation } = await add(
          who.token,
          'Losartan 50 mg',
        );
        expect(awaitingConfirmation).toBe(true);
        expect(await waiting()).toContain(id);
        expect((await mine(patient).today()).map((m) => m.id)).not.toContain(
          id,
        );
        await mine(patient).take(id, 1).expect(404);

        // Not theirs to confirm, nor through someone else's record.
        await decide(id, 'confirm', who.token).expect(403);
        await staff('post', `${other.id}/medications/${id}/confirm`)
          .send({})
          .expect(404);

        await decide(id, 'confirm').expect(201);
        await decide(id, 'confirm').expect(404);
        expect(await waiting()).not.toContain(id);
        expect((await list()).find((m) => m.id === id)).toMatchObject({
          awaitingConfirmation: false,
          confirmedByName: expect.stringContaining('Ayesha') as string,
          // Nothing was missed while the patient couldn't see it.
          adherence: { status: 'too_soon' },
        });
        await mine(patient).take(id, 1).expect(204);
      }
    });

    it('never reaches the patient when a doctor removes it', async () => {
      const { id } = await add(nurse.token, 'Atenolol 50 mg');
      await decide(id, 'stop').expect(201);
      expect(await waiting()).not.toContain(id);
      await decide(id, 'confirm').expect(404);
      expect((await mine(patient).today()).map((m) => m.id)).not.toContain(id);
    });

    it("a doctor's own needs no one else", async () => {
      const { awaitingConfirmation } = await add(
        tokens.doctor(),
        'Bisoprolol 5 mg',
      );
      expect(awaitingConfirmation).toBe(false);
    });
  });

  it('is for clinical staff at a clinic that has seen them, and audited', async () => {
    await staff(
      'get',
      `${patient.id}/medications`,
      tokens.receptionist(),
    ).expect(403);
    await staff('post', `${patient.id}/medications`, tokens.receptionist())
      .send({})
      .expect(403);
    await staff('get', `${patient.id}/medications`, patient.token).expect(403);
    const elsewhere = await createClinicWithOwner(t);
    await t
      .http()
      .get(`/clinics/${elsewhere.clinicId}/patients/${patient.id}/medications`)
      .auth(elsewhere.owner.token, { type: 'bearer' })
      .expect(404);
    const rows = await t.db
      .select({ action: auditLog.action, type: auditLog.resourceType })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.patientId, patient.id),
          inArray(auditLog.resourceType, ['medication', 'medications']),
        ),
      );
    expect(rows).toEqual(
      expect.arrayContaining([
        { action: 'view', type: 'medications' },
        { action: 'create', type: 'medication' },
        { action: 'update', type: 'medication' },
      ]),
    );
  });

  it("shows a merged record's medicines to the account it was merged into", async () => {
    // The practice found the child also on another account, and merged
    // that record into the child's here (0033).
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    const organisationId = branch!.organisationId;
    const [merge] = await t.db
      .insert(practicePatientMerges)
      .values({
        organisationId,
        keptPatientId: patient.id,
        keptFamilyMemberId: child,
        mergedPatientId: other.id,
      })
      .returning();
    const [vitaminD] = await t.db
      .insert(medications)
      .values({
        organisationId,
        branchId: SEED.clinicId,
        patientId: other.id,
        drugName: 'Vitamin D 1000 IU',
        frequency: 'daily',
        timesPerDay: 1,
        startDate: day(5),
      })
      .returning();
    try {
      const theirs = (await mine(patient).today()).find(
        (m) => m.id === vitaminD!.id,
      );
      // Shown, and checked off, as the child's.
      expect(theirs).toMatchObject({
        forName: 'Medication Child',
        familyMemberId: child,
      });
      await mine(patient).take(vitaminD!.id, 1).expect(204);

      // Separated again: no longer theirs.
      await t.db
        .update(practicePatientMerges)
        .set({ undoneAt: new Date() })
        .where(eq(practicePatientMerges.id, merge!.id));
      expect((await mine(patient).today()).map((m) => m.id)).not.toContain(
        vitaminD!.id,
      );
      await mine(patient).untake(vitaminD!.id, 1).expect(404);
    } finally {
      await t.db
        .delete(practicePatientMerges)
        .where(eq(practicePatientMerges.id, merge!.id));
    }
  });
});
