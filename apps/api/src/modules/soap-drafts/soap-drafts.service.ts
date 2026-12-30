import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AcceptSoapDraftInput } from '@careconnect/validation';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  callTranscriptLines,
  callTranscripts,
  clinicalNotes,
  preVisitForms,
  soapDrafts,
  vitals,
} from '../../common/database/schema';
import { CHAT_CRYPTO, type ChatCrypto } from '../chat/chat-crypto';
import { ClinicalService } from '../clinical/clinical.service';
import {
  clip,
  SOAP_DRAFTER,
  type SoapDrafter,
  type SoapDraftInput,
  type SoapSections,
} from './soap-drafter';

const noteSigned = () =>
  new ConflictException({
    code: 'note_signed',
    message: 'The note is signed: it can’t change',
  });

/**
 * A visit's drafted note in SOAP form, from its saved call transcript and
 * the patient's pre-visit answers, for the doctor to change and accept.
 * Accepting records what they accepted; their note editor then adds it to
 * the note, which they still sign themselves. Only staff who may see the
 * patient's records, at the visit's own clinic.
 */
@Injectable()
export class SoapDraftsService {
  private readonly logger = new Logger(SoapDraftsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CHAT_CRYPTO) private readonly crypto: ChatCrypto | null,
    @Inject(SOAP_DRAFTER) private readonly drafter: SoapDrafter | null,
    private readonly clinical: ClinicalService,
  ) {}

  /** The visit at this clinic, if the caller may see its patient's records. */
  private async clinicVisit(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ) {
    const [visit] = await this.db
      .select({
        id: appointments.id,
        clinicId: appointments.clinicId,
        practitionerId: appointments.practitionerId,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (
      !visit ||
      visit.clinicId !== clinicId ||
      (visit.practitionerId !== callerId &&
        !(await this.clinical.isBranchClinicianFor(
          callerId,
          clinicId,
          visit.patientId,
          visit.familyMemberId,
        )))
    ) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    return visit;
  }

  private async note(appointmentId: string) {
    const [note] = await this.db
      .select({
        signedAt: clinicalNotes.signedAt,
        history: clinicalNotes.history,
      })
      .from(clinicalNotes)
      .where(eq(clinicalNotes.appointmentId, appointmentId))
      .limit(1);
    return note ?? null;
  }

  /** Every saved line of the visit's transcripts, in order, as text. */
  private async transcript(appointmentId: string, crypto: ChatCrypto) {
    const transcripts = await this.db
      .select({ id: callTranscripts.id })
      .from(callTranscripts)
      .where(
        and(
          eq(callTranscripts.appointmentId, appointmentId),
          inArray(callTranscripts.status, ['live', 'ended']),
        ),
      );
    if (!transcripts.length) return [];
    const lines = await this.db
      .select({
        transcriptId: callTranscriptLines.transcriptId,
        role: callTranscriptLines.speakerRole,
        lang: callTranscriptLines.lang,
        sealed: callTranscriptLines.textSealed,
      })
      .from(callTranscriptLines)
      .where(
        inArray(
          callTranscriptLines.transcriptId,
          transcripts.map((t) => t.id),
        ),
      )
      .orderBy(
        asc(callTranscriptLines.spokenAt),
        asc(callTranscriptLines.createdAt),
      );
    return lines.flatMap((l) => {
      try {
        return [
          {
            role: l.role,
            lang: l.lang,
            text: crypto.open(l.sealed, l.transcriptId),
          },
        ];
      } catch {
        return []; // A key that's gone: that line can't be read.
      }
    });
  }

  /** The visit's vitals as a line for Objective; they never go to a drafter. */
  private async vitalsLine(appointmentId: string): Promise<string | null> {
    const [v] = await this.db
      .select()
      .from(vitals)
      .where(eq(vitals.appointmentId, appointmentId))
      .limit(1);
    if (!v) return null;
    const parts = [
      (v.systolicMmhg !== null || v.diastolicMmhg !== null) &&
        `BP ${v.systolicMmhg ?? '—'}/${v.diastolicMmhg ?? '—'} mmHg`,
      v.pulseBpm !== null && `pulse ${v.pulseBpm} bpm`,
      v.temperatureF !== null && `temperature ${v.temperatureF} °F`,
      v.spo2Percent !== null && `SpO2 ${v.spo2Percent}%`,
      v.glucoseMgDl !== null && `glucose ${v.glucoseMgDl} mg/dL`,
      v.weightKg !== null && `weight ${v.weightKg} kg`,
    ].filter(Boolean);
    return parts.length ? `Vitals: ${parts.join(', ')}.` : null;
  }

  private open(row: typeof soapDrafts.$inferSelect, crypto: ChatCrypto) {
    let sections: SoapSections | null = null;
    try {
      sections = JSON.parse(
        crypto.open(row.sectionsSealed, row.id),
      ) as SoapSections;
    } catch {
      sections = null; // Sealed with a key that's gone.
    }
    return {
      id: row.id,
      drafter: row.drafter,
      lineCount: row.lineCount,
      generatedAt: row.generatedAt,
      acceptedAt: row.acceptedAt,
      sections,
    };
  }

  /** Whether drafting is on, how much transcript there is, and the draft if there is one. */
  async get(callerId: string, clinicId: string, appointmentId: string) {
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    const crypto = this.crypto;
    const available = !!this.drafter && !!crypto;
    if (!crypto) return { available, lineCount: 0, draft: null };
    const [lines, [row]] = await Promise.all([
      this.transcript(visit.id, crypto),
      this.db
        .select()
        .from(soapDrafts)
        .where(eq(soapDrafts.appointmentId, visit.id))
        .limit(1),
    ]);
    return {
      available,
      lineCount: lines.length,
      draft: row ? this.open(row, crypto) : null,
    };
  }

  /** Drafts it (again): replaces any earlier draft, accepted or not. */
  async generate(callerId: string, clinicId: string, appointmentId: string) {
    const { drafter, crypto } = this;
    if (!drafter || !crypto) {
      throw new ServiceUnavailableException({
        code: 'soap_off',
        message: 'Drafting notes is not set up yet',
      });
    }
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    const [note, transcript, [form], vitalsLine] = await Promise.all([
      this.note(visit.id),
      this.transcript(visit.id, crypto),
      this.db
        .select()
        .from(preVisitForms)
        .where(eq(preVisitForms.appointmentId, visit.id))
        .limit(1),
      this.vitalsLine(visit.id),
    ]);
    if (note?.signedAt) throw noteSigned();
    if (!transcript.length) {
      throw new ConflictException({
        code: 'no_transcript',
        message: 'There is no saved transcript of this visit to draft from',
      });
    }
    const input: SoapDraftInput = {
      transcript,
      preVisit: form
        ? {
            symptoms: form.symptoms,
            otherSymptoms: form.otherSymptoms,
            seenBefore: form.seenBefore,
            discuss: form.discuss,
            longTermConditions: form.longTermConditions,
            medicines: form.medicines,
            allergies: form.allergies,
          }
        : null,
      history: note?.history ?? null,
    };
    let drafted: SoapSections;
    try {
      drafted = await drafter.draft(input);
    } catch (err) {
      this.logger.error(`${drafter.name} could not draft: ${String(err)}`);
      throw new BadGatewayException({
        code: 'draft_failed',
        message: 'The note could not be drafted. Try again.',
      });
    }
    const sections: SoapSections = {
      subjective: clip(drafted.subjective.trim()),
      objective: clip(
        [vitalsLine, drafted.objective.trim()].filter(Boolean).join('\n'),
      ),
      assessment: clip(drafted.assessment.trim()),
      plan: clip(drafted.plan.trim()),
    };
    const id = randomUUID();
    const values = {
      id,
      drafter: drafter.name,
      sectionsSealed: crypto.seal(JSON.stringify(sections), id),
      lineCount: transcript.length,
      generatedBy: callerId,
      generatedAt: new Date(),
      acceptedBy: null,
      acceptedAt: null,
    };
    const [row] = await this.db
      .insert(soapDrafts)
      .values({ ...values, appointmentId: visit.id })
      .onConflictDoUpdate({ target: soapDrafts.appointmentId, set: values })
      .returning();
    return this.open(row!, crypto);
  }

  /**
   * Accepts the draft the doctor was looking at, as they changed it. Once:
   * drafting again gives a new draft to accept.
   */
  async accept(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    { draftId, sections }: AcceptSoapDraftInput,
  ) {
    const crypto = this.crypto;
    if (!crypto) {
      throw new ServiceUnavailableException({
        code: 'soap_off',
        message: 'Drafting notes is not set up yet',
      });
    }
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    if ((await this.note(visit.id))?.signedAt) throw noteSigned();
    const [row] = await this.db
      .update(soapDrafts)
      .set({
        sectionsSealed: crypto.seal(JSON.stringify(sections), draftId),
        acceptedBy: callerId,
        acceptedAt: new Date(),
      })
      .where(
        and(
          eq(soapDrafts.id, draftId),
          eq(soapDrafts.appointmentId, visit.id),
          isNull(soapDrafts.acceptedAt),
        ),
      )
      .returning();
    if (row) return this.open(row, crypto);
    const [current] = await this.db
      .select({ id: soapDrafts.id, acceptedAt: soapDrafts.acceptedAt })
      .from(soapDrafts)
      .where(eq(soapDrafts.appointmentId, visit.id))
      .limit(1);
    if (!current) throw new NotFoundException('Draft not found');
    if (current.id === draftId) {
      throw new ConflictException({
        code: 'already_accepted',
        message: 'This draft is already in the note',
      });
    }
    throw new ConflictException({
      code: 'draft_replaced',
      message: 'The draft was written again since you opened it',
    });
  }
}
