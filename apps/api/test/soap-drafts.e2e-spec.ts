import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  callTranscriptLines,
  callTranscripts,
  clinicalNotes,
  clinics,
  preVisitForms,
  soapDrafts,
  soapDraftUsage,
  vitals,
} from '../src/common/database/schema';
import { CHAT_CRYPTO, type ChatCrypto } from '../src/modules/chat/chat-crypto';
import {
  SOAP_DRAFTER,
  type SoapDrafter,
} from '../src/modules/soap-drafts/soap-drafter';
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
 * the built-in outline (SOAP_DRAFTER unset outside production), at a
 * branch whose owner turned AI notes on (0083).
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
  const draft = (token = tokens.doctor(), body: object = {}) =>
    t.http().post(path()).auth(token, { type: 'bearer' }).send(body);
  const settings = (method: 'get' | 'put', token = tokens.doctor()) =>
    t
      .http()
      [method](`/clinics/${SEED.clinicId}/ai-notes`)
      .auth(token, { type: 'bearer' });
  const usage = () =>
    t.db
      .select({
        drafter: soapDraftUsage.drafter,
        outcome: soapDraftUsage.outcome,
      })
      .from(soapDraftUsage)
      .where(eq(soapDraftUsage.appointmentId, appointmentId));
  const switchTo = (enabled: boolean) =>
    t.db
      .update(clinics)
      .set({ aiNotesEnabled: enabled })
      .where(eq(clinics.id, SEED.clinicId));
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

  const timeoutWas = process.env.SOAP_DRAFTER_TIMEOUT_MS;
  beforeAll(async () => {
    // A drafter has a second here, so running out of time is quick to see.
    process.env.SOAP_DRAFTER_TIMEOUT_MS = '1000';
    t = await createTestApp();
    patient = await createPatient(t, 'Soap Draft Patient');
    otherClinic = await createClinicWithOwner(t);
    await switchTo(true);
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
    // Usage outlives its visit (as null): these test visits' counts go first.
    await t.db
      .delete(soapDraftUsage)
      .where(
        inArray(
          soapDraftUsage.appointmentId,
          t.db
            .select({ id: appointments.id })
            .from(appointments)
            .where(eq(appointments.patientId, patient.id)),
        ),
      );
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await switchTo(false);
    await t.close();
    if (timeoutWas === undefined) delete process.env.SOAP_DRAFTER_TIMEOUT_MS;
    else process.env.SOAP_DRAFTER_TIMEOUT_MS = timeoutWas;
  });

  it('drafts from the transcript and pre-visit answers, and accepts the doctor’s version once', async () => {
    // Nothing said yet: nothing to draft from.
    expect((await read().expect(200)).body).toEqual({
      enabled: true,
      drafter: 'local',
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

  it('is off until the branch owner turns it on, and the owner sees how much it is used', async () => {
    await switchTo(false);
    await transcribe([{ role: 'patient', text: 'My ankle is swollen.' }]);
    expect((await read().expect(200)).body).toEqual({
      enabled: false,
      drafter: null,
      lineCount: 0,
      draft: null,
    });
    expect((await draft().expect(403)).body).toMatchObject({
      code: 'ai_notes_off',
    });
    await draft(undefined, { mode: 'manual' }).expect(403);

    // Only the owner switches it, and it's on the audit trail.
    await settings('put', tokens.receptionist())
      .send({ enabled: true })
      .expect(403);
    await settings('get', tokens.receptionist()).expect(403);
    const on = (await settings('put').send({ enabled: true }).expect(200))
      .body as { enabled: boolean; drafter: string | null; timeoutMs: number };
    expect(on).toMatchObject({
      enabled: true,
      drafter: 'local',
      timeoutMs: 1000,
    });
    const [setting] = await t.db
      .select({ actor: auditLog.actorUserId })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'ai_notes_setting'),
          eq(auditLog.clinicId, SEED.clinicId),
        ),
      );
    expect(setting).toBeDefined();

    type Month = {
      attempts: number;
      drafted: number;
      manual: number;
      inputChars: number;
    };
    const before = (
      (await settings('get').expect(200)).body as {
        usage: { thisMonth: Month };
      }
    ).usage.thisMonth;
    await draft().expect(201);
    const after = (
      (await settings('get').expect(200)).body as {
        usage: { thisMonth: Month; lastMonth: Month };
      }
    ).usage;
    expect(after.thisMonth.attempts).toBe(before.attempts + 1);
    expect(after.thisMonth.drafted).toBe(before.drafted + 1);
    expect(after.thisMonth.inputChars).toBeGreaterThan(before.inputChars);
    expect(after.lastMonth).toMatchObject({
      attempts: expect.any(Number) as number,
    });
    expect(await usage()).toEqual([{ drafter: 'local', outcome: 'drafted' }]);
  });

  it('falls back to writing it by hand when drafting fails or runs out of time, and logs no patient data', async () => {
    const drafter = t.get<SoapDrafter>(SOAP_DRAFTER);
    const logged: string[] = [];
    const keep = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    const spies = [
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(keep),
      jest.spyOn(Logger.prototype, 'error').mockImplementation(keep),
    ];
    try {
      await t.db.insert(vitals).values({ appointmentId, pulseBpm: 72 });
      await transcribe([
        { role: 'patient', text: 'Sharp chest pain when I climb stairs.' },
      ]);

      // The provider refuses, quoting what it was sent.
      jest
        .spyOn(drafter, 'draft')
        .mockRejectedValueOnce(
          new Error('Could not parse: Sharp chest pain when I climb stairs.'),
        );
      expect((await draft().expect(502)).body).toMatchObject({
        code: 'draft_failed',
      });

      // The provider never answers: given up on after the time limit.
      jest
        .spyOn(drafter, 'draft')
        .mockImplementationOnce(() => new Promise(() => undefined));
      const started = Date.now();
      expect((await draft().expect(504)).body).toMatchObject({
        code: 'draft_timed_out',
      });
      expect(Date.now() - started).toBeLessThan(5000);

      // The fallback: empty sections, the visit's vitals in Objective.
      const manual = (await draft(undefined, { mode: 'manual' }).expect(201))
        .body as Draft;
      expect(manual).toMatchObject({ drafter: 'manual', lineCount: 0 });
      expect(manual.sections).toEqual({
        subjective: '',
        objective: 'Vitals: pulse 72 bpm.',
        assessment: '',
        plan: '',
      });
      const accepted = (
        await accept({
          draftId: manual.id,
          sections: { ...manual.sections!, plan: 'ECG today.' },
        }).expect(200)
      ).body as Draft;
      expect(accepted.acceptedAt).not.toBeNull();

      expect(await usage()).toEqual(
        expect.arrayContaining([
          { drafter: 'local', outcome: 'failed' },
          { drafter: 'local', outcome: 'timed_out' },
          { drafter: 'manual', outcome: 'manual' },
        ]),
      );
      // Counted, and logged how it went, but never what was said.
      expect(logged.some((l) => l.includes('local failed'))).toBe(true);
      expect(logged.some((l) => l.includes('local timed_out'))).toBe(true);
      expect(logged.join('\n')).not.toMatch(/chest|stairs/i);
    } finally {
      spies.forEach((s) => s.mockRestore());
      jest.restoreAllMocks();
    }
  });
});
