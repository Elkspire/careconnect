import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinicStaff,
  familyMembers,
  patientAssignments,
  patientRecords,
  practicePatientBranches,
  practicePatientMerges,
  practicePatients,
  clinics,
  vitals,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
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

interface Timeline {
  notes: Array<{
    appointmentId: string;
    diagnosis: string | null;
    excerpt: string;
    authorName: string | null;
  }>;
  prescriptions: Array<{
    appointmentId: string;
    prescribedByName: string | null;
    awaitingCosign: boolean;
    items: Array<{ drugName: string }>;
  }>;
  readings: Array<{
    appointmentId: string;
    systolicMmhg: number | null;
    glucoseMgDl: number | null;
    spo2Percent: number | null;
    recordedByName: string | null;
  }>;
  records: Array<{ fileName: string; source: string }>;
  targets: Record<string, { low: number | null; high: number | null }>;
}

/** The patient record page: its header's details and its timeline. */
describe('Patient record and timeline (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let duplicate: TestUser;
  let junior: TestUser;
  let organisationId: string;
  let child: string;
  let selfVisit: string;
  let childVisit: string;
  let duplicateVisit: string;
  const people = () => [patient.id, duplicate.id];

  const visit = async (
    patientId: string,
    daysAgo: number,
    familyMemberId: string | null = null,
  ) => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        clinicId: SEED.clinicId,
        practitionerId: SEED.doctorId,
        patientId,
        subjectType: familyMemberId ? 'family_member' : 'self',
        familyMemberId,
        ...(await freeVisitWindow(t, new Date(Date.now() - daysAgo * DAY))),
        status: 'completed',
        reason: 'Timeline check',
      })
      .returning();
    return row!.id;
  };
  const note = (appointmentId: string, notes: string, diagnosis?: string) =>
    t
      .http()
      .post(`${C}/clinical-notes`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .send({ appointmentId, notes, diagnosis })
      .expect(201);
  const get = (path: string, token = tokens.doctor()) =>
    t.http().get(`${C}/patients/${path}`).auth(token, { type: 'bearer' });
  const timeline = async (path: string, token?: string) =>
    (await get(`${path}/timeline`, token).expect(200)).body as Timeline;

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Timeline Patient');
    duplicate = await createPatient(t, 'Timeline Duplicate');
    junior = await createUser();
    const [clinic] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = clinic!.organisationId;
    const [member] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Timeline Child',
        relationship: 'son',
      })
      .returning();
    child = member!.id;
    await t.db.insert(clinicStaff).values({
      clinicId: SEED.clinicId,
      userId: junior.id,
      role: 'junior_doctor',
      status: 'active',
      fullName: 'Timeline Junior',
    });

    selfVisit = await visit(patient.id, 10);
    childVisit = await visit(patient.id, 12, child);
    duplicateVisit = await visit(duplicate.id, 14);
    await note(selfVisit, 'x'.repeat(1000), 'Hypertension');
    await note(childVisit, 'Child note');
    await note(duplicateVisit, 'Duplicate note');
    await t
      .http()
      .post(`${C}/clinical-notes/${selfVisit}/prescription`)
      .auth(tokens.doctor(), { type: 'bearer' })
      .send({
        items: [{ drugName: 'Amlodipine', dosage: '5 mg' }],
      })
      .expect(201);
    await t.db.insert(vitals).values([
      { appointmentId: selfVisit, systolicMmhg: 151, recordedBy: junior.id },
      { appointmentId: childVisit, systolicMmhg: 99, recordedBy: junior.id },
      { appointmentId: duplicateVisit, systolicMmhg: 133 },
    ]);
    await t.db.insert(patientRecords).values([
      {
        patientId: patient.id,
        subjectType: 'self',
        recordType: 'lab_report',
        filePath: 'e2e/self.pdf',
        fileName: 'self.pdf',
        mimeType: 'application/pdf',
      },
      {
        patientId: patient.id,
        subjectType: 'family_member',
        familyMemberId: child,
        recordType: 'lab_report',
        filePath: 'e2e/child.pdf',
        fileName: 'child.pdf',
        mimeType: 'application/pdf',
      },
    ]);
  });

  afterAll(async () => {
    await t.db
      .delete(practicePatientMerges)
      .where(inArray(practicePatientMerges.keptPatientId, people()));
    await t.db
      .delete(patientAssignments)
      .where(eq(patientAssignments.juniorDoctorUserId, junior.id));
    await t.db
      .delete(patientRecords)
      .where(inArray(patientRecords.patientId, people()));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, people()));
    await t.db
      .delete(practicePatients)
      .where(inArray(practicePatients.patientId, people()));
    await t.db.delete(clinicStaff).where(eq(clinicStaff.userId, junior.id));
    await t.close();
  });

  it("has the person's own notes, prescriptions, readings and records", async () => {
    const own = await timeline(patient.id);
    expect(own.notes).toEqual([
      expect.objectContaining({
        appointmentId: selfVisit,
        diagnosis: 'Hypertension',
        excerpt: `${'x'.repeat(300)}…`,
        authorName: expect.stringContaining('Ayesha') as string,
      }),
    ]);
    expect(own.prescriptions).toEqual([
      expect.objectContaining({
        appointmentId: selfVisit,
        awaitingCosign: false,
        prescribedByName: expect.stringContaining('Ayesha') as string,
        items: [expect.objectContaining({ drugName: 'Amlodipine' })],
      }),
    ]);
    expect(own.readings).toEqual([
      expect.objectContaining({
        systolicMmhg: 151,
        // Named by their invite: they have no practitioner profile.
        recordedByName: 'Timeline Junior',
      }),
    ]);
    expect(own.records.map((r) => r.fileName)).toEqual(['self.pdf']);
  });

  it("keeps a family member's apart from the account holder's", async () => {
    const theirs = await timeline(`${patient.id}/family/${child}`);
    expect(theirs.notes.map((n) => n.excerpt)).toEqual(['Child note']);
    expect(theirs.prescriptions).toEqual([]);
    expect(theirs.readings.map((r) => r.systolicMmhg)).toEqual([99]);
    expect(theirs.records.map((r) => r.fileName)).toEqual(['child.pdf']);
  });

  it('is recorded in the audit log', async () => {
    await timeline(patient.id);
    const rows = await t.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.patientId, patient.id),
          eq(auditLog.resourceType, 'patient_timeline'),
        ),
      );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('takes glucose and oxygen saturation with the other readings', async () => {
    const save = (body: object) =>
      t
        .http()
        .put(`${C}/appointments/${selfVisit}/vitals`)
        .auth(tokens.doctor(), { type: 'bearer' })
        .send(body);
    await save({ spo2Percent: 101 }).expect(400);
    await save({ glucoseMgDl: 98.5 }).expect(400);
    await save({ glucoseMgDl: 182, spo2Percent: 93 }).expect(200);
    const [reading] = (await timeline(patient.id)).readings;
    // A partial save keeps what was measured before.
    expect(reading).toMatchObject({
      systolicMmhg: 151,
      glucoseMgDl: 182,
      spo2Percent: 93,
    });
  });

  describe('target ranges', () => {
    const put = (path: string, body: object, token = tokens.doctor()) =>
      t
        .http()
        .put(`${C}/patients/${path}/vital-targets`)
        .auth(token, { type: 'bearer' })
        .send(body);
    const targets = {
      systolic: { low: null, high: 129 },
      glucose: { low: 80, high: 160 },
    };

    it('are kept per person and come with the timeline', async () => {
      const res = await put(patient.id, targets).expect(200);
      expect(res.body).toEqual(targets);
      expect((await timeline(patient.id)).targets).toEqual(targets);
      expect((await timeline(`${patient.id}/family/${child}`)).targets).toEqual(
        {},
      );
      await put(`${patient.id}/family/${child}`, {
        temperature: { low: 96.5, high: 99.9 },
      }).expect(200);
      expect((await timeline(`${patient.id}/family/${child}`)).targets).toEqual(
        { temperature: { low: 96.5, high: 99.9 } },
      );
      expect((await timeline(patient.id)).targets).toEqual(targets);
    });

    it('must make sense', async () => {
      await put(patient.id, { glucose: { low: 200, high: 100 } }).expect(400);
      await put(patient.id, { glucose: { low: null, high: null } }).expect(400);
      await put(patient.id, { spo2: { low: 90, high: 120 } }).expect(400);
      await put(patient.id, { height: { low: 1, high: 2 } }).expect(400);
      expect((await timeline(patient.id)).targets).toEqual(targets);
    });

    it('are for clinical staff, and recorded in the audit log', async () => {
      await put(patient.id, {}, tokens.receptionist()).expect(403);
      const rows = await t.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.patientId, patient.id),
            eq(auditLog.resourceType, 'vital_targets'),
          ),
        );
      expect(rows.length).toBeGreaterThan(0);
    });

    it('go back to the usual ranges when cleared', async () => {
      expect((await put(patient.id, {}).expect(200)).body).toEqual({});
      expect((await timeline(patient.id)).targets).toEqual({});
    });
  });

  it('is refused to the front desk, other clinics and patients', async () => {
    await get(`${patient.id}/timeline`, tokens.receptionist()).expect(403);
    await get(`${patient.id}/timeline`, patient.token).expect(403);
    const other = await createClinicWithOwner(t);
    await t
      .http()
      .get(`/clinics/${other.clinicId}/patients/${patient.id}/timeline`)
      .auth(other.owner.token, { type: 'bearer' })
      .expect(404);
  });

  it('gives the front desk the visits, with doctor, type and reason', async () => {
    const res = await get(patient.id, tokens.receptionist()).expect(200);
    expect(res.body).toMatchObject({
      favorite: false,
      patient: { preferredLanguage: 'en' },
      appointments: [
        {
          appointmentId: selfVisit,
          visitType: 'in_clinic',
          reason: 'Timeline check',
          practitionerName: expect.stringContaining('Ayesha') as string,
          fromMrn: null,
        },
      ],
    });
  });

  it('opens for a family member registered here who has no visit yet', async () => {
    const [member] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Timeline Newborn',
        relationship: 'daughter',
      })
      .returning();
    const path = `${patient.id}/family/${member!.id}`;
    await get(path).expect(404);
    const [registered] = await t.db
      .insert(practicePatients)
      .values({
        organisationId,
        patientId: patient.id,
        familyMemberId: member!.id,
      })
      .returning();
    await t.db.insert(practicePatientBranches).values({
      practicePatientId: registered!.id,
      clinicId: SEED.clinicId,
    });
    const res = await get(path).expect(200);
    expect(res.body).toMatchObject({
      familyMember: { fullName: 'Timeline Newborn' },
      appointments: [],
    });
    expect(await timeline(path)).toEqual({
      notes: [],
      prescriptions: [],
      readings: [],
      records: [],
      targets: {},
    });
  });

  it('a junior doctor needs the patient assigned, and a merged record’s notes need that one too', async () => {
    await get(`${patient.id}/timeline`, junior.token).expect(404);
    await t.db.insert(patientAssignments).values({
      clinicId: SEED.clinicId,
      juniorDoctorUserId: junior.id,
      patientId: patient.id,
      assignedBy: SEED.doctorId,
    });
    await t.db.insert(practicePatientMerges).values({
      organisationId,
      keptPatientId: patient.id,
      mergedPatientId: duplicate.id,
      mergedBy: SEED.doctorId,
    });
    const visits = (body: Timeline) =>
      body.notes.map((n) => n.appointmentId).sort();
    expect(visits(await timeline(patient.id))).toEqual(
      [selfVisit, duplicateVisit].sort(),
    );
    expect(visits(await timeline(patient.id, junior.token))).toEqual([
      selfVisit,
    ]);
    // The child isn't assigned to them either.
    await get(`${patient.id}/family/${child}/timeline`, junior.token).expect(
      404,
    );
  });
});
