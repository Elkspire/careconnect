import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import {
  CALL_CLOSES_AFTER_MS,
  CALL_MAX_GUESTS,
  CALL_OPENS_BEFORE_MS,
  CALL_VISIT_TYPES,
  type CallRole,
  type VideoSignalKind,
} from '@careconnect/shared-types';
import type {
  GuestCallSessionInput,
  InviteCallGuestInput,
  VideoSignalInput,
} from '@careconnect/validation';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  callGuests,
  callTranscripts,
  type CallGuestDelivery,
  clinics,
  familyMembers,
  patients,
  practitioners,
  videoCalls,
  videoSignals,
} from '../../common/database/schema';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuditLogService } from '../audit/audit.service';
import { SecuritySettingsService } from '../clinic/security-settings.service';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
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
/** Who the API's own messages (the call ended, a caregiver removed) come from. */
const SERVER_SENDER = 'server';

/** The visit's room on the provider: one per appointment. */
export const callRoom = (appointmentId: string) => `visit-${appointmentId}`;
/** A caregiver's identity in the room. */
export const guestIdentity = (guestId: string) => `guest:${guestId}`;

export interface CallDetails extends CallSession {
  room: string;
  role: CallRole;
  /** This person in the room (guest:<id> for a caregiver), and their name as the others see it. */
  identity: string;
  name: string;
  audioOnly: boolean;
  /** For the doctor: whether the practice records calls (always only with consent). */
  recordingAllowed: boolean;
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

export type CallVisit = Awaited<ReturnType<VideoService['loadVisit']>>;

/** A caregiver as the patient and doctor see them in the call. */
export interface CallGuestView {
  id: string;
  identity: string;
  fullName: string;
  email: string;
  invitedByRole: 'doctor' | 'patient';
  delivery: CallGuestDelivery | null;
  joinedAt: Date | null;
}

/**
 * Video and audio visits: who may join a visit's call and when, the
 * provider's short-lived token to do it, caregivers invited by email, and (in
 * the sandbox) passing the browsers' setup messages along.
 *
 * The visit's doctor and its patient (the account holder, for a family
 * member too) may join, and up to two caregivers either of them emailed a
 * link to: from 15 minutes before the visit until an hour after its
 * scheduled end, while it's booked or checked in. Once the doctor ends the
 * call, only the doctor can open it again. Each join is on the clinic's
 * audit trail; renewing a token in a call isn't.
 */
@Injectable()
export class VideoService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(VIDEO_PROVIDER) private readonly provider: VideoProvider,
    private readonly audit: AuditLogService,
    private readonly security: SecuritySettingsService,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  /** The visit, its people and whether its call was ended. */
  async loadVisit(appointmentId: string) {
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
        /** Who is in the call for the patient: the account holder. */
        accountHolderName: patients.fullName,
        locale: patients.preferredLanguage,
        endedAt: videoCalls.endedAt,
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
      .leftJoin(videoCalls, eq(videoCalls.appointmentId, appointments.id))
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    return visit ?? null;
  }

  /** The visit and the caller's part in it; anyone else's visit is a 404. */
  async visitFor(userId: string, appointmentId: string) {
    const visit = await this.loadVisit(appointmentId);
    const role =
      visit?.practitionerId === userId
        ? ('doctor' as const)
        : visit?.patientId === userId
          ? ('patient' as const)
          : null;
    if (!visit || !role) throw new NotFoundException('Appointment not found');
    return { visit, role };
  }

  /** Throws unless the call can be joined now (by `role`). */
  assertOpen(visit: CallVisit & object, role: CallRole, now = new Date()) {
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
    const closesAt = this.closesAt(visit);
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
    // The doctor ended it: only the doctor can start it again.
    if (visit.endedAt && role !== 'doctor') {
      throw new ConflictException({
        code: 'call_ended',
        message: 'The doctor has ended this call',
      });
    }
  }

  private closesAt(visit: { scheduledEnd: Date }) {
    return new Date(visit.scheduledEnd.getTime() + CALL_CLOSES_AFTER_MS);
  }

  private details(
    visit: CallVisit & object,
    session: CallSession,
    who: { role: CallRole; identity: string; name: string },
    recordingAllowed: boolean,
  ): CallDetails {
    return {
      ...session,
      room: callRoom(visit.id),
      ...who,
      audioOnly: visit.visitType === 'audio',
      recordingAllowed,
      closesAt: this.closesAt(visit).toISOString(),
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
        who.role === 'doctor'
          ? { patientId: visit.patientId, familyMemberId: visit.familyMemberId }
          : null,
    };
  }

  async session(
    userId: string,
    appointmentId: string,
    options: { renew?: boolean } & RequestOrigin,
    now = new Date(),
  ): Promise<CallDetails> {
    const { visit, role } = await this.visitFor(userId, appointmentId);
    this.assertOpen(visit, role, now);

    const name =
      role === 'doctor' ? visit.practitionerFullName : visit.accountHolderName;
    const session = await this.provider.createSession({
      room: callRoom(visit.id),
      identity: userId,
      name,
      role,
      audioOnly: visit.visitType === 'audio',
    });
    if (!options.renew) {
      // The doctor coming back opens an ended call again.
      if (role === 'doctor' && visit.endedAt) {
        await this.db
          .update(videoCalls)
          .set({ endedAt: null, endedBy: null })
          .where(eq(videoCalls.appointmentId, visit.id));
      }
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
    const recordingAllowed =
      role === 'doctor' &&
      (await this.security.get(visit.clinicId)).recordingConsentPrompt;
    return this.details(
      visit,
      session,
      { role, identity: userId, name },
      recordingAllowed,
    );
  }

  // ---- the call itself ----

  /** The call connected (either side says so): it isn't a no-show. */
  async connected(userId: string, appointmentId: string) {
    const { visit } = await this.visitFor(userId, appointmentId);
    await this.db
      .insert(videoCalls)
      .values({ appointmentId: visit.id, connectedAt: new Date() })
      .onConflictDoUpdate({
        target: videoCalls.appointmentId,
        set: {
          connectedAt: sql`coalesce(${videoCalls.connectedAt}, now())`,
        },
      });
    return { ok: true };
  }

  /** The doctor ends the call for everyone in it. */
  async end(userId: string, appointmentId: string) {
    const { visit, role } = await this.visitFor(userId, appointmentId);
    if (role !== 'doctor') {
      throw new ForbiddenException('Only the doctor can end the call');
    }
    const endedAt = new Date();
    await this.db
      .insert(videoCalls)
      .values({ appointmentId: visit.id, endedAt, endedBy: userId })
      .onConflictDoUpdate({
        target: videoCalls.appointmentId,
        set: { endedAt, endedBy: userId },
      });
    // Its transcript ends with it; one still being asked about is dropped.
    await this.db
      .update(callTranscripts)
      .set({ status: 'ended', stoppedAt: endedAt, stoppedBy: userId })
      .where(
        and(
          eq(callTranscripts.appointmentId, visit.id),
          eq(callTranscripts.status, 'live'),
        ),
      );
    await this.db
      .update(callTranscripts)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(callTranscripts.appointmentId, visit.id),
          eq(callTranscripts.status, 'asking'),
        ),
      );
    await this.signal(callRoom(visit.id), SERVER_SENDER, 'end', null);
    return { endedAt: endedAt.toISOString() };
  }

  // ---- caregivers ----

  private guestView(row: typeof callGuests.$inferSelect): CallGuestView {
    return {
      id: row.id,
      identity: guestIdentity(row.id),
      fullName: row.fullName,
      email: row.email ?? '',
      invitedByRole: row.invitedByRole,
      delivery: row.delivery,
      joinedAt: row.joinedAt,
    };
  }

  /** The caregivers in (or invited to) the call, for its patient and doctor. */
  async guests(userId: string, appointmentId: string) {
    const { visit } = await this.visitFor(userId, appointmentId);
    const rows = await this.db
      .select()
      .from(callGuests)
      .where(
        and(
          eq(callGuests.appointmentId, visit.id),
          isNull(callGuests.removedAt),
        ),
      )
      .orderBy(callGuests.createdAt);
    return { guests: rows.map((r) => this.guestView(r)) };
  }

  /**
   * Emails a caregiver a link into the call. In the sandbox the link comes
   * back too, so a demo works without an email service.
   */
  async inviteGuest(
    userId: string,
    appointmentId: string,
    input: InviteCallGuestInput,
  ): Promise<{
    guest: CallGuestView;
    link: string | null;
  }> {
    const { visit, role } = await this.visitFor(userId, appointmentId);
    this.assertOpen(visit, role);

    const token = randomBytes(18).toString('base64url');
    // Counted and added together, so two quick invitations can't pass the limit.
    const guest = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`call_guests:${visit.id}`}))`,
      );
      const [active] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(callGuests)
        .where(
          and(
            eq(callGuests.appointmentId, visit.id),
            isNull(callGuests.removedAt),
          ),
        );
      if ((active?.count ?? 0) >= CALL_MAX_GUESTS) {
        throw new ConflictException({
          code: 'too_many_guests',
          message: `At most ${CALL_MAX_GUESTS} caregivers can join a call`,
        });
      }
      const [row] = await tx
        .insert(callGuests)
        .values({
          appointmentId: visit.id,
          fullName: input.fullName,
          email: input.email,
          token,
          invitedBy: userId,
          invitedByRole: role,
        })
        .returning();
      return row!;
    });

    const origin = this.config.get<string>('WEB_ORIGIN');
    const locale = toNotificationLocale(visit.locale);
    const link = origin ? `${origin}/${locale}/c/${token}` : null;
    const at = new Date().toISOString();
    let delivery: CallGuestDelivery;
    if (!link) {
      delivery = { status: 'failed', error: 'not_configured', at };
    } else {
      const [result] = await this.notifications.dispatch({
        eventType: 'call.guest_invited',
        templateKey: 'call_guest_invite',
        // Not an account: the message is logged without one.
        recipient: { userId: guest.id, email: guest.email ?? undefined },
        payload: {
          inviterName:
            role === 'doctor'
              ? visit.practitionerFullName
              : visit.accountHolderName,
          personName: visit.personName,
          practitionerName: visit.practitionerFullName,
          url: link,
        },
        locale,
        relatedAppointmentId: visit.id,
        clinicId: visit.clinicId,
        bypassQuietHours: true,
        channels: ['email'],
      });
      delivery =
        result?.status === 'sent'
          ? { status: 'sent', at }
          : {
              status: 'failed',
              ...(result?.error && { error: result.error }),
              at,
            };
    }
    const [saved] = await this.db
      .update(callGuests)
      .set({ delivery })
      .where(eq(callGuests.id, guest.id))
      .returning();
    return {
      guest: this.guestView(saved!),
      link: this.provider instanceof SandboxVideoProvider ? link : null,
    };
  }

  /** Takes a caregiver out of the call: their link stops working, and their browser is told. */
  async removeGuest(userId: string, appointmentId: string, guestId: string) {
    const { visit } = await this.visitFor(userId, appointmentId);
    const [row] = await this.db
      .update(callGuests)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(callGuests.id, guestId),
          eq(callGuests.appointmentId, visit.id),
          isNull(callGuests.removedAt),
        ),
      )
      .returning({ id: callGuests.id });
    if (!row) throw new NotFoundException('Caregiver not found');
    const room = callRoom(visit.id);
    const identity = guestIdentity(row.id);
    await this.signal(room, SERVER_SENDER, 'removed', null, identity);
    // For everyone else, as if they'd left.
    await this.signal(room, identity, 'bye', null);
    return { ok: true };
  }

  /** A caregiver joining by the link they were emailed: no sign-in. */
  async guestSession(
    input: GuestCallSessionInput,
    origin: RequestOrigin,
    now = new Date(),
  ): Promise<CallDetails> {
    const [guest] = await this.db
      .select()
      .from(callGuests)
      .where(eq(callGuests.token, input.token))
      .limit(1);
    const visit = guest && (await this.loadVisit(guest.appointmentId));
    if (!guest || guest.removedAt || !visit) {
      throw new NotFoundException('This link is invalid or has been removed');
    }
    this.assertOpen(visit, 'caregiver', now);
    const identity = guestIdentity(guest.id);
    const session = await this.provider.createSession({
      room: callRoom(visit.id),
      identity,
      name: guest.fullName,
      role: 'caregiver',
      audioOnly: visit.visitType === 'audio',
    });
    if (!input.renew) {
      await this.db
        .update(callGuests)
        .set({ joinedAt: sql`coalesce(${callGuests.joinedAt}, now())` })
        .where(eq(callGuests.id, guest.id));
      await this.audit.record({
        actorUserId: null,
        actorRole: 'caregiver',
        action: 'view',
        resourceType: 'video_call',
        resourceId: visit.id,
        clinicId: visit.clinicId,
        patientOf: { appointmentId: visit.id },
        metadata: {
          visitType: visit.visitType,
          caregiver: guest.fullName,
          invitedBy: guest.invitedByRole,
        },
        ipAddress: origin.ipAddress,
        userAgent: origin.userAgent,
      });
    }
    return this.details(
      visit,
      session,
      { role: 'caregiver', identity, name: guest.fullName },
      false,
    );
  }

  // ---- the sandbox's setup messages ----

  /**
   * The sandbox's token from an Authorization header; 404 unless it's the
   * provider. A removed caregiver's token stops working at once.
   */
  async claims(authorization: string | undefined): Promise<SandboxCallClaims> {
    if (!(this.provider instanceof SandboxVideoProvider)) {
      throw new NotFoundException();
    }
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : '';
    const claims = token ? verifyCallToken(token, this.provider.secret) : null;
    const invalid = () =>
      new UnauthorizedException({
        code: 'call_token_invalid',
        message: 'This call session has run out; join again',
      });
    if (!claims) throw invalid();
    if (claims.role === 'caregiver') {
      const [guest] = await this.db
        .select({ removedAt: callGuests.removedAt })
        .from(callGuests)
        .where(eq(callGuests.id, claims.sub.slice('guest:'.length)))
        .limit(1);
      if (!guest) throw invalid();
      // Said plainly, so the caregiver's page can tell them they were removed.
      if (guest.removedAt) {
        throw new ForbiddenException({
          code: 'call_guest_removed',
          message: 'You were removed from this call',
        });
      }
    }
    return claims;
  }

  private async signal(
    room: string,
    sender: string,
    kind: VideoSignalKind,
    payload: unknown,
    recipient: string | null = null,
  ) {
    const [row] = await this.db
      .insert(videoSignals)
      .values({ room, sender, recipient, kind, payload: payload ?? null })
      .returning({ id: videoSignals.id });
    return row!.id;
  }

  async sendSignal(
    authorization: string | undefined,
    input: VideoSignalInput,
  ): Promise<{ id: number }> {
    const claims = await this.claims(authorization);
    const id = await this.signal(
      claims.room,
      claims.sub,
      input.kind,
      input.payload,
      input.to ?? null,
    );
    await this.db
      .delete(videoSignals)
      .where(
        and(
          eq(videoSignals.room, claims.room),
          lt(videoSignals.createdAt, new Date(Date.now() - SIGNAL_KEEP_MS)),
        ),
      );
    return { id };
  }

  /** Messages for this person (or everyone) after `after` (the id of their own "hello"). */
  async signals(
    authorization: string | undefined,
    after: number,
  ): Promise<{
    signals: {
      id: number;
      from: string;
      kind: VideoSignalKind;
      payload: unknown;
    }[];
  }> {
    const claims = await this.claims(authorization);
    const rows = await this.db
      .select({
        id: videoSignals.id,
        from: videoSignals.sender,
        kind: videoSignals.kind,
        payload: videoSignals.payload,
      })
      .from(videoSignals)
      .where(
        and(
          eq(videoSignals.room, claims.room),
          ne(videoSignals.sender, claims.sub),
          gt(videoSignals.id, after),
          or(
            isNull(videoSignals.recipient),
            eq(videoSignals.recipient, claims.sub),
          ),
        ),
      )
      .orderBy(videoSignals.id)
      .limit(SIGNAL_PAGE);
    return { signals: rows };
  }
}
