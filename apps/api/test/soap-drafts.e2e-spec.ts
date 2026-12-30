import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  callTranscriptLines,
  callTranscripts,
  clinicalNotes,
  preVisitForms,
  soapDrafts,
  vitals,
} from '../src/common/database/schema';
import { CHAT_CRYPTO, type ChatCrypto } from '../src/modules/chat/chat-crypto';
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

interface Sections {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
}
interface Draft {
  id: string;
  drafter: string;
  lineCount: number;
  acceptedAt: string | null;
  sections: Sections | null;
}

/**
 * Drafted notes (0082): from a visit's saved call transcript and pre-visit
 * answers, in SOAP form, for the doctor to change and accept. Here with
 * the built-in outline (SOAP_DRAFTER unset outside production).
 */
describe('Drafted SOAP notes (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };
  let appointmentId: string;

  const path = (clinicId = SEED.clinicId) =>
    `/clinics/${clinicId}/appointments/${appointmentId}/soap-draft`;
  const read = (token = tokens.doctor(), clinicId?: string) =>
    t.http().get(path(clinicId)).auth(token, { type: 'bearer' });
  const draft = (token = tokens.doctor()) =>
    t.http().post(path()).auth(token, { type: 'bearer' });
  const accept = (body: object, token = tokens.doctor()) =>
    t
      .http()
      .post(`${path()}/accept`)
      .auth(token, { type: 'bearer' })
      .send(body);

  /** A finished transcript of the visit: who said what, sealed as the API keeps it. */
  const transcribe = async (
    lines: { role: 'doctor' | 'patient' | 'caregiver'; text: string }[],
  ) => {
    const crypto = t.get<ChatCrypto>(CHAT_CRYPTO);
    const [tx] = await t.db
      .insert(callTranscripts)
      .values({
        appointmentId,
        clinicId: SEED.clinicId,
        status: 'ended',
        startedAt: new Date(Date.now() - 600_000),
        stoppedAt: new Date(),
      })
      .returning();
    await t.db.insert(callTranscriptLines).values(
      lines.map((l, i) => ({
        transcriptId: tx!.id,
        clientId: randomUUID(),
        speakerIdentity: l.role === 'doctor' ? SEED.doctorId : patient.id,
        speakerName: l.role === 'doctor' ? 'Dr Seed' : 'Soap Draft Patient',
        speakerRole: l.role,
        lang: 'en' as const,
        textSealed: crypto.seal(l.text, tx!.id),
        spokenAt: new Date(Date.now() - 500_000 + i * 1000),
      })),
    );
  };

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Soap Draft Patient');
    otherClinic = await createClinicWithOwner(t);
  });
  beforeEach(async () => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, new Date(Date.now() - 6 * 86_400_000))),
        status: 'completed',
      })
      .returning();
    appointmentId = row!.id;
  });
  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.close();
  });

  it('drafts from the transcript and pre-visit answers, and accepts the doctor’s version once', async () => {
    // Nothing said yet: nothing to draft from.
    expect((await read().expect(200)).body).toEqual({
      available: true,
      lineCount: 0,
      draft: null,
    });
    expect((await draft().expect(409)).body).toMatchObject({
      code: 'no_transcript',
    });

    await t.db.insert(preVisitForms).values({
      appointmentId,
      symptoms: ['fever', 'cough'],
      seenBefore: true,
      allergies: 'Penicillin',
    });
    await t.db.insert(vitals).values({
      appointmentId,
      systolicMmhg: 128,
      diastolicMmhg: 82,
      pulseBpm: 88,
    });
    await transcribe([
      { role: 'doctor', text: 'What brings you in today?' },
      { role: 'patient', text: 'A dry cough for a week.' },
      { role: 'doctor', text: 'Your chest is clear on listening.' },
      { role: 'doctor', text: 'This is likely a viral cough.' },
      { role: 'doctor', text: 'Take honey and warm water, review in a week.' },
    ]);
    expect((await read().expect(200)).body).toMatchObject({ lineCount: 5 });

    const first = (await draft().expect(201)).body as Draft;
    expect(first).toMatchObject({
      drafter: 'local',
      lineCount: 5,
      acceptedAt: null,
    });
    expect(first.sections).toEqual({
      subjective: [
        'Pre-visit form: fever, cough.',
        'Seen before for this.',
        'Allergies: Penicillin',
        'Patient: A dry cough for a week.',
      ].join('\n'),
      // Vitals come from the visit, never from the drafter.
      objective:
        'Vitals: BP 128/82 mmHg, pulse 88 bpm.\nYour chest is clear on listening.',
      assessment: 'This is likely a viral cough.',
      plan: 'Take honey and warm water, review in a week.',
    });
    // Kept sealed, never as text.
    const [stored] = await t.db
      .select({ sealed: soapDrafts.sectionsSealed })
      .from(soapDrafts)
      .where(eq(soapDrafts.appointmentId, appointmentId));
    expect(stored!.sealed).not.toContain('cough');

    // Drafted again: a new draft, and the old one can't be accepted.
    const second = (await draft().expect(201)).body as Draft;
    expect(second.id).not.toBe(first.id);
    const edited: Sections = {
      ...second.sections!,
      assessment: 'Viral upper respiratory tract infection.',
    };
    expect(
      (await accept({ draftId: first.id, sections: edited }).expect(409)).body,
    ).toMatchObject({ code: 'draft_replaced' });
    await accept({
      draftId: second.id,
      sections: { subjective: '', objective: '', assessment: '', plan: '' },
    }).expect(400);

    const accepted = (
      await accept({ draftId: second.id, sections: edited }).expect(200)
    ).body as Draft;
    expect(accepted.acceptedAt).not.toBeNull();
    expect(accepted.sections).toEqual(edited);
    expect(((await read().expect(200)).body as { draft: Draft }).draft).toEqual(
      accepted,
    );
    expect(
      (await accept({ draftId: second.id, sections: edited }).expect(409)).body,
    ).toMatchObject({ code: 'already_accepted' });

    // Each step is on the audit trail.
    const audited = await t.db
      .select({ action: auditLog.action, type: auditLog.resourceType })
      .from(auditLog)
      .where(eq(auditLog.resourceId, appointmentId));
    expect(audited).toEqual(
      expect.arrayContaining([
        { action: 'view', type: 'soap_draft' },
        { action: 'create', type: 'soap_draft' },
        { action: 'update', type: 'soap_draft_acceptance' },
      ]),
    );
  });

  it('is for clinical staff at the visit’s own clinic, and stops once the note is signed', async () => {
    await transcribe([{ role: 'patient', text: 'My knee hurts.' }]);
    // The receptionist can't see records; another clinic can't see the visit.
    await read(tokens.receptionist()).expect(403);
    await draft(tokens.receptionist()).expect(403);
    await read(otherClinic.owner.token, otherClinic.clinicId).expect(404);
    await read(patient.token).expect(403);

    const drafted = (await draft().expect(201)).body as Draft;
    await t.db.insert(clinicalNotes).values({
      appointmentId,
      patientId: patient.id,
      practitionerId: SEED.doctorId,
      notes: 'Knee pain.',
      signedAt: new Date(),
      signedBy: SEED.doctorId,
    });
    expect((await draft().expect(409)).body).toMatchObject({
      code: 'note_signed',
    });
    expect(
      (
        await accept({
          draftId: drafted.id,
          sections: { ...drafted.sections!, plan: 'Rest.' },
        }).expect(409)
      ).body,
    ).toMatchObject({ code: 'note_signed' });
    const [row] = await t.db
      .select({ acceptedAt: soapDrafts.acceptedAt })
      .from(soapDrafts)
      .where(and(eq(soapDrafts.id, drafted.id)));
    expect(row!.acceptedAt).toBeNull();
  });
});
