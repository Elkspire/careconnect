import { randomUUID } from 'node:crypto';
import type { CurrentMedicine, DiagnosisCode } from '@careconnect/validation';
import { eq, like } from 'drizzle-orm';
import {
  appointments,
  clinicalNotes,
  clinics,
  medicalSummaries,
  medications,
  noteTemplates,
  practicePatientMerges,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  freeVisitWindow,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const NOTES = `${CLINIC}/clinical-notes`;
const I10 = { code: 'I10', title: 'Essential (primary) hypertension' };
const KNEE = {
  site: 'right_knee',
  score: 6,
  types: ['aching', 'swelling'],
  note: 'Worse on stairs',
};

/**
 * Diagnosis codes and the pain map on a visit's note, the repeated-medicine
 * check on its prescription, and directions in Urdu
 * (0061_diagnosis_codes_pain_directions.sql).
 */
describe('Diagnosis codes, pain map, repeated medicines, Urdu directions (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let organisationId: string;
  let appointmentId: string;
  const tag = randomUUID().slice(0, 6);

  const call = (
    method: 'get' | 'post' | 'patch',
    path: string,
    token = tokens.doctor(),
  ) => t.http()[method](path).auth(token, { type: 'bearer' });
  const visit = async (patientId: string) => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, new Date(Date.now() - 4 * 86_400_000))),
        status: 'completed',
      })
      .returning();
    return row!.id;
  };
  const start = (body: object = { notes: 'Seen' }, id = appointmentId) =>
    call('post', NOTES).send({ appointmentId: id, ...body });
  const save = (body: object) =>
    call('patch', `${NOTES}/${appointmentId}`).send(body);
  const prescribe = (items: object[], extra: object = {}, id = appointmentId) =>
    call('post', `${NOTES}/${id}/prescription`).send({ items, ...extra });
  const patientSees = async () =>
    (
      (
        await call(
          'get',
          '/patients/me/clinical-history',
          patient.token,
        ).expect(200)
      ).body as Array<{ appointmentId: string }>
    ).find((v) => v.appointmentId === appointmentId);
  const taking = async () =>
    (
      await call('get', `${NOTES}/${appointmentId}/current-medicines`).expect(
        200,
      )
    ).body as CurrentMedicine[];
  const listMedicine = (patientId: string, drugName: string, extra = {}) =>
    t.db.insert(medications).values({
      organisationId,
      branchId: SEED.clinicId,
      patientId,
      drugName,
      frequency: 'daily',
      timesPerDay: 1,
      startDate: '2026-01-01',
      ...extra,
    });

  beforeAll(async () => {
    t = await createTestApp();
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = branch!.organisationId;
  });
  // A new patient each time: what one is taking must not reach the next test.
  beforeEach(async () => {
    patient = await createPatient(t, `Safety Patient ${tag}`);
    appointmentId = await visit(patient.id);
  });
  afterEach(async () => {
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
  });
  afterAll(async () => {
    await t.db
      .delete(noteTemplates)
      .where(like(noteTemplates.name, `% ${tag}`));
    await t.close();
  });

  describe('diagnosis codes', () => {
    it('are searched by staff who write notes', async () => {
      const search = (q: string, token?: string) =>
        call('get', `${CLINIC}/icd10?q=${encodeURIComponent(q)}`, token);
      const found = (await search('high blood pressure').expect(200))
        .body as DiagnosisCode[];
      expect(found[0]).toEqual(I10);
      expect(
        ((await search('').expect(200)).body as DiagnosisCode[]).length,
      ).toBeGreaterThan(10);
      await search('flu', tokens.receptionist()).expect(403);
      await search('flu', patient.token).expect(403);
    });

    it('are kept with the list’s own title, and only if they exist', async () => {
      await start({
        notes: '',
        diagnosisCodes: [{ code: 'I10', title: 'Something else' }],
      }).expect(201);
      const note = await call('get', `${NOTES}/${appointmentId}`).expect(200);
      expect(note.body).toMatchObject({ diagnosisCodes: [I10], revision: 1 });
      for (const diagnosisCodes of [
        [{ code: 'I99X', title: 'No such code' }],
        [I10, I10],
        [{ code: 'nonsense', title: 'x' }],
      ]) {
        await save({ diagnosisCodes, revision: 1 }).expect(400);
      }
    });

    it('are part of a template', async () => {
      await call('post', `${CLINIC}/note-templates`)
        .send({
          name: `BP ${tag}`,
          notes: '',
          history: { symptoms: [], onset: null, timing: [] },
          diagnosisCodes: [I10],
        })
        .expect(201);
      const list = await call('get', `${CLINIC}/note-templates`).expect(200);
      expect(list.body).toContainEqual(
        expect.objectContaining({ name: `BP ${tag}`, diagnosisCodes: [I10] }),
      );
    });
  });

  describe('the pain map', () => {
    it('takes one score from 0 to 10 for each place', async () => {
      await start({ notes: '', painPoints: [KNEE] }).expect(201);
      for (const painPoints of [
        [{ ...KNEE, score: 11 }],
        [{ ...KNEE, score: 4.5 }],
        [{ ...KNEE, site: 'left_wing' }],
        [KNEE, KNEE],
      ]) {
        await save({ painPoints, revision: 1 }).expect(400);
      }
      await save({ painPoints: [{ ...KNEE, score: 0 }], revision: 1 }).expect(
        200,
      );
    });

    it('is on the record for staff, and for the patient once signed', async () => {
      await start({
        notes: 'Knee',
        painPoints: [KNEE],
        diagnosisCodes: [I10],
      }).expect(201);
      const timeline = await call(
        'get',
        `${CLINIC}/patients/${patient.id}/timeline`,
      ).expect(200);
      expect((timeline.body as { notes: object[] }).notes).toEqual([
        expect.objectContaining({
          painPoints: [KNEE],
          diagnosisCodes: [I10],
          signed: false,
        }),
      ]);
      expect(await patientSees()).toBeUndefined();
      await call('post', `${NOTES}/${appointmentId}/sign`)
        .send({ revision: 1 })
        .expect(200);
      expect(await patientSees()).toMatchObject({
        painPoints: [KNEE],
        diagnosisCodes: [I10],
      });
    });

    it('is locked with the rest of the note, like the codes', async () => {
      await start({ notes: '', painPoints: [KNEE] }).expect(201);
      // A pain point alone is something to sign.
      await call('post', `${NOTES}/${appointmentId}/sign`)
        .send({ revision: 1 })
        .expect(200);
      await save({ painPoints: [] }).expect(409);
      for (const change of [{ painPoints: [] }, { diagnosisCodes: [I10] }]) {
        await expect(
          t.db
            .update(clinicalNotes)
            .set(change)
            .where(eq(clinicalNotes.appointmentId, appointmentId)),
        ).rejects.toMatchObject({ cause: { code: '23001' } });
      }
    });
  });

  describe('a repeated medicine', () => {
    const refused = (items: object[]) =>
      prescribe(items)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'repeated_medicine' }),
        );

    it('is refused until the prescriber has seen it', async () => {
      await start().expect(201);
      await listMedicine(patient.id, 'Panadol');
      await refused([{ drugName: 'Calpol 500 mg' }]);
      const none = await call('get', `${NOTES}/${appointmentId}/prescription`);
      expect(none.body).toEqual([]);
      await prescribe([{ drugName: 'Calpol 500 mg' }], {
        repeatsSeen: [{ drugName: 'Calpol 500 mg', other: 'Panadol' }],
      }).expect(201);
      // Seeing one isn't seeing another, e.g. added since the page opened.
      await listMedicine(patient.id, 'Warfarin');
      await prescribe(
        [{ drugName: 'Calpol 500 mg' }, { drugName: 'Warfarin' }],
        {
          repeatsSeen: [{ drugName: 'Calpol 500 mg', other: 'Panadol' }],
        },
      ).expect(409);
      // Two of one kind, and the same one twice on a prescription.
      await refused([{ drugName: 'Brufen' }, { drugName: 'Voltral' }]);
      await refused([{ drugName: 'Losartan' }, { drugName: 'Cozaar' }]);
      await prescribe([{ drugName: 'Amlodipine' }]).expect(201);
    });

    it('is looked for in the list, the summary and other visits’ prescriptions', async () => {
      await start().expect(201);
      await listMedicine(patient.id, 'Amlodipine');
      await listMedicine(patient.id, 'Stopped', { stoppedAt: new Date() });
      await listMedicine(patient.id, 'Finished', { endDate: '2026-02-01' });
      await t.db.insert(medicalSummaries).values({
        patientId: patient.id,
        subjectType: 'self',
        activeMedications: ['Metformin 500 mg'],
      });
      const other = await visit(patient.id);
      await start({ notes: 'Another visit' }, other).expect(201);
      await prescribe(
        [
          { drugName: 'Risek', duration: '2 weeks' },
          { drugName: 'Novidat' },
          { drugName: 'Rigix', duration: 'continue' },
        ],
        {},
        other,
      ).expect(201);
      // This visit's own prescription isn't something they're already on.
      await prescribe([{ drugName: 'Ventolin' }]).expect(201);
      expect(
        (await taking()).map((m) => `${m.source} ${m.name}`).sort(),
      ).toEqual([
        'prescription Novidat',
        'prescription Rigix',
        'prescription Risek',
        'record Amlodipine',
        'summary Metformin 500 mg',
      ]);
      await prescribe([{ drugName: 'Ventolin' }]).expect(201);
      await refused([{ drugName: 'Omeprazole' }]);
      await refused([{ drugName: 'Glucophage' }]);
    });

    it('is found on a record the practice merged into theirs', async () => {
      await start().expect(201);
      const duplicate = await createPatient(t, `Safety Duplicate ${tag}`);
      await listMedicine(duplicate.id, 'Warfarin');
      expect(await taking()).toEqual([]);
      const [merge] = await t.db
        .insert(practicePatientMerges)
        .values({
          organisationId,
          keptPatientId: patient.id,
          mergedPatientId: duplicate.id,
          mergedBy: SEED.doctorId,
        })
        .returning();
      expect(await taking()).toMatchObject([{ name: 'Warfarin' }]);
      await t.db
        .update(practicePatientMerges)
        .set({ undoneAt: new Date() })
        .where(eq(practicePatientMerges.id, merge!.id));
      expect(await taking()).toEqual([]);
    });

    it('doesn’t show one practice another’s list', async () => {
      await start().expect(201);
      const other = await createClinicWithOwner(t);
      const [theirs] = await t.db
        .select({ organisationId: clinics.organisationId })
        .from(clinics)
        .where(eq(clinics.id, other.clinicId));
      await listMedicine(patient.id, 'Their medicine', {
        organisationId: theirs!.organisationId,
        branchId: other.clinicId,
      });
      expect(await taking()).toEqual([]);
      const path = `${NOTES}/${appointmentId}/current-medicines`;
      await call('get', path, other.owner.token).expect(403);
      await call('get', path, tokens.receptionist()).expect(403);
    });
  });

  it('gives the patient their directions in Urdu', async () => {
    await start().expect(201);
    const item = {
      drugName: 'Panadol',
      dosage: '1 tablet',
      frequency: '1+0+1',
      directionsUr: 'صبح ایک گولی، رات کو ایک گولی',
    };
    await prescribe([item, { drugName: 'Ventolin' }]).expect(201);
    const saved = await call('get', `${NOTES}/${appointmentId}/prescription`);
    expect(saved.body).toMatchObject([item, { directionsUr: null }]);
    expect(await patientSees()).toMatchObject({
      prescriptionItems: [item, { directionsUr: null }],
    });
    await prescribe([{ ...item, directionsUr: 'ا'.repeat(301) }]).expect(400);
  });
});
