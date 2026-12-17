import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  OpenVisitSummaryInput,
  SendVisitSummaryInput,
  SummaryChannel,
} from '@careconnect/validation';
import { and, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinicalNotes,
  clinics,
  familyMembers,
  patients,
  practitioners,
  type SummaryDelivery,
  visitSummaries,
} from '../../common/database/schema';
import { staffNameAt } from '../../common/database/staff-name';
import { maskEmail, maskPhone } from '../../common/util/mask';
import { DAY_MS, toClinicDateString } from '../booking/availability';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
import { ClinicalService } from './clinical.service';

/** The link in an SMS works this long after it's sent. */
const LINK_DAYS = 30;
/** Wrong years of birth before the link locks, until the clinic sends a new one. */
export const MAX_ATTEMPTS = 5;

/**
 * The summary a doctor sends after a visit: diagnosis, medicines, advice
 * and follow-up. Only the last two are kept here; the rest is read from the
 * signed note, so a prescription changed later is what the patient sees.
 *
 * The messages themselves say nothing medical. The app's leads to the
 * patient's own visit page; the email, SMS and WhatsApp ones carry a link
 * that works without signing in, and asks for the patient's year of birth
 * (if the practice has it) in case the address or number was wrong.
 */
@Injectable()
export class VisitSummariesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly clinical: ClinicalService,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  /** What was sent, if anything, and where it can go. */
  async get(callerId: string, clinicId: string, appointmentId: string) {
    await this.clinical.getAuthorizedNote(callerId, clinicId, appointmentId);
    const [visit, [sent]] = await Promise.all([
      this.visit(appointmentId),
      this.db
        .select({
          advice: visitSummaries.advice,
          followUpOn: visitSummaries.followUpOn,
          deliveries: visitSummaries.deliveries,
          sentAt: visitSummaries.sentAt,
          sentByName: staffNameAt(clinicId, visitSummaries.sentBy),
          openedAt: visitSummaries.openedAt,
        })
        .from(visitSummaries)
        // Joined so staffNameAt's columns keep their table's name.
        .innerJoin(
          appointments,
          eq(appointments.id, visitSummaries.appointmentId),
        )
        .where(eq(visitSummaries.appointmentId, appointmentId))
        .limit(1),
    ]);
    return {
      patientId: visit.patientId,
      hasAccount: visit.hasAccount,
      email: visit.email ? maskEmail(visit.email) : null,
      phone: maskPhone(visit.phone),
      asksBirthYear: visit.dob !== null,
      sent: sent ?? null,
    };
  }

  async send(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    input: SendVisitSummaryInput,
  ) {
    const { note } = await this.clinical.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    if (!(await this.clinical.isDoctorAt(callerId, clinicId))) {
      throw new ForbiddenException('Only a doctor can send a visit summary');
    }
    if (!note.signedAt) {
      throw new ConflictException({
        code: 'note_not_signed',
        message: 'Sign the note before sending its summary',
      });
    }
    if (note.prescriptionAwaitingCosign) {
      throw new ConflictException({
        code: 'awaiting_cosign',
        message: 'The prescription is waiting for a co-sign',
      });
    }
    if (input.followUpOn && input.followUpOn < toClinicDateString(new Date())) {
      throw new BadRequestException('The follow-up date is in the past');
    }
    const visit = await this.visit(appointmentId);
    const channels = [...new Set(input.channels)];
    if (channels.includes('app') && !visit.hasAccount) {
      throw new ConflictException({
        code: 'no_account',
        message: 'This patient has no CareConnect account',
      });
    }
    if (channels.includes('email') && !visit.email) {
      throw new ConflictException({
        code: 'no_email',
        message: 'There is no email on file for this patient',
      });
    }
    const byPhone = channels.some((c) => c === 'sms' || c === 'whatsapp');
    if (byPhone && !visit.phone) {
      throw new ConflictException({
        code: 'no_phone',
        message: 'There is no mobile number on file for this patient',
      });
    }

    const byLink = channels.some((c) => c !== 'app');
    // Saved first, so the link works the moment it arrives. A new link each
    // time: whoever got the last one by mistake can't open this one.
    const link = {
      token: randomBytes(18).toString('base64url'),
      expiresAt: new Date(Date.now() + LINK_DAYS * DAY_MS),
      failedAttempts: 0,
    };
    const values = {
      advice: input.advice || null,
      followUpOn: input.followUpOn ?? null,
      sentBy: callerId,
      sentAt: new Date(),
      openedAt: null,
    };
    await this.db
      .insert(visitSummaries)
      .values({ appointmentId, ...values, ...link })
      .onConflictDoUpdate({
        target: visitSummaries.appointmentId,
        set: { ...values, ...(byLink && link) },
      });

    const deliveries: Partial<Record<SummaryChannel, SummaryDelivery>> = {};
    await Promise.all(
      channels.map(async (channel) => {
        deliveries[channel] = await this.deliver(
          channel,
          { ...visit, appointmentId, clinicId },
          link.token,
        );
      }),
    );
    await this.db
      .update(visitSummaries)
      .set({
        deliveries: sql`${visitSummaries.deliveries} || ${JSON.stringify(deliveries)}::jsonb`,
      })
      .where(eq(visitSummaries.appointmentId, appointmentId));
    return { patientId: visit.patientId, deliveries };
  }

  private async deliver(
    channel: SummaryChannel,
    visit: Awaited<ReturnType<VisitSummariesService['visit']>> & {
      appointmentId: string;
      clinicId: string;
    },
    token: string,
  ): Promise<SummaryDelivery> {
    const at = new Date().toISOString();
    const origin = this.config.get<string>('WEB_ORIGIN');
    // A message without its link is no use to anyone.
    if (channel !== 'app' && !origin) {
      return { status: 'failed', error: 'not_configured', at };
    }
    const locale = toNotificationLocale(visit.locale);
    const results = await this.notifications.dispatch({
      eventType: 'visit.summary_sent',
      templateKey: 'visit_summary',
      recipient: {
        userId: visit.patientId,
        ...(visit.phone && { phone: visit.phone }),
        ...(visit.email && { email: visit.email }),
      },
      payload: {
        clinicName: visit.clinicName,
        practitionerName: visit.practitionerName,
        when: visit.scheduledStart.toLocaleDateString('en-GB', {
          timeZone: 'Asia/Karachi',
          dateStyle: 'medium',
        }),
        summaryUrl: origin
          ? `${origin}/${locale}/${
              channel === 'app'
                ? `patient/visits/${visit.appointmentId}`
                : `v/${token}`
            }`
          : '',
      },
      locale,
      relatedAppointmentId: visit.appointmentId,
      clinicId: visit.clinicId,
      // The patient is at the clinic, or has just left.
      bypassQuietHours: true,
      channels: channel === 'app' ? ['in_app', 'push'] : [channel],
    });
    // In the app it's there to read even if no push reached the phone.
    const { status, error } = results.find(
      (r) => r.channel === (channel === 'app' ? 'in_app' : channel),
    )!;
    return status === 'sent'
      ? { status, at }
      : { status: 'failed', ...(error && { error }), at };
  }

  /** The patient's own copy, signed in. */
  async mine(patientId: string, appointmentId: string) {
    const [row] = await this.db
      .select({ id: visitSummaries.id })
      .from(visitSummaries)
      .innerJoin(
        appointments,
        eq(appointments.id, visitSummaries.appointmentId),
      )
      .where(
        and(
          eq(visitSummaries.appointmentId, appointmentId),
          eq(appointments.patientId, patientId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('No summary for this visit');
    return this.content(appointmentId);
  }

  /** The link in an email or text message: no sign-in. */
  async open({ token, birthYear }: OpenVisitSummaryInput) {
    const [row] = await this.db
      .select({
        id: visitSummaries.id,
        appointmentId: visitSummaries.appointmentId,
        failedAttempts: visitSummaries.failedAttempts,
        clinicName: clinics.name,
      })
      .from(visitSummaries)
      .innerJoin(
        appointments,
        eq(appointments.id, visitSummaries.appointmentId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(
        and(
          eq(visitSummaries.token, token),
          gt(visitSummaries.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!row) {
      throw new NotFoundException('This link is invalid or has expired');
    }
    const { dob } = await this.visit(row.appointmentId);
    if (dob !== null) {
      const { clinicName } = row;
      const locked = { status: 'locked' as const, clinicName };
      if (row.failedAttempts >= MAX_ATTEMPTS) return locked;
      if (birthYear === undefined) {
        return { status: 'birth_year' as const, clinicName };
      }
      // Counted before it's compared, so many guesses at once can't pass the limit.
      const [attempt] = await this.db
        .update(visitSummaries)
        .set({ failedAttempts: sql`${visitSummaries.failedAttempts} + 1` })
        .where(
          and(
            eq(visitSummaries.id, row.id),
            lt(visitSummaries.failedAttempts, MAX_ATTEMPTS),
          ),
        )
        .returning({ failed: visitSummaries.failedAttempts });
      if (!attempt) return locked;
      if (birthYear !== Number(dob.slice(0, 4))) {
        const attemptsLeft = MAX_ATTEMPTS - attempt.failed;
        return attemptsLeft === 0
          ? locked
          : { status: 'wrong_year' as const, clinicName, attemptsLeft };
      }
      await this.db
        .update(visitSummaries)
        .set({ failedAttempts: 0 })
        .where(eq(visitSummaries.id, row.id));
    }
    return {
      status: 'open' as const,
      summary: await this.content(row.appointmentId),
    };
  }

  /** The visit, and how to reach its patient (a family member's account holder). */
  private async visit(appointmentId: string) {
    const [row] = await this.db
      .select({
        patientId: appointments.patientId,
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        dob: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.dob} else ${familyMembers.dob} end`,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        phone: patients.phone,
        locale: patients.preferredLanguage,
        hasAccount: sql<boolean>`${authUsers.id} is not null`,
        scheduledStart: appointments.scheduledStart,
        practitionerName: practitioners.fullName,
        practitionerSlug: practitioners.slug,
        clinicName: clinics.name,
        clinicSlug: clinics.slug,
        clinicPhone: clinics.phone,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!row) throw new NotFoundException('Appointment not found');
    return row;
  }

  /** What the patient reads. Marks it opened, the first time. */
  private async content(appointmentId: string) {
    const [visit, [row]] = await Promise.all([
      this.visit(appointmentId),
      this.db
        .select({
          noteId: clinicalNotes.id,
          diagnosis: clinicalNotes.diagnosis,
          diagnosisCodes: clinicalNotes.diagnosisCodes,
          medicinesPending: clinicalNotes.prescriptionAwaitingCosign,
          advice: visitSummaries.advice,
          followUpOn: visitSummaries.followUpOn,
        })
        .from(visitSummaries)
        .innerJoin(
          clinicalNotes,
          eq(clinicalNotes.appointmentId, visitSummaries.appointmentId),
        )
        .where(eq(visitSummaries.appointmentId, appointmentId))
        .limit(1),
    ]);
    if (!row) throw new NotFoundException('No summary for this visit');
    await this.db
      .update(visitSummaries)
      .set({ openedAt: new Date() })
      .where(
        and(
          eq(visitSummaries.appointmentId, appointmentId),
          isNull(visitSummaries.openedAt),
        ),
      );
    const { noteId, ...summary } = row;
    return {
      ...summary,
      patientFullName: visit.patientFullName,
      scheduledStart: visit.scheduledStart,
      practitionerName: visit.practitionerName,
      practitionerSlug: visit.practitionerSlug,
      clinicName: visit.clinicName,
      clinicSlug: visit.clinicSlug,
      clinicPhone: visit.clinicPhone,
      // Changed since and not co-signed yet: the patient isn't to take it.
      medicines: summary.medicinesPending
        ? []
        : await this.clinical.getPrescriptionItems(noteId),
    };
  }
}
