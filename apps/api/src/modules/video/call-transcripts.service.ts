import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  AskTranscriptInput,
  TranscriptConsentInput,
  TranscriptLinesInput,
} from '@careconnect/validation';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  callGuests,
  callTranscriptConsents,
  callTranscriptLines,
  callTranscripts,
} from '../../common/database/schema';
import { CHAT_CRYPTO, type ChatCrypto } from '../chat/chat-crypto';
import { ClinicalService } from '../clinical/clinical.service';
import {
  otherLanguage,
  TRANSCRIPT_TRANSLATOR,
  type TranscriptTranslator,
} from './transcript-translation';
import { callRoom, guestIdentity, VideoService } from './video.service';

const NOT_FOUND = 'Transcript not found';

/**
 * A call's live transcript (captions in Urdu or English), kept with the
 * visit, only with everyone's agreement — the same way as recording.
 *
 * The doctor asks; the patient and every caregiver in the call answer from
 * their own browser with their own call token. Once all have said yes the
 * doctor's browser starts it, and each person's browser then turns their
 * own speech into text and sends the finished lines here. Anyone can stop
 * it, and ending the call ends it. Lines are stored encrypted, with the
 * transcript as associated data. Staff who may see the patient's records
 * can read it; each read is on the audit trail (the controller).
 */
@Injectable()
export class CallTranscriptsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CHAT_CRYPTO) private readonly crypto: ChatCrypto | null,
    @Inject(TRANSCRIPT_TRANSLATOR)
    private readonly translator: TranscriptTranslator,
    private readonly video: VideoService,
    private readonly clinical: ClinicalService,
  ) {}

  private sealer(): ChatCrypto {
    if (!this.crypto) {
      throw new ServiceUnavailableException({
        code: 'transcript_off',
        message: 'Transcripts are not set up yet',
      });
    }
    return this.crypto;
  }

  /** The doctor asks; `participants` are the others in the call, to be asked. */
  async ask(userId: string, appointmentId: string, input: AskTranscriptInput) {
    this.sealer();
    const { visit, role } = await this.video.visitFor(userId, appointmentId);
    if (role !== 'doctor') throw new NotFoundException('Appointment not found');
    this.video.assertOpen(visit, role);
    const wanted = [...new Set(input.participants)];
    if (!wanted.includes(visit.patientId)) {
      throw new ConflictException({
        code: 'patient_not_here',
        message: 'The patient has to be in the call to be asked',
      });
    }
    const guestIds = wanted
      .filter((id) => id.startsWith('guest:'))
      .map((id) => id.slice('guest:'.length));
    const guests = guestIds.length
      ? await this.db
          .select({ id: callGuests.id, fullName: callGuests.fullName })
          .from(callGuests)
          .where(
            and(
              inArray(callGuests.id, guestIds),
              eq(callGuests.appointmentId, visit.id),
              isNull(callGuests.removedAt),
            ),
          )
      : [];
    if (
      guests.length !== guestIds.length ||
      wanted.length !== guests.length + 1
    ) {
      throw new BadRequestException('Someone asked is not in this call');
    }

    return this.db.transaction(async (tx) => {
      const [live] = await tx
        .select({ id: callTranscripts.id })
        .from(callTranscripts)
        .where(
          and(
            eq(callTranscripts.appointmentId, visit.id),
            eq(callTranscripts.status, 'live'),
          ),
        )
        .limit(1);
      if (live) {
        throw new ConflictException({
          code: 'already_live',
          message: 'This call is already being transcribed',
        });
      }
      // A new question replaces one still waiting for answers.
      await tx
        .update(callTranscripts)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(callTranscripts.appointmentId, visit.id),
            eq(callTranscripts.status, 'asking'),
          ),
        );
      const [transcript] = await tx
        .insert(callTranscripts)
        .values({
          appointmentId: visit.id,
          clinicId: visit.clinicId,
          askedBy: userId,
        })
        .returning({ id: callTranscripts.id });
      const asked = [
        {
          identity: visit.patientId,
          personName: visit.accountHolderName,
          role: 'patient' as const,
        },
        ...guests.map((g) => ({
          identity: guestIdentity(g.id),
          personName: g.fullName,
          role: 'caregiver' as const,
        })),
      ];
      await tx
        .insert(callTranscriptConsents)
        .values(asked.map((a) => ({ transcriptId: transcript!.id, ...a })));
      return {
        id: transcript!.id,
        asked: asked.map((a) => ({ identity: a.identity, name: a.personName })),
      };
    });
  }

  /** A transcript, if it's in this call's room. */
  private async inRoom(transcriptId: string, room: string) {
    const [transcript] = await this.db
      .select()
      .from(callTranscripts)
      .where(eq(callTranscripts.id, transcriptId))
      .limit(1);
    if (!transcript || callRoom(transcript.appointmentId) !== room) {
      throw new NotFoundException(NOT_FOUND);
    }
    return transcript;
  }

  /** The patient's or a caregiver's answer, with their call token. */
  async consent(
    authorization: string | undefined,
    transcriptId: string,
    input: TranscriptConsentInput,
  ) {
    const claims = await this.video.claims(authorization);
    const transcript = await this.inRoom(transcriptId, claims.room);
    if (transcript.status !== 'asking') {
      throw new ConflictException({
        code: 'not_asking',
        message: 'This transcript is no longer waiting for an answer',
      });
    }
    const [answer] = await this.db
      .update(callTranscriptConsents)
      .set({ allowed: input.allow, answeredAt: new Date() })
      .where(
        and(
          eq(callTranscriptConsents.transcriptId, transcriptId),
          eq(callTranscriptConsents.identity, claims.sub),
        ),
      )
      .returning({ identity: callTranscriptConsents.identity });
    if (!answer) throw new NotFoundException(NOT_FOUND);
    if (!input.allow) {
      await this.db
        .update(callTranscripts)
        .set({ status: 'declined' })
        .where(
          and(
            eq(callTranscripts.id, transcriptId),
            eq(callTranscripts.status, 'asking'),
          ),
        );
    }
    return { allowed: input.allow };
  }

  /** The transcript, for its visit's doctor. */
  private async doctorsTranscript(userId: string, transcriptId: string) {
    const [row] = await this.db
      .select({ transcript: callTranscripts })
      .from(callTranscripts)
      .innerJoin(
        appointments,
        eq(appointments.id, callTranscripts.appointmentId),
      )
      .where(
        and(
          eq(callTranscripts.id, transcriptId),
          eq(appointments.practitionerId, userId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(NOT_FOUND);
    return row.transcript;
  }

  /** The doctor starts it: only once everyone asked has said yes. */
  async start(userId: string, transcriptId: string) {
    const transcript = await this.doctorsTranscript(userId, transcriptId);
    const answers = await this.db
      .select({ allowed: callTranscriptConsents.allowed })
      .from(callTranscriptConsents)
      .where(eq(callTranscriptConsents.transcriptId, transcriptId));
    const noConsent = new ConflictException({
      code: 'no_consent',
      message: 'Everyone in the call has to agree first',
    });
    if (
      transcript.status !== 'asking' ||
      answers.length === 0 ||
      answers.some((a) => a.allowed !== true)
    ) {
      throw noConsent;
    }
    const [started] = await this.db
      .update(callTranscripts)
      .set({ status: 'live', startedAt: new Date() })
      .where(
        and(
          eq(callTranscripts.id, transcriptId),
          eq(callTranscripts.status, 'asking'),
        ),
      )
      .returning({ id: callTranscripts.id });
    if (!started) throw noConsent;
    return { status: 'live' as const };
  }

  /** The doctor gives up asking (someone joined, or they changed their mind). */
  async cancel(userId: string, transcriptId: string) {
    await this.doctorsTranscript(userId, transcriptId);
    await this.db
      .update(callTranscripts)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(callTranscripts.id, transcriptId),
          eq(callTranscripts.status, 'asking'),
        ),
      );
    return { ok: true };
  }

  /** Anyone in the call stops it, for everyone. */
  async stop(authorization: string | undefined, transcriptId: string) {
    const claims = await this.video.claims(authorization);
    await this.inRoom(transcriptId, claims.room);
    await this.db
      .update(callTranscripts)
      .set({ status: 'ended', stoppedAt: new Date(), stoppedBy: claims.sub })
      .where(
        and(
          eq(callTranscripts.id, transcriptId),
          eq(callTranscripts.status, 'live'),
        ),
      );
    return { ok: true };
  }

  /**
   * What someone's browser heard them say, kept as theirs (from their call
   * token, never from the body). A line sent twice is kept once. Returns any
   * translation, for the captions.
   */
  async addLines(
    authorization: string | undefined,
    transcriptId: string,
    input: TranscriptLinesInput,
  ) {
    const crypto = this.sealer();
    const claims = await this.video.claims(authorization);
    const transcript = await this.inRoom(transcriptId, claims.room);
    if (transcript.status !== 'live') {
      throw new ConflictException({
        code: 'not_live',
        message: 'This call is not being transcribed',
      });
    }
    const translated = new Map<string, string | null>();
    for (const lang of ['ur', 'en'] as const) {
      const lines = input.lines.filter((l) => l.lang === lang);
      if (!lines.length) continue;
      const results = await this.translator
        .translate(
          lines.map((l) => l.text),
          lang,
          otherLanguage(lang),
        )
        .catch(() => lines.map(() => null));
      lines.forEach((l, i) => translated.set(l.id, results[i] ?? null));
    }
    await this.db
      .insert(callTranscriptLines)
      .values(
        input.lines.map((l) => {
          const translation = translated.get(l.id) ?? null;
          return {
            transcriptId,
            clientId: l.id,
            speakerIdentity: claims.sub,
            speakerName: claims.name,
            speakerRole: claims.role,
            lang: l.lang,
            textSealed: crypto.seal(l.text, transcriptId),
            translationSealed: translation
              ? crypto.seal(translation, transcriptId)
              : null,
            translationLang: translation ? otherLanguage(l.lang) : null,
            spokenAt: new Date(l.spokenAt),
          };
        }),
      )
      .onConflictDoNothing();
    return {
      lines: input.lines.map((l) => ({
        id: l.id,
        translation: translated.get(l.id) ?? null,
        translationLang: translated.get(l.id) ? otherLanguage(l.lang) : null,
      })),
    };
  }

  // ---- the clinic's side ----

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

  /** A visit's transcripts: who agreed, and every line in order. */
  async list(callerId: string, clinicId: string, appointmentId: string) {
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    const transcripts = await this.db
      .select({
        id: callTranscripts.id,
        status: callTranscripts.status,
        startedAt: callTranscripts.startedAt,
        stoppedAt: callTranscripts.stoppedAt,
      })
      .from(callTranscripts)
      .where(
        and(
          eq(callTranscripts.appointmentId, visit.id),
          inArray(callTranscripts.status, ['live', 'ended']),
        ),
      )
      .orderBy(asc(callTranscripts.startedAt));
    if (!transcripts.length) return { transcripts: [] };
    const ids = transcripts.map((t) => t.id);
    const [consents, lines] = await Promise.all([
      this.db
        .select({
          transcriptId: callTranscriptConsents.transcriptId,
          personName: callTranscriptConsents.personName,
          role: callTranscriptConsents.role,
          answeredAt: callTranscriptConsents.answeredAt,
        })
        .from(callTranscriptConsents)
        .where(inArray(callTranscriptConsents.transcriptId, ids)),
      this.db
        .select()
        .from(callTranscriptLines)
        .where(inArray(callTranscriptLines.transcriptId, ids))
        .orderBy(
          asc(callTranscriptLines.spokenAt),
          asc(callTranscriptLines.createdAt),
        ),
    ]);
    const crypto = this.sealer();
    const open = (sealed: string, transcriptId: string) => {
      try {
        return crypto.open(sealed, transcriptId);
      } catch {
        return null;
      }
    };
    return {
      transcripts: transcripts.map((t) => ({
        ...t,
        consents: consents
          .filter((c) => c.transcriptId === t.id)
          .map(({ transcriptId: _, ...c }) => c),
        lines: lines
          .filter((l) => l.transcriptId === t.id)
          .map((l) => ({
            id: l.id,
            speakerName: l.speakerName,
            speakerRole: l.speakerRole,
            lang: l.lang,
            text: open(l.textSealed, t.id),
            translation: l.translationSealed
              ? open(l.translationSealed, t.id)
              : null,
            translationLang: l.translationLang,
            spokenAt: l.spokenAt,
          })),
      })),
    };
  }
}
