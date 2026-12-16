import { and, eq, inArray } from 'drizzle-orm';
import {
  clinicalNotes,
  clinics,
  clinicStaff,
  notificationLog,
  organisationSettings,
  patientAssignments,
  patients,
} from '../src/common/database/schema';
import {
  bookFirstSlot,
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  daysAhead,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;
const RX = [{ drugName: 'Paracetamol', dosage: '500mg' }];

describe('Co-sign and security settings (e2e)', () => {
  let t: TestApp;
  let juniorDoctor: TestUser;
  let staffDoctor: TestUser;
  let nurse: TestUser;
  let patient: TestUser;
  let appointmentId: string;
  const as: Record<string, () => string> = { ...tokens };

  beforeAll(async () => {
    t = await createTestApp();
    juniorDoctor = await createPractitioner(t, 'Dr Junior Cosign');
    staffDoctor = await createPractitioner(t, 'Dr Staff Cosign');
    nurse = await createUser();
    await t.db.insert(clinicStaff).values([
      {
        clinicId: SEED.clinicId,
        userId: juniorDoctor.id,
        role: 'junior_doctor',
        status: 'active',
      },
      {
        clinicId: SEED.clinicId,
        userId: staffDoctor.id,
        role: 'doctor',
        status: 'active',
      },
      {
        clinicId: SEED.clinicId,
        userId: nurse.id,
        role: 'nurse',
        status: 'active',
      },
    ]);
    as.juniorDoctor = () => juniorDoctor.token;
    as.staffDoctor = () => staffDoctor.token;
    as.nurse = () => nurse.token;
    as.patient = () => patient.token;

    patient = await createPatient(t, 'Cosign Patient');
    // Test users sign in by email; give this one a number to mask.
    await t.db
      .update(patients)
      .set({ phone: `+9239${String(Date.now()).slice(-8)}` })
      .where(eq(patients.id, patient.id));
    ({ appointmentId } = await bookFirstSlot(t, patient, daysAhead(15)));
    await t.db.insert(patientAssignments).values({
      clinicId: SEED.clinicId,
      juniorDoctorUserId: juniorDoctor.id,
      patientId: patient.id,
    });
  });
  afterAll(async () => {
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    await t.db
      .delete(organisationSettings)
      .where(eq(organisationSettings.organisationId, branch!.organisationId));
    await t.db
      .delete(patientAssignments)
      .where(eq(patientAssignments.juniorDoctorUserId, juniorDoctor.id));
    await releaseAppointments(t, [patient.id]);
    await t.db
      .delete(clinicStaff)
      .where(
        inArray(clinicStaff.userId, [
          juniorDoctor.id,
          staffDoctor.id,
          nurse.id,
        ]),
      );
    await t.close();
  });

  const call = (
    method: 'get' | 'post' | 'put',
    who: string,
    path: string,
    body?: object,
  ) => {
    const req = t.http()[method](path).auth(as[who]!(), { type: 'bearer' });
    return body ? req.send(body) : req;
  };
  const note = `${CLINIC}/clinical-notes`;
  const prescribe = (who: string) =>
    call('post', who, `${note}/${appointmentId}/prescription`, { items: RX });
  /** Co-signs what's there now, as the page does. */
  const cosign = async (who: string) => {
    const items = (
      await call(
        'get',
        'doctor',
        `${note}/${appointmentId}/prescription`,
      ).expect(200)
    ).body as Array<{ id: string }>;
    return call('post', who, `${note}/${appointmentId}/prescription/cosign`, {
      itemIds: items.map((i) => i.id),
    });
  };
  const history = async () =>
    (await call('get', 'patient', '/patients/me/clinical-history').expect(200))
      .body as Array<{
      appointmentId: string;
      prescriptionAwaitingCosign: boolean;
      prescriptionItems: unknown[];
    }>;
  const visit = async () =>
    (await history()).find((v) => v.appointmentId === appointmentId)!;

  describe('co-sign', () => {
    beforeEach(() =>
      call('post', 'doctor', note, {
        appointmentId,
        notes: 'Seen today',
      }).expect(201),
    );
    afterEach(() =>
      t.db
        .delete(clinicalNotes)
        .where(eq(clinicalNotes.appointmentId, appointmentId)),
    );

    it("holds a junior doctor's prescription back from the patient until the owner co-signs", async () => {
      const saved = await prescribe('juniorDoctor').expect(201);
      expect(saved.body).toMatchObject({ awaitingCosign: true });

      expect(await visit()).toMatchObject({
        prescriptionAwaitingCosign: true,
        prescriptionItems: [],
      });
      const queue = await call(
        'get',
        'doctor',
        `${note}/awaiting-cosign`,
      ).expect(200);
      expect(queue.body).toContainEqual(
        expect.objectContaining({
          appointmentId,
          prescribedByName: 'Dr Junior Cosign',
        }),
      );
      const staffView = await call(
        'get',
        'juniorDoctor',
        `${note}/${appointmentId}`,
      ).expect(200);
      expect(staffView.body).toMatchObject({
        prescriptionAwaitingCosign: true,
        prescribedBy: juniorDoctor.id,
        prescribedByName: 'Dr Junior Cosign',
      });

      expect((await cosign('doctor')).status).toBe(201);
      expect(await visit()).toMatchObject({
        prescriptionAwaitingCosign: false,
        prescriptionItems: [
          expect.objectContaining({ drugName: 'Paracetamol' }),
        ],
      });
      // Nothing left to co-sign.
      expect((await cosign('doctor')).status).toBe(409);
    });

    it('tells the owner in the app', async () => {
      await prescribe('juniorDoctor').expect(201);
      // The listener runs after the response.
      await new Promise((r) => setTimeout(r, 500));
      const rows = await t.db
        .select({ channel: notificationLog.channel })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.eventType, 'prescription.awaiting_cosign'),
            eq(notificationLog.recipientUserId, SEED.doctorId),
            eq(notificationLog.relatedAppointmentId, appointmentId),
          ),
        );
      expect(rows.map((r) => r.channel)).toContain('in_app');
    });

    it('a doctor, and the owner, prescribe without one', async () => {
      const res = await prescribe('staffDoctor').expect(201);
      expect(res.body).toMatchObject({ awaitingCosign: false });
      expect((await visit()).prescriptionItems).toHaveLength(1);
      await prescribe('doctor').expect(201);
      expect((await visit()).prescriptionAwaitingCosign).toBe(false);
    });

    it('a doctor the owner took "Sign without co-sign" from needs one', async () => {
      await t.db
        .update(clinicStaff)
        .set({ revokedPermissions: ['signWithoutCosign'] })
        .where(eq(clinicStaff.userId, staffDoctor.id));
      try {
        const res = await prescribe('staffDoctor').expect(201);
        expect(res.body).toMatchObject({ awaitingCosign: true });
      } finally {
        await t.db
          .update(clinicStaff)
          .set({ revokedPermissions: [] })
          .where(eq(clinicStaff.userId, staffDoctor.id));
      }
    });

    it('a change after the co-sign needs a new one', async () => {
      await prescribe('juniorDoctor').expect(201);
      expect((await cosign('doctor')).status).toBe(201);
      await prescribe('juniorDoctor').expect(201);
      expect(await visit()).toMatchObject({
        prescriptionAwaitingCosign: true,
        prescriptionItems: [],
      });
    });

    it('only the owner co-signs or sees the queue', async () => {
      await prescribe('juniorDoctor').expect(201);
      for (const who of ['staffDoctor', 'juniorDoctor', 'nurse']) {
        expect((await cosign(who)).status).toBe(403);
        await call('get', who, `${note}/awaiting-cosign`).expect(403);
      }
    });
  });

  describe('security settings', () => {
    const settings = `${CLINIC}/security-settings`;
    const phoneIn = async (who: string) => {
      const res = await call('get', who, `${CLINIC}/patients`).expect(200);
      return (res.body as Array<{ patientId: string; phone: string }>).find(
        (p) => p.patientId === patient.id,
      )!.phone;
    };

    it('start with the plan defaults: everything on', async () => {
      const res = await call('get', 'doctor', settings).expect(200);
      expect(res.body).toEqual({
        maskPatientIdentifiers: true,
        autoLockIdle: true,
        recordingConsentPrompt: true,
        requireSecondStep: false,
      });
    });

    it('mask patient numbers for everyone but practitioners', async () => {
      expect(await phoneIn('receptionist')).toMatch(/^\+\d{5}•+\d{3}$/);
      const full = await phoneIn('doctor');
      expect(full).toMatch(/^\+\d+$/);
      expect(await phoneIn('staffDoctor')).toBe(full);
      expect(await phoneIn('juniorDoctor')).toBe(full);

      const detail = await call(
        'get',
        'receptionist',
        `${CLINIC}/patients/${patient.id}`,
      ).expect(200);
      expect(
        (detail.body as { patient: { phone: string } }).patient.phone,
      ).toContain('•');
    });

    it('the owner can turn masking and auto-lock off', async () => {
      const off = {
        maskPatientIdentifiers: false,
        autoLockIdle: false,
        recordingConsentPrompt: true,
        requireSecondStep: false,
      };
      const res = await call('put', 'doctor', settings, off).expect(200);
      expect(res.body).toEqual(off);
      expect(await phoneIn('receptionist')).not.toContain('•');

      const me = await call('get', 'receptionist', '/me').expect(200);
      expect(
        (
          me.body as {
            clinicStaff: Array<{ clinicId: string; autoLockIdle: boolean }>;
          }
        ).clinicStaff.find((s) => s.clinicId === SEED.clinicId),
      ).toMatchObject({ autoLockIdle: false });

      await call('put', 'doctor', settings, {
        ...off,
        maskPatientIdentifiers: true,
        autoLockIdle: true,
      }).expect(200);
    });

    it('only the owner reads or changes them', async () => {
      for (const who of ['staffDoctor', 'receptionist']) {
        await call('get', who, settings).expect(403);
        await call('put', who, settings, {
          maskPatientIdentifiers: false,
          autoLockIdle: false,
          recordingConsentPrompt: false,
          requireSecondStep: false,
        }).expect(403);
      }
    });
  });
});
