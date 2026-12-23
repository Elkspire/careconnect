import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, gt, lt, ne, sql } from 'drizzle-orm';
import {
  CALL_CLOSES_AFTER_MS,
  CALL_OPENS_BEFORE_MS,
  CALL_VISIT_TYPES,
  type VideoSignalKind,
} from '@careconnect/shared-types';
import type { VideoSignalInput } from '@careconnect/validation';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinics,
  familyMembers,
  patients,
  practitioners,
  videoSignals,
} from '../../common/database/schema';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuditLogService } from '../audit/audit.service';
import {
  type CallSession,
  SandboxVideoProvider,
  type SandboxCallClaims,
  VIDEO_PROVIDER,
  type VideoProvider,
  verifyCallToken,
} from './video-provider';

/** Visits whose call can be joined: still to happen, or going on. */
const CALL_STATUSES = ['booked', 'checked_in'] as const;
/** How long the sandbox keeps a room's setup messages. */
const SIGNAL_KEEP_MS = 2 * 60 * 60 * 1000;
/** At most this many messages per poll (a call needs a few dozen to set up). */
const SIGNAL_PAGE = 100;

/** The visit's room on the provider: one per appointment. */
export const callRoom = (appointmentId: string) => `visit-${appointmentId}`;

export interface CallDetails extends CallSession {
  room: string;
  role: 'patient' | 'doctor';
  audioOnly: boolean;
  /** When the call stops taking anyone new. */
  closesAt: string;
  visit: {
    id: string;
    visitType: string;
    scheduledStart: string;
    scheduledEnd: string;
    clinicName: string;
    practitionerFullName: string;
    /** The patient: the account holder or their family member. */
    personName: string;
  };
  /** For the doctor: whose record to open beside the call. */
  record: { patientId: string; familyMemberId: string | null } | null;
}

/**
 * Video and audio visits: who may join a visit's call and when, the
 * provider's short-lived token to do it, and (in the sandbox) passing the
 * two browsers' setup messages along.
 *
 * Only the visit's doctor and its patient (the account holder, for a
 * family member too) may join, from 15 minutes before the visit until an
 * hour after its scheduled end, while it's booked or checked in. Each join
 * is on the clinic's audit trail; renewing a token in a call isn't.
 */
@Injectable()
export class VideoService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(VIDEO_PROVIDER) private readonly provider: VideoProvider,
    private readonly audit: AuditLogService,
  ) {}

  async session(
    userId: string,
    appointmentId: string,
    options: { renew?: boolean } & RequestOrigin,
    now = new Date(),
  ): Promise<CallDetails> {
    const [visit] = await this.db
      .select({
        id: appointments.id,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        practitionerId: appointments.practitionerId,
        clinicId: appointments.clinicId,
        status: appointments.status,
        visitType: appointments.visitType,
        scheduledStart: appointments.scheduledStart,
        scheduledEnd: appointments.scheduledEnd,
        clinicName: clinics.name,
        practitionerFullName: practitioners.fullName,
        personName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    const role =
      visit?.practitionerId === userId
        ? 'doctor'
        : visit?.patientId === userId
          ? 'patient'
          : null;
    // Someone else's visit looks like no visit at all.
    if (!visit || !role) throw new NotFoundException('Appointment not found');

    if (!this.provider.enabled) {
      throw new ServiceUnavailableException({
        code: 'video_not_set_up',
        message: 'Video calls are not set up yet',
      });
    }
    if (!(CALL_VISIT_TYPES as readonly string[]).includes(visit.visitType)) {
      throw new ConflictException({
        code: 'not_a_call',
        message: 'This visit is not a video or audio call',
      });
    }
    const opensAt = new Date(
      visit.scheduledStart.getTime() - CALL_OPENS_BEFORE_MS,
    );
    const closesAt = new Date(
      visit.scheduledEnd.getTime() + CALL_CLOSES_AFTER_MS,
    );
    if (
      !(CALL_STATUSES as readonly string[]).includes(visit.status) ||
      now > closesAt
    ) {
      throw new ConflictException({
        code: 'call_closed',
        message: 'This call is over',
      });
    }
    if (now < opensAt) {
      throw new ConflictException({
        code: 'call_not_open',
        message: 'This call opens 15 minutes before the visit',
        opensAt: opensAt.toISOString(),
      });
    }

    const audioOnly = visit.visitType === 'audio';
    const session = await this.provider.createSession({
      room: callRoom(visit.id),
      identity: userId,
      name: role === 'doctor' ? visit.practitionerFullName : visit.personName,
      role,
      audioOnly,
    });
    if (!options.renew) {
      await this.audit.record({
        actorUserId: userId,
        actorRole: role,
        action: 'view',
        resourceType: 'video_call',
        resourceId: visit.id,
        clinicId: visit.clinicId,
        patientOf: { appointmentId: visit.id },
        metadata: { visitType: visit.visitType },
        ipAddress: options.ipAddress,
        userAgent: options.userAgent,
      });
    }
    return {
      ...session,
      room: callRoom(visit.id),
      role,
      audioOnly,
      closesAt: closesAt.toISOString(),
      visit: {
        id: visit.id,
        visitType: visit.visitType,
        scheduledStart: visit.scheduledStart.toISOString(),
        scheduledEnd: visit.scheduledEnd.toISOString(),
        clinicName: visit.clinicName,
        practitionerFullName: visit.practitionerFullName,
        personName: visit.personName,
      },
      record:
        role === 'doctor'
          ? { patientId: visit.patientId, familyMemberId: visit.familyMemberId }
          : null,
    };
  }

  // ---- the sandbox's setup messages ----

  /** The sandbox's token from an Authorization header; 404 unless it's the provider. */
  private claims(authorization: string | undefined): SandboxCallClaims {
    if (!(this.provider instanceof SandboxVideoProvider)) {
      throw new NotFoundException();
    }
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    const claims = token ? verifyCallToken(token, this.provider.secret) : null;
    if (!claims) {
      throw new UnauthorizedException({
        code: 'call_token_invalid',
        message: 'This call session has run out; join again',
      });
    }
    return claims;
  }

  async sendSignal(
    authorization: string | undefined,
    input: VideoSignalInput,
  ): Promise<{ id: number }> {
    const claims = this.claims(authorization);
    const [row] = await this.db
      .insert(videoSignals)
      .values({
        room: claims.room,
        sender: claims.sub,
        kind: input.kind,
        payload: input.payload ?? null,
      })
      .returning({ id: videoSignals.id });
    await this.db
      .delete(videoSignals)
      .where(
        and(
          eq(videoSignals.room, claims.room),
          lt(videoSignals.createdAt, new Date(Date.now() - SIGNAL_KEEP_MS)),
        ),
      );
    return { id: row!.id };
  }

  /** The other side's messages after `after` (the id of this side's "hello"). */
  async signals(
    authorization: string | undefined,
    after: number,
  ): Promise<{
    signals: { id: number; kind: VideoSignalKind; payload: unknown }[];
  }> {
    const claims = this.claims(authorization);
    const rows = await this.db
      .select({
        id: videoSignals.id,
        kind: videoSignals.kind,
        payload: videoSignals.payload,
      })
      .from(videoSignals)
      .where(
        and(
          eq(videoSignals.room, claims.room),
          ne(videoSignals.sender, claims.sub),
          gt(videoSignals.id, after),
        ),
      )
      .orderBy(videoSignals.id)
      .limit(SIGNAL_PAGE);
    return { signals: rows };
  }
}
