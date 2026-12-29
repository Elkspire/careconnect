import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  SCHEDULED_EMAIL_MAX_DAYS_AHEAD,
  type ScheduledEmailStatus,
} from '@careconnect/shared-types';
import type { ScheduledEmailInput } from '@careconnect/validation';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinics,
  clinicStaff,
  notificationLog,
  notificationPreferences,
  patients,
  practitioners,
  scheduledEmails,
} from '../../common/database/schema';
import { inBatches } from '../../common/util/in-batches';
import { DAY_MS, quietUntil } from '../booking/availability';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { preferencesFrom, wantsChannel } from '../notifications/preferences';
import { toNotificationLocale } from '../notifications/templates';

export const EVENT_CLINIC_EMAIL = 'clinic.email';
/** A little slack for "now" from a browser whose clock is behind. */
const PAST_GRACE_MS = 5 * 60_000;
/** How long a copy being sent now is held from another sender. */
const LEASE_MS = 10 * 60_000;
const LIST_LIMIT = 50;

const contactEmail = sql<
  string | null
>`coalesce(${patients.email}, ${authUsers.email})`;

/** Someone the clinic can write to: an account holder who has a visit there. */
const visitedClinic = (db: Database, clinicId: string) =>
  exists(
    db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.patientId, patients.id),
          eq(appointments.clinicId, clinicId),
        ),
      ),
  );

const later = (...dates: (Date | null)[]) =>
  dates.reduce<Date>((a, b) => (b && b > a ? b : a), dates[0] ?? new Date());

/**
 * Emails a clinic writes to its patients (screen 20, "Scheduled emails"),
 * now or at a set time, with a preview and a way to call them off.
 *
 * Each patient's copy is a queued notification_log row, made when it's
 * written with their name and the signature in: what the preview shows is
 * exactly what goes. The release job (GET /internal/cron/notifications,
 * every 5 minutes) sends them; "Send now" sends straight away. Those who
 * can sign in also get it in the app, shown once it has gone.
 *
 * It follows the patient's choices: by email only if they kept email on
 * (or have no mobile), and not during their or the clinic's quiet hours
 * (held until those end). Nobody can switch it off altogether.
 */
@Injectable()
export class ScheduledEmailsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  /** Patients of this clinic matching a name, phone or MRN, to add as recipients. */
  async recipients(clinicId: string, q: string) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.db
      .select({
        patientId: patients.id,
        name: patients.fullName,
        mrn: patients.mrn,
        email: contactEmail,
      })
      .from(patients)
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(
        and(
          visitedClinic(this.db, clinicId),
          or(
            ilike(patients.fullName, like),
            ilike(patients.mrn, like),
            ilike(patients.phone, like),
          ),
        ),
      )
      .orderBy(asc(patients.fullName))
      .limit(20);
    return rows;
  }

  async create(clinicId: string, callerId: string, input: ScheduledEmailInput) {
    const now = new Date();
    const sendAt = input.sendAt ? new Date(input.sendAt) : now;
    if (sendAt.getTime() < now.getTime() - PAST_GRACE_MS) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'send_at_past',
        message: 'That time has passed. Pick a later one, or send it now.',
      });
    }
    if (
      sendAt.getTime() >
      now.getTime() + SCHEDULED_EMAIL_MAX_DAYS_AHEAD * DAY_MS
    ) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'send_at_too_far',
        message: `Emails can be scheduled up to ${SCHEDULED_EMAIL_MAX_DAYS_AHEAD} days ahead.`,
      });
    }
    const sendNow = sendAt <= now;

    const people = await this.db
      .select({
        id: patients.id,
        name: patients.fullName,
        email: contactEmail,
        phone: patients.phone,
        locale: patients.preferredLanguage,
        hasAccount: sql<boolean>`${authUsers.id} is not null`,
      })
      .from(patients)
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(
        and(
          inArray(patients.id, input.patientIds),
          visitedClinic(this.db, clinicId),
        ),
      );
    if (people.length !== input.patientIds.length) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'not_your_patient',
        message: 'Emails can only go to patients who have visited this clinic.',
      });
    }

    const [clinic] = await this.db
      .select({
        name: clinics.name,
        quietStart: clinics.quietStart,
        quietEnd: clinics.quietEnd,
      })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    const [sender] = await this.db
      .select({
        name: sql<string>`coalesce(${practitioners.fullName}, ${clinicStaff.fullName}, 'Clinic staff')`,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
        ),
      )
      .limit(1);
    const senderName = sender?.name ?? 'Clinic staff';
    const clinicName = clinic?.name ?? 'CareConnect';

    const prefRows = await this.db
      .select()
      .from(notificationPreferences)
      .where(inArray(notificationPreferences.userId, input.patientIds));
    const prefsOf = new Map(
      prefRows.map((r) => [r.userId, preferencesFrom(r)]),
    );
    const clinicQuietEnd = clinic
      ? quietUntil(clinic.quietStart, clinic.quietEnd, sendAt)
      : null;

    const copies = people.flatMap((person) => {
      const prefs = prefsOf.get(person.id) ?? preferencesFrom(undefined);
      const byEmail =
        !!person.email &&
        wantsChannel(prefs, 'clinic_email', 'email', !!person.phone);
      const bySms =
        input.alsoSms &&
        !!person.phone &&
        wantsChannel(prefs, 'clinic_email', 'sms', true);
      const channels = [
        ...(byEmail ? (['email'] as const) : []),
        ...(person.hasAccount ? (['in_app'] as const) : []),
        ...(bySms ? (['sms'] as const) : []),
      ];
      const sendAfter = later(
        sendAt,
        clinicQuietEnd,
        quietUntil(prefs.quietStart, prefs.quietEnd, sendAt),
      );
      const text = this.letter(input.body, person.name, senderName, clinicName);
      return channels.map((channel) => ({
        eventType: EVENT_CLINIC_EMAIL,
        channel,
        recipientUserId: person.hasAccount ? person.id : null,
        status: 'queued' as const,
        message: text,
        sendAfter,
        templateKey: 'clinic_email',
        payload: {
          subject: input.subject,
          text: channel === 'sms' ? `${input.subject}\n\n${text}` : text,
          name: person.name,
        },
        locale: toNotificationLocale(person.locale),
        recipient: {
          userId: person.id,
          ...(byEmail && { email: person.email! }),
          ...(bySms && { phone: person.phone! }),
        },
        // Listed in the app by when it went, not when it was written.
        createdAt: sendAfter,
      }));
    });
    if (!copies.some((c) => c.channel === 'email' || c.channel === 'sms')) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'nobody_to_email',
        message:
          'None of these patients can be reached by email or SMS: no address or number, or it is off in their settings.',
      });
    }

    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(scheduledEmails)
        .values({
          clinicId,
          createdBy: callerId,
          senderName,
          subject: input.subject,
          body: input.body,
          sendAt,
          recipientCount: people.length,
          alsoSms: input.alsoSms,
        })
        .returning({ id: scheduledEmails.id });
      await tx
        .insert(notificationLog)
        .values(copies.map((c) => ({ ...c, scheduledEmailId: row!.id })));
      return row!.id;
    });

    if (sendNow) await this.deliverDue(id);
    return this.detail(clinicId, id);
  }

  /** "Name" in the body becomes theirs; the signature goes at the end. */
  letter(body: string, name: string, senderName: string, clinicName: string) {
    return `${body.replaceAll('{name}', name)}\n\n— ${senderName}, ${clinicName}`;
  }

  /** Sends this email's copies that are due now (not those held for quiet hours). */
  private async deliverDue(id: string) {
    const due = await this.db
      .update(notificationLog)
      .set({ sendAfter: new Date(Date.now() + LEASE_MS) })
      .where(
        and(
          eq(notificationLog.scheduledEmailId, id),
          eq(notificationLog.status, 'queued'),
          lte(notificationLog.sendAfter, new Date()),
        ),
      )
      .returning();
    // Awaited: Vercel can freeze the function once the response is sent.
    await inBatches(due, 10, (row) => this.dispatcher.deliverQueued(row));
  }

  async list(clinicId: string) {
    const rows = await this.db
      .select({
        id: scheduledEmails.id,
        subject: scheduledEmails.subject,
        senderName: scheduledEmails.senderName,
        sendAt: scheduledEmails.sendAt,
        recipientCount: scheduledEmails.recipientCount,
        cancelledAt: scheduledEmails.cancelledAt,
        createdAt: scheduledEmails.createdAt,
        firstName: sql<
          string | null
        >`(select ${notificationLog.payload}->>'name' from ${notificationLog} where ${notificationLog.scheduledEmailId} = ${scheduledEmails.id} order by ${notificationLog.payload}->>'name' limit 1)`,
        ...this.counts(),
      })
      .from(scheduledEmails)
      .leftJoin(
        notificationLog,
        eq(notificationLog.scheduledEmailId, scheduledEmails.id),
      )
      .where(eq(scheduledEmails.clinicId, clinicId))
      .groupBy(scheduledEmails.id)
      .orderBy(desc(scheduledEmails.sendAt))
      .limit(LIST_LIMIT);
    return rows.map((r) => this.withStatus(r));
  }

  async detail(clinicId: string, id: string) {
    const [row] = await this.db
      .select({
        id: scheduledEmails.id,
        subject: scheduledEmails.subject,
        body: scheduledEmails.body,
        senderName: scheduledEmails.senderName,
        sendAt: scheduledEmails.sendAt,
        recipientCount: scheduledEmails.recipientCount,
        cancelledAt: scheduledEmails.cancelledAt,
        createdAt: scheduledEmails.createdAt,
        ...this.counts(),
      })
      .from(scheduledEmails)
      .leftJoin(
        notificationLog,
        eq(notificationLog.scheduledEmailId, scheduledEmails.id),
      )
      .where(
        and(eq(scheduledEmails.id, id), eq(scheduledEmails.clinicId, clinicId)),
      )
      .groupBy(scheduledEmails.id)
      .limit(1);
    if (!row) throw new NotFoundException('Scheduled email not found');

    const copies = await this.db
      .select({
        channel: notificationLog.channel,
        status: notificationLog.status,
        sendAfter: notificationLog.sendAfter,
        message: notificationLog.message,
        payload: notificationLog.payload,
        recipient: notificationLog.recipient,
        error: notificationLog.error,
      })
      .from(notificationLog)
      .where(eq(notificationLog.scheduledEmailId, id));
    // One line per patient: their email copy if they get one, else the app's,
    // with their SMS copy beside it.
    const byPatient = new Map<
      string,
      {
        patientId: string;
        name: string;
        email: string | null;
        status: string;
        inApp: boolean;
        sendAfter: Date | null;
        smsStatus: string | null;
        emailError: string | null;
        smsError: string | null;
      }
    >();
    for (const c of copies) {
      const patientId = c.recipient?.userId ?? '';
      const seen = byPatient.get(patientId);
      const line = seen ?? {
        patientId,
        name: c.payload?.name ?? '',
        email: null,
        status: 'in_app_only',
        inApp: false,
        sendAfter: c.sendAfter,
        smsStatus: null,
        emailError: null,
        smsError: null,
      };
      if (c.channel === 'email') {
        line.email = c.recipient?.email ?? null;
        line.status = c.status;
        line.sendAfter = c.sendAfter;
        line.emailError = c.error;
      } else if (c.channel === 'sms') {
        line.smsStatus = c.status;
        line.smsError = c.error;
        if (line.status === 'in_app_only') line.sendAfter = c.sendAfter;
      } else {
        line.inApp = true;
      }
      byPatient.set(patientId, line);
    }
    const recipients = [...byPatient.values()]
      .map((r) => ({
        ...r,
        // A copy being sent right now carries its lease, not its time.
        sendAfter:
          r.status === 'queued' || r.smsStatus === 'queued'
            ? r.sendAfter
            : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const sample = copies.find((c) => c.channel === 'email') ?? copies[0];
    return {
      ...this.withStatus(row),
      body: row.body,
      preview: sample?.message ?? row.body,
      recipients,
    };
  }

  async cancel(clinicId: string, id: string, callerId: string) {
    return this.db.transaction(async (tx) => {
      const [email] = await tx
        .select({
          cancelledAt: scheduledEmails.cancelledAt,
        })
        .from(scheduledEmails)
        .where(
          and(
            eq(scheduledEmails.id, id),
            eq(scheduledEmails.clinicId, clinicId),
          ),
        )
        .for('update')
        .limit(1);
      if (!email) throw new NotFoundException('Scheduled email not found');
      if (email.cancelledAt) {
        throw new ConflictException({
          statusCode: 409,
          code: 'already_cancelled',
          message: 'This email was already cancelled.',
        });
      }
      const stopped = await tx
        .update(notificationLog)
        .set({ status: 'cancelled', sendAfter: null })
        .where(
          and(
            eq(notificationLog.scheduledEmailId, id),
            eq(notificationLog.status, 'queued'),
          ),
        )
        .returning({ id: notificationLog.id });
      if (stopped.length === 0) {
        throw new ConflictException({
          statusCode: 409,
          code: 'already_sent',
          message: 'This email has already gone out.',
        });
      }
      await tx
        .update(scheduledEmails)
        .set({ cancelledAt: new Date(), cancelledBy: callerId })
        .where(eq(scheduledEmails.id, id));
      return { id, cancelled: stopped.length };
    });
  }

  /** Per email and SMS copy (not the app's), how many wait, went or failed. */
  private counts() {
    const sent = (status: string) =>
      sql<number>`count(*) filter (where ${notificationLog.channel} in ('email', 'sms') and ${notificationLog.status} = ${status})::int`;
    return {
      waiting: sent('queued'),
      sent: sql<number>`count(*) filter (where ${notificationLog.channel} in ('email', 'sms') and ${notificationLog.status} in ('sent', 'delivered'))::int`,
      failed: sent('failed'),
      emails: sql<number>`count(*) filter (where ${notificationLog.channel} = 'email')::int`,
      sms: sql<number>`count(*) filter (where ${notificationLog.channel} = 'sms')::int`,
      smsFailed: sql<number>`count(*) filter (where ${notificationLog.channel} = 'sms' and ${notificationLog.status} = 'failed')::int`,
    };
  }

  private withStatus<
    T extends {
      sendAt: Date;
      cancelledAt: Date | null;
      waiting: number;
    },
  >(row: T): T & { status: ScheduledEmailStatus } {
    const status: ScheduledEmailStatus = row.cancelledAt
      ? 'cancelled'
      : row.waiting === 0
        ? 'sent'
        : row.sendAt > new Date()
          ? 'scheduled'
          : 'sending';
    return { ...row, status };
  }
}
