import { and, desc, eq, gte } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinics,
  notificationLog,
  payerCoverRules,
  practiceVisitTypes,
  practitionerClinic,
  preVisitForms,
} from '../src/common/database/schema';
import {
  bookFirstSlot,
  createClinicWithOwner,
  createPatient,
  createTestApp,
  daysAhead,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const DATE = daysAhead(8);

const ANSWERS = {
  symptoms: ['chest_pain', 'cough', 'cough'],
  otherSymptoms: ' ',
  seenBefore: false,
  discuss: 'Can I travel?',
  longTermConditions: 'Asthma',
  medicines: 'Salbutamol inhaler',
  allergies: '',
};

describe('Directory filters and the pre-visit form (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  describe('directory filters', () => {
    let owner: TestUser;
    let clinicId: string;

    interface Listing {
      practitionerId: string;
      videoFee: string | null;
      acceptsSehatCard: boolean;
    }
    /** This clinic's own listing in the results, if the filters let it through. */
    const find = async (filters: Record<string, string>) => {
      const res = await t
        .http()
        .get('/directory/practitioners')
        .query({
          city: 'Lahore',
          area: 'DHA',
          q: 'Dr Other Clinic',
          pageSize: 50,
          ...filters,
        })
        .expect(200);
      const body = res.body as { results: Listing[]; total: number };
      expect(body.total).toBeGreaterThanOrEqual(body.results.length);
      return body.results.find((r) => r.practitionerId === owner.id);
    };

    beforeAll(async () => {
      ({ owner, clinicId } = await createClinicWithOwner(t));
      // In-clinic 2,000 and video 3,000.
      const values = {
        practitionerId: owner.id,
        clinicId,
        consultationFee: '2000',
        slotLengthMinutes: 20,
      };
      const [practice] = await t.db
        .insert(practitionerClinic)
        .values(values)
        .onConflictDoUpdate({
          target: [
            practitionerClinic.practitionerId,
            practitionerClinic.clinicId,
          ],
          set: values,
        })
        .returning();
      await t.db
        .insert(practiceVisitTypes)
        .values([
          {
            practitionerClinicId: practice!.id,
            visitType: 'in_clinic',
            fee: '2000',
          },
          {
            practitionerClinicId: practice!.id,
            visitType: 'video',
            fee: '3000',
          },
        ])
        .onConflictDoNothing();
    });

    afterAll(async () => {
      // Out of the public directory again.
      await t.db
        .update(practitionerClinic)
        .set({ isActive: false })
        .where(eq(practitionerClinic.clinicId, clinicId));
    });

    it('filters by gender', async () => {
      expect(await find({ gender: 'female' })).toBeDefined();
      expect(await find({ gender: 'male' })).toBeUndefined();
    });

    it('means the video fee when looking for video', async () => {
      expect(Number((await find({ video: '1' }))?.videoFee)).toBe(3000);
      expect(await find({ maxFee: '2500' })).toBeDefined();
      expect(await find({ maxFee: '1500' })).toBeUndefined();
      expect(await find({ maxFee: '2500', video: '1' })).toBeUndefined();
      expect(await find({ maxFee: '3000', video: '1' })).toBeDefined();
    });

    it('Sehat Card means it pays towards the consultation', async () => {
      expect(await find({ sehatCard: '1' })).toBeUndefined();
      const [branch] = await t.db
        .select({ organisationId: clinics.organisationId })
        .from(clinics)
        .where(eq(clinics.id, clinicId));
      const organisationId = branch!.organisationId;
      await t.db.insert(payerCoverRules).values({
        organisationId,
        payer: 'sehat_card',
        category: 'lab',
        percent: 100,
      });
      expect(await find({ sehatCard: '1' })).toBeUndefined();
      await t.db.insert(payerCoverRules).values({
        organisationId,
        payer: 'sehat_card',
        category: 'consultation',
        percent: 50,
      });
      expect((await find({ sehatCard: '1' }))?.acceptsSehatCard).toBe(true);
    });

    it('refuses a filter it does not know', () =>
      t
        .http()
        .get('/directory/practitioners')
        .query({ city: 'Lahore', video: '0' })
        .expect(400));
  });

  describe('pre-visit form', () => {
    let patient: TestUser;
    let other: TestUser;
    let appointmentId: string;
    beforeAll(async () => {
      patient = await createPatient(t);
      other = await createPatient(t);
      ({ appointmentId } = await bookFirstSlot(t, patient, DATE));
    });
    afterAll(async () => {
      // Its alert goes with it, or the demo clinic keeps it.
      await t.db
        .delete(preVisitForms)
        .where(eq(preVisitForms.appointmentId, appointmentId));
      await releaseAppointments(t, [patient.id]);
    });

    const url = () => `/booking/appointments/${appointmentId}/pre-visit-form`;
    const send = (token: string, body: object) =>
      t.http().put(url()).auth(token, { type: 'bearer' }).send(body);
    const clinicRead = (token: string, clinicId = SEED.clinicId) =>
      t
        .http()
        .get(
          `/clinics/${clinicId}/clinical-notes/${appointmentId}/pre-visit-form`,
        )
        .auth(token, { type: 'bearer' });
    const sentAt = async () => {
      const res = await t
        .http()
        .get('/booking/appointments')
        .auth(patient.token, { type: 'bearer' })
        .expect(200);
      return (
        res.body as Array<{ id: string; preVisitSentAt: string | null }>
      ).find((a) => a.id === appointmentId)!.preVisitSentAt;
    };

    it('is empty until sent, for the patient and the doctor', async () => {
      const mine = await t
        .http()
        .get(url())
        .auth(patient.token, { type: 'bearer' })
        .expect(200);
      expect(mine.body).toEqual({ form: null });
      expect(await sentAt()).toBeNull();
      const res = await clinicRead(tokens.doctor()).expect(200);
      expect(res.body).toEqual({ form: null });
    });

    it('needs a symptom, picked or described', async () => {
      await send(patient.token, { ...ANSWERS, symptoms: [] }).expect(400);
      await send(patient.token, { ...ANSWERS, symptoms: ['plague'] }).expect(
        400,
      );
    });

    it('reaches the doctor, and the look is audited', async () => {
      const before = new Date();
      await send(patient.token, ANSWERS).expect(200);
      expect(await sentAt()).not.toBeNull();
      const res = await clinicRead(tokens.doctor()).expect(200);
      expect((res.body as { form: object }).form).toMatchObject({
        symptoms: ['chest_pain', 'cough'],
        otherSymptoms: null,
        seenBefore: false,
        discuss: 'Can I travel?',
        allergies: null,
      });
      const [entry] = await t.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceType, 'pre_visit_form'),
            gte(auditLog.createdAt, before),
          ),
        )
        .orderBy(desc(auditLog.createdAt))
        .limit(1);
      expect(entry).toMatchObject({ action: 'view' });
    });

    describe('red flags', () => {
      interface AlertRow {
        id: string;
        preVisitAppointmentId: string | null;
        ruleHits: object[];
        doctorName: string | null;
      }
      const alertHere = async (path = '') => {
        const res = await t
          .http()
          .get(`/clinics/${SEED.clinicId}/vital-alerts${path}`)
          .auth(tokens.doctor(), { type: 'bearer' })
          .expect(200);
        return (res.body as AlertRow[]).find(
          (a) => a.preVisitAppointmentId === appointmentId,
        );
      };
      const messages = () =>
        t.db
          .select({ message: notificationLog.message })
          .from(notificationLog)
          .where(
            and(
              eq(notificationLog.relatedAppointmentId, appointmentId),
              eq(notificationLog.eventType, 'pre_visit.red_flag'),
              eq(notificationLog.channel, 'in_app'),
            ),
          );

      it('alert the clinic, without the symptom in the message', async () => {
        expect(await alertHere()).toMatchObject({
          ruleHits: [{ kind: 'red_flag', symptom: 'chest_pain' }],
          doctorName: expect.any(String) as string,
        });
        const sent = await messages();
        expect(sent.length).toBeGreaterThan(0);
        expect(sent[0]!.message).toContain('Urgent');
        expect(sent[0]!.message).not.toMatch(/chest/i);
      });

      it('are told once, and stay when the patient takes them back', async () => {
        const before = (await messages()).length;
        await send(patient.token, ANSWERS).expect(200);
        await send(patient.token, { ...ANSWERS, symptoms: ['cough'] }).expect(
          200,
        );
        expect(await messages()).toHaveLength(before);
        expect(await alertHere()).toBeDefined();
      });

      it('open again only for a new one', async () => {
        const before = (await messages()).length;
        const { id } = (await alertHere())!;
        await t
          .http()
          .post(`/clinics/${SEED.clinicId}/vital-alerts/${id}/acknowledge`)
          .auth(tokens.doctor(), { type: 'bearer' })
          .send({ note: 'Called them' })
          .expect((res) => expect(res.status).toBeLessThan(300));
        await send(patient.token, ANSWERS).expect(200);
        expect(await alertHere()).toBeUndefined();
        expect(await alertHere('/acknowledged')).toBeDefined();

        await send(patient.token, {
          ...ANSWERS,
          symptoms: ['chest_pain', 'fainting'],
        }).expect(200);
        expect((await alertHere())!.ruleHits).toHaveLength(2);
        expect((await messages()).length).toBeGreaterThan(before);
      });
    });

    it('is replaced when sent again', async () => {
      await send(patient.token, {
        ...ANSWERS,
        symptoms: [],
        otherSymptoms: 'Lump on my arm',
      }).expect(200);
      const res = await t
        .http()
        .get(url())
        .auth(patient.token, { type: 'bearer' })
        .expect(200);
      expect((res.body as { form: object }).form).toMatchObject({
        symptoms: [],
        otherSymptoms: 'Lump on my arm',
      });
    });

    it("is nobody else's to read or write", async () => {
      await send(other.token, ANSWERS).expect(404);
      await t
        .http()
        .get(url())
        .auth(other.token, { type: 'bearer' })
        .expect(404);
      await clinicRead(other.token).expect(403);
      // Another practice's owner, through their own clinic.
      const elsewhere = await createClinicWithOwner(t);
      await clinicRead(elsewhere.owner.token, elsewhere.clinicId).expect(404);
    });

    it('closes with the visit', async () => {
      await t.db
        .update(appointments)
        .set({ status: 'cancelled' })
        .where(eq(appointments.id, appointmentId));
      await send(patient.token, ANSWERS).expect(409);
    });
  });
});
