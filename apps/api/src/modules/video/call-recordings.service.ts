import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type {
  AskRecordingInput,
  FinishRecordingInput,
  RecordingConsentInput,
  RecordingUploadInput,
} from '@careconnect/validation';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  callGuests,
  callRecordingConsents,
  callRecordings,
} from '../../common/database/schema';
import { SUPABASE_STORAGE } from '../../common/storage/storage.module';
import { ClinicalService } from '../clinical/clinical.service';
import { SecuritySettingsService } from '../clinic/security-settings.service';
import { callRoom, guestIdentity, VideoService } from './video.service';

const BUCKET = 'call-recordings';
/** A link to play a recording lasts this long. */
const PLAY_URL_TTL_SECONDS = 300;
const EXTENSION = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
} as const;

/**
 * Recording a call's sound, only with everyone's agreement.
 *
 * The doctor asks; the patient and every caregiver in the call each answer
 * from their own browser, with their own call token, and the answers are
 * kept here. Only when all of them have said yes does this let the
 * recording start, and only a started recording can be uploaded. Anyone who
 * agreed can stop it again. The doctor's browser records and uploads the
 * file straight to storage (a signed link), so it never passes through the
 * API. Staff who may see the patient's records can play it; each play is
 * on the audit trail (the controller).
 */
@Injectable()
export class CallRecordingsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SUPABASE_STORAGE) private readonly storage: SupabaseClient,
    private readonly video: VideoService,
    private readonly security: SecuritySettingsService,
    private readonly clinical: ClinicalService,
  ) {}

  /** The doctor asks to record; `participants` are the others in the call, to be asked. */
  async ask(userId: string, appointmentId: string, input: AskRecordingInput) {
    const { visit, role } = await this.video.visitFor(userId, appointmentId);
    if (role !== 'doctor') {
      throw new NotFoundException('Appointment not found');
    }
    this.video.assertOpen(visit, role);
    if (!(await this.security.get(visit.clinicId)).recordingConsentPrompt) {
      throw new ConflictException({
        code: 'recording_off',
        message: 'This practice does not record calls',
      });
    }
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
      // A new question replaces one still waiting for answers.
      await tx
        .update(callRecordings)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(callRecordings.appointmentId, visit.id),
            eq(callRecordings.status, 'asking'),
          ),
        );
      const [recording] = await tx
        .insert(callRecordings)
        .values({
          appointmentId: visit.id,
          clinicId: visit.clinicId,
          askedBy: userId,
        })
        .returning({ id: callRecordings.id });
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
        .insert(callRecordingConsents)
        .values(asked.map((a) => ({ recordingId: recording!.id, ...a })));
      return {
        id: recording!.id,
        asked: asked.map((a) => ({ identity: a.identity, name: a.personName })),
      };
    });
  }

  /** A recording and its answers, if it's in this call's room. */
  private async inRoom(recordingId: string, room: string) {
    const [recording] = await this.db
      .select()
      .from(callRecordings)
      .where(eq(callRecordings.id, recordingId))
      .limit(1);
    if (!recording || callRoom(recording.appointmentId) !== room) {
      throw new NotFoundException('Recording not found');
    }
    return recording;
  }

  /** The patient's or a caregiver's answer, with their call token. */
  async consent(
    authorization: string | undefined,
    recordingId: string,
    input: RecordingConsentInput,
  ) {
    const claims = await this.video.claims(authorization);
    const recording = await this.inRoom(recordingId, claims.room);
    if (recording.status !== 'asking') {
      throw new ConflictException({
        code: 'not_asking',
        message: 'This recording is no longer waiting for an answer',
      });
    }
    const [answer] = await this.db
      .update(callRecordingConsents)
      .set({ allowed: input.allow, answeredAt: new Date() })
      .where(
        and(
          eq(callRecordingConsents.recordingId, recordingId),
          eq(callRecordingConsents.identity, claims.sub),
        ),
      )
      .returning({ identity: callRecordingConsents.identity });
    if (!answer) throw new NotFoundException('Recording not found');
    if (!input.allow) {
      await this.db
        .update(callRecordings)
        .set({ status: 'declined' })
        .where(
          and(
            eq(callRecordings.id, recordingId),
            eq(callRecordings.status, 'asking'),
          ),
        );
    }
    return { allowed: input.allow };
  }

  /** Someone who agreed stops it. The doctor's browser stops recording when told. */
  async withdraw(authorization: string | undefined, recordingId: string) {
    const claims = await this.video.claims(authorization);
    await this.inRoom(recordingId, claims.room);
    await this.db
      .update(callRecordingConsents)
      .set({ withdrawnAt: new Date() })
      .where(
        and(
          eq(callRecordingConsents.recordingId, recordingId),
          eq(callRecordingConsents.identity, claims.sub),
          isNull(callRecordingConsents.withdrawnAt),
        ),
      );
    await this.db
      .update(callRecordings)
      .set({ stoppedAt: new Date() })
      .where(
        and(
          eq(callRecordings.id, recordingId),
          isNull(callRecordings.stoppedAt),
        ),
      );
    return { ok: true };
  }

  /** The recording, for its visit's doctor. */
  private async doctorsRecording(userId: string, recordingId: string) {
    const [row] = await this.db
      .select({ recording: callRecordings })
      .from(callRecordings)
      .innerJoin(
        appointments,
        eq(appointments.id, callRecordings.appointmentId),
      )
      .where(
        and(
          eq(callRecordings.id, recordingId),
          eq(appointments.practitionerId, userId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Recording not found');
    return row.recording;
  }

  /** The doctor starts recording: only once everyone asked has said yes. */
  async start(userId: string, recordingId: string) {
    const recording = await this.doctorsRecording(userId, recordingId);
    const answers = await this.db
      .select({ allowed: callRecordingConsents.allowed })
      .from(callRecordingConsents)
      .where(eq(callRecordingConsents.recordingId, recordingId));
    if (
      recording.status !== 'asking' ||
      answers.length === 0 ||
      answers.some((a) => a.allowed !== true)
    ) {
      throw new ConflictException({
        code: 'no_consent',
        message: 'Everyone in the call has to agree first',
      });
    }
    const [started] = await this.db
      .update(callRecordings)
      .set({ status: 'recording', startedAt: new Date() })
      .where(
        and(
          eq(callRecordings.id, recordingId),
          eq(callRecordings.status, 'asking'),
        ),
      )
      .returning({ startedAt: callRecordings.startedAt });
    if (!started) {
      throw new ConflictException({
        code: 'no_consent',
        message: 'Everyone in the call has to agree first',
      });
    }
    return { status: 'recording' as const };
  }

  /** The doctor gives up asking (someone joined, or they changed their mind). */
  async cancel(userId: string, recordingId: string) {
    await this.doctorsRecording(userId, recordingId);
    await this.db
      .update(callRecordings)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(callRecordings.id, recordingId),
          eq(callRecordings.status, 'asking'),
        ),
      );
    return { ok: true };
  }

  /** Where the doctor's browser uploads a started recording, once it stops. */
  async uploadUrl(
    userId: string,
    recordingId: string,
    input: RecordingUploadInput,
  ) {
    const recording = await this.doctorsRecording(userId, recordingId);
    if (recording.status !== 'recording') {
      throw new ConflictException({
        code: 'not_recording',
        message: 'Only a started recording can be saved',
      });
    }
    const path = `${recording.appointmentId}/${recording.id}.${EXTENSION[input.mimeType]}`;
    const { data, error } = await this.storage.storage
      .from(BUCKET)
      .createSignedUploadUrl(path, { upsert: true });
    if (error || !data) {
      throw new BadRequestException(
        `Upload link failed: ${error?.message ?? 'unknown'}`,
      );
    }
    await this.db
      .update(callRecordings)
      .set({
        filePath: path,
        mimeType: input.mimeType,
        stoppedAt: recording.stoppedAt ?? new Date(),
      })
      .where(eq(callRecordings.id, recordingId));
    return { url: data.signedUrl };
  }

  /** The upload is done: checked against storage, then saved. */
  async finish(
    userId: string,
    recordingId: string,
    input: FinishRecordingInput,
  ) {
    const recording = await this.doctorsRecording(userId, recordingId);
    if (recording.status !== 'recording' || !recording.filePath) {
      throw new ConflictException({
        code: 'not_recording',
        message: 'Only a started recording can be saved',
      });
    }
    const [folder, file] = recording.filePath.split('/');
    const { data } = await this.storage.storage
      .from(BUCKET)
      .list(folder, { search: file });
    const stored = data?.find((o) => o.name === file);
    if (!stored) {
      throw new ConflictException({
        code: 'not_uploaded',
        message: 'The recording has not arrived',
      });
    }
    const size = (stored.metadata as { size?: number } | null)?.size ?? null;
    await this.db
      .update(callRecordings)
      .set({
        status: 'saved',
        sizeBytes: size,
        durationSeconds: input.durationSeconds,
      })
      .where(eq(callRecordings.id, recordingId));
    return { status: 'saved' as const };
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

  /** A visit's recordings, and who agreed to each. */
  async list(callerId: string, clinicId: string, appointmentId: string) {
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    const recordings = await this.db
      .select({
        id: callRecordings.id,
        status: callRecordings.status,
        askedAt: callRecordings.askedAt,
        startedAt: callRecordings.startedAt,
        stoppedAt: callRecordings.stoppedAt,
        durationSeconds: callRecordings.durationSeconds,
        sizeBytes: callRecordings.sizeBytes,
      })
      .from(callRecordings)
      .where(
        and(
          eq(callRecordings.appointmentId, visit.id),
          inArray(callRecordings.status, ['recording', 'saved']),
        ),
      )
      .orderBy(callRecordings.askedAt);
    const consents = recordings.length
      ? await this.db
          .select({
            recordingId: callRecordingConsents.recordingId,
            personName: callRecordingConsents.personName,
            role: callRecordingConsents.role,
            answeredAt: callRecordingConsents.answeredAt,
            withdrawnAt: callRecordingConsents.withdrawnAt,
          })
          .from(callRecordingConsents)
          .where(
            inArray(
              callRecordingConsents.recordingId,
              recordings.map((r) => r.id),
            ),
          )
      : [];
    return {
      recordings: recordings.map((r) => ({
        ...r,
        consents: consents
          .filter((c) => c.recordingId === r.id)
          .map(({ recordingId: _, ...c }) => c),
      })),
    };
  }

  /** A short-lived link to play a saved recording. */
  async playUrl(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    recordingId: string,
  ) {
    const visit = await this.clinicVisit(callerId, clinicId, appointmentId);
    const [recording] = await this.db
      .select({
        filePath: callRecordings.filePath,
        status: callRecordings.status,
      })
      .from(callRecordings)
      .where(
        and(
          eq(callRecordings.id, recordingId),
          eq(callRecordings.appointmentId, visit.id),
        ),
      )
      .limit(1);
    if (!recording || recording.status !== 'saved' || !recording.filePath) {
      throw new NotFoundException('Recording not found');
    }
    const { data, error } = await this.storage.storage
      .from(BUCKET)
      .createSignedUrl(recording.filePath, PLAY_URL_TTL_SECONDS);
    if (error || !data) throw new NotFoundException('Recording not found');
    return { url: data.signedUrl };
  }
}
