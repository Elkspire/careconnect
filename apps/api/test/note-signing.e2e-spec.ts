import { randomUUID } from 'node:crypto';
import { and, eq, inArray, like } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  clinicalNotes,
  clinicStaff,
  noteTemplates,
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

const CLINIC = `/clinics/${SEED.clinicId}`;
const NOTES = `${CLINIC}/clinical-notes`;
const TEMPLATES = `${CLINIC}/note-templates`;

interface Note {
  revision: number;
  notes: string;
  diagnosis: string | null;
  history: object;
  signedAt: string | null;
  signedByName: string | null;
}

/**
 * Visit notes (0059_note_drafts_templates.sql): a draft saves as it's
 * typed, until a doctor signs it. Then it can't change, and the patient
 * sees it. Templates are shared across the practice.
 */
describe('Signing notes, and note templates (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let nurse: TestUser;
  let staffDoctor: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };
  let appointmentId: string;
  const tag = randomUUID().slice(0, 6);
  const history = {
    symptoms: ['headache', 'tingling_feet'],
    onset: 'gradual',
    timing: ['morning'],
  };

  const call = (
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    token = tokens.doctor(),
  ) => t.http()[method](path).auth(token, { type: 'bearer' });
  const start = (body: object = { notes: 'First' }, token?: string) =>
    call('post', NOTES, token).send({ appointmentId, ...body });
  const save = (body: object, token?: string) =>
    call('patch', `${NOTES}/${appointmentId}`, token).send(body);
  const sign = (revision: number, token?: string) =>
    call('post', `${NOTES}/${appointmentId}/sign`, token).send({ revision });
  const read = async () =>
    (await call('get', `${NOTES}/${appointmentId}`).expect(200)).body as Note;
  const patientSees = async () =>
    (
      (
        await call(
          'get',
          '/patients/me/clinical-history',
          patient.token,
        ).expect(200)
      ).body as Array<{
        appointmentId: string;
        notes: string | null;
        diagnosis: string | null;
        history: object | null;
        prescriptionItems: unknown[];
      }>
    ).find((v) => v.appointmentId === appointmentId);

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Note Signing Patient');
    nurse = await createUser();
    staffDoctor = await createUser();
    otherClinic = await createClinicWithOwner(t);
    await t.db.insert(clinicStaff).values([
      {
        clinicId: SEED.clinicId,
        userId: nurse.id,
        role: 'nurse',
        status: 'active',
        fullName: 'Note Nurse',
      },
      {
        clinicId: SEED.clinicId,
        userId: staffDoctor.id,
        role: 'doctor',
        status: 'active',
        fullName: 'Dr Note Staff',
      },
    ]);
  });
  beforeEach(async () => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, new Date(Date.now() - 5 * 86_400_000))),
        status: 'completed',
      })
      .returning();
    appointmentId = row!.id;
  });
  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(noteTemplates)
      .where(like(noteTemplates.name, `% ${tag}`));
    await t.db
      .delete(clinicStaff)
      .where(inArray(clinicStaff.userId, [nurse.id, staffDoctor.id]));
    await t.close();
  });

  describe('a draft', () => {
    it('can start with a chip, and keeps what was picked', async () => {
      await start({ notes: '', history }).expect(201);
      expect(await read()).toMatchObject({
        notes: '',
        history,
        revision: 1,
        signedAt: null,
      });
      await save({ history: { ...history, symptoms: ['sneezing'] } }).expect(
        400,
      );
    });

    it('is refused if someone else has saved since', async () => {
      await start().expect(201);
      const saved = await save({ notes: 'Mine', revision: 1 }).expect(200);
      expect((saved.body as Note).revision).toBe(2);
      await save({ notes: 'From the old page', revision: 1 }, nurse.token)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'note_changed' }),
        );
      expect((await read()).notes).toBe('Mine');
      // Two people starting the same note: the first stands.
      await start({ notes: 'Second start' }, nurse.token)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'note_changed' }),
        );
    });

    it('takes the same save sent twice, its first reply lost', async () => {
      await start().expect(201);
      await start().expect(201);
      for (let i = 0; i < 2; i++) {
        const saved = await save({ notes: 'Mine', revision: 1 }).expect(200);
        expect((saved.body as Note).revision).toBe(2);
      }
      expect(await read()).toMatchObject({ notes: 'Mine', revision: 2 });
    });

    it('keeps one of two saves made at the same moment', async () => {
      await start().expect(201);
      const both = await Promise.all([
        save({ notes: 'A', revision: 1 }),
        save({ notes: 'B', revision: 1 }, nurse.token),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('is in the audit trail once per person, not once per save', async () => {
      await start().expect(201);
      for (let revision = 1; revision < 5; revision++) {
        await save({ notes: `Typing ${revision}`, revision }).expect(200);
      }
      await save({ notes: 'Nurse adds', revision: 5 }, nurse.token).expect(200);
      const entries = await t.db
        .select({ actor: auditLog.actorUserId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceId, appointmentId),
            eq(auditLog.resourceType, 'clinical_note'),
            eq(auditLog.action, 'update'),
          ),
        );
      expect(entries.map((e) => e.actor).sort()).toEqual(
        [SEED.doctorId, nurse.id].sort(),
      );
    });

    it('isn’t shown to the patient, though its prescription is', async () => {
      await start({ notes: 'Half a thou', diagnosis: 'Maybe flu' }).expect(201);
      expect(await patientSees()).toBeUndefined();
      await call('post', `${NOTES}/${appointmentId}/prescription`)
        .send({ items: [{ drugName: 'Paracetamol' }] })
        .expect(201);
      expect(await patientSees()).toMatchObject({
        notes: null,
        diagnosis: null,
        history: null,
        prescriptionItems: [
          expect.objectContaining({ drugName: 'Paracetamol' }),
        ],
      });
    });
  });

  describe('a signed note', () => {
    const signedNote = async () => {
      await start({ notes: 'Seen today', diagnosis: 'Flu', history }).expect(
        201,
      );
      await sign(1).expect(200);
    };

    it('says who signed it, and goes to the patient', async () => {
      await signedNote();
      const note = await read();
      expect(note.signedAt).toBeTruthy();
      expect(note.signedByName).toBeTruthy();
      expect(await patientSees()).toMatchObject({
        notes: 'Seen today',
        diagnosis: 'Flu',
        history,
      });
      const [entry] = await t.db
        .select({ actor: auditLog.actorUserId })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceId, appointmentId),
            eq(auditLog.resourceType, 'clinical_note_signature'),
          ),
        );
      expect(entry).toEqual({ actor: SEED.doctorId });
    });

    it('can’t be changed or signed again, by anyone', async () => {
      await signedNote();
      for (const attempt of [
        () => save({ notes: 'Changed' }),
        () => save({ notes: 'Changed', revision: 1 }),
        () => save({ diagnosis: 'Changed' }, nurse.token),
        () => sign(1),
        () => sign(1, staffDoctor.token),
        () => start({ notes: 'Over it' }),
      ]) {
        await attempt()
          .expect(409)
          .expect(({ body }) =>
            expect(body).toMatchObject({ code: 'note_signed' }),
          );
      }
      expect(await read()).toMatchObject({ notes: 'Seen today', revision: 1 });
    });

    it('is kept by the database too, but not its prescription', async () => {
      await signedNote();
      const here = eq(clinicalNotes.appointmentId, appointmentId);
      for (const change of [
        { notes: 'Changed' },
        { diagnosis: null },
        { history: { symptoms: [], onset: null, timing: [] } },
        { signedAt: null },
        { signedBy: nurse.id },
        { patientId: nurse.id },
      ]) {
        await expect(
          t.db.update(clinicalNotes).set(change).where(here),
        ).rejects.toMatchObject({ cause: { code: '23001' } });
      }
      await call('post', `${NOTES}/${appointmentId}/prescription`)
        .send({ items: [{ drugName: 'Paracetamol' }] })
        .expect(201);
      // As when the doctor's account is deleted.
      await t.db.update(clinicalNotes).set({ signedBy: null }).where(here);
      expect((await read()).signedAt).toBeTruthy();
    });

    it('is signed by a doctor, as they saw it, with something in it', async () => {
      await start({ notes: '  ' }).expect(201);
      await sign(1)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'note_empty' }),
        );
      await save({ notes: 'Nurse wrote this', revision: 1 }, nurse.token);
      await sign(2, nurse.token).expect(403);
      await sign(2, tokens.receptionist()).expect(403);
      await sign(1)
        .expect(409)
        .expect(({ body }) =>
          expect(body).toMatchObject({ code: 'note_changed' }),
        );
      await sign(2, staffDoctor.token).expect(200);
      expect((await read()).signedByName).toBe('Dr Note Staff');
    });
  });

  describe('templates', () => {
    interface Template {
      id: string;
      name: string;
      canEdit: boolean;
    }
    const template = (name: string, extra: object = {}) => ({
      name: `${name} ${tag}`,
      notes: 'Chest clear.',
      history,
      ...extra,
    });
    const list = async (token?: string) =>
      (
        (await call('get', TEMPLATES, token).expect(200)).body as Template[]
      ).filter((x) => x.name.endsWith(tag));
    const add = async (name: string, token?: string) =>
      (
        (await call('post', TEMPLATES, token).send(template(name)).expect(201))
          .body as { id: string }
      ).id;

    it('are shared, and changed by whoever added them or the owner', async () => {
      const mine = await add('Nurse', nurse.token);
      const owners = await add('Owner');
      expect(await list(nurse.token)).toEqual([
        expect.objectContaining({ id: mine, canEdit: true, history }),
        expect.objectContaining({ id: owners, canEdit: false }),
      ]);
      expect((await list()).every((x) => x.canEdit)).toBe(true);

      await call('put', `${TEMPLATES}/${owners}`, nurse.token)
        .send(template('Taken over'))
        .expect(403);
      await call('delete', `${TEMPLATES}/${owners}`, nurse.token).expect(403);
      await call('put', `${TEMPLATES}/${mine}`, nurse.token)
        .send(template('Nurse renamed'))
        .expect(200);
      await call('delete', `${TEMPLATES}/${mine}`).expect(204);
      await call('delete', `${TEMPLATES}/${mine}`).expect(404);
    });

    it('need a name of their own and some content', async () => {
      const first = await add('Same');
      const second = await add('Other');
      await call('post', TEMPLATES).send(template('SAME')).expect(409);
      await call('put', `${TEMPLATES}/${second}`)
        .send(template('same'))
        .expect(409);
      await call('put', `${TEMPLATES}/${first}`)
        .send(template('Same'))
        .expect(200);
      await call('post', TEMPLATES)
        .send(
          template('Empty', {
            notes: ' ',
            history: { symptoms: [], onset: null, timing: [] },
          }),
        )
        .expect(400);
    });

    it('stay within the practice', async () => {
      const id = await add('Private');
      const theirs = `/clinics/${otherClinic.clinicId}/note-templates`;
      const { token } = otherClinic.owner;
      await call('get', TEMPLATES, token).expect(403);
      expect((await call('get', theirs, token).expect(200)).body).toEqual([]);
      await call('put', `${theirs}/${id}`, token)
        .send(template('Stolen'))
        .expect(404);
      await call('delete', `${theirs}/${id}`, token).expect(404);
      // Not for staff who don't write notes.
      await call('get', TEMPLATES, tokens.receptionist()).expect(403);
    });
  });
});
