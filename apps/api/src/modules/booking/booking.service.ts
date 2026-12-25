import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AvailabilityQuery,
  CancelAppointmentInput,
  CreateAppointmentInput,
  JoinWaitlistInput,
  RescheduleAppointmentInput,
} from '@careconnect/validation';
import { staffPermissions, type VisitType } from '@careconnect/shared-types';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  NO_DOUBLE_BOOKING,
  violatesConstraint,
} from '../../common/database/db-errors';
import {
  appointments,
  clinicStaff,
  clinics,
  onlinePayments,
  practitionerClinic,
  practitionerLeave,
  practitioners,
  preVisitForms,
  scheduleBlocks,
  waitlistEntries,
  videoCalls,
  visitSummaries,
} from '../../common/database/schema';
import {
  AppointmentBookedEvent,
  AppointmentCancelledEvent,
  AppointmentRequestedEvent,
  AppointmentRescheduledEvent,
  EVENT_APPOINTMENT_BOOKED,
  EVENT_APPOINTMENT_CANCELLED,
  EVENT_APPOINTMENT_REQUESTED,
  EVENT_APPOINTMENT_RESCHEDULED,
  EVENT_VISITS_CANCELLED,
  EVENT_WAITLIST_OFFERED,
  VisitsCancelledEvent,
  WaitlistOfferedEvent,
} from '../notifications/events';
import { onlinePaymentsEnabled } from '../billing/online-gateway';
import { PatientsService } from '../patients/patients.service';
import {
  computeAvailableSlots,
  type DayAvailability,
  toClinicDateString,
  type WeeklyBreak,
  type WeeklyTimings,
} from './availability';
import { type OfferedVisitType, offeredVisitTypes } from './visit-types';

/**
 * Statuses that occupy a slot and therefore block new bookings. A request
 * waiting for the clinic to accept it holds its slot too, and so does a
 * visit waiting for its payment at booking, until payment_due_at.
 */
export const ACTIVE_APPOINTMENT_STATUSES = [
  'awaiting_payment',
  'requested',
  'booked',
  'checked_in',
] as const;

export function isActiveStatus(status: string): boolean {
  return (ACTIVE_APPOINTMENT_STATUSES as readonly string[]).includes(status);
}

/** How long a visit that's paid at booking holds its slot while the patient pays. */
export const PREPAY_HOLD_MS = 10 * 60_000;

/** cancellation_reason on a visit whose payment at booking never came. */
export const NOT_PAID_IN_TIME = 'Not paid in time';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Visits held for a payment at booking that didn't come in time: cancelled,
 * so their slots are free. Run before anything reads or takes slots (and
 * every 5 minutes by the no-show sweep). A payment that comes afterwards
 * is refunded (PatientBillsService.settle).
 */
export async function releaseLapsedHolds(
  db: Database | Transaction,
  where?: SQL,
): Promise<number> {
  const now = new Date();
  const released = await db
    .update(appointments)
    .set({
      status: 'cancelled',
      paymentDueAt: null,
      cancellationReason: NOT_PAID_IN_TIME,
      cancelledAt: now,
    })
    .where(
      and(
        eq(appointments.status, 'awaiting_payment'),
        lt(appointments.paymentDueAt, now),
        where,
      ),
    )
    .returning({ id: appointments.id });
  return released.length;
}
export type PracticeConfig = typeof practitionerClinic.$inferSelect;

export interface SlotParams {
  practitionerId: string;
  clinicId: string;
  scheduledStart: Date;
  visitType: VisitType;
  /** The appointment being moved, which must not block its own new time. */
  excludeAppointmentId?: string;
}

@Injectable()
export class BookingService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly patientsService: PatientsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly config: ConfigService,
  ) {}

  async getAvailability(query: AvailabilityQuery) {
    const practice = await this.getPracticeOrThrow(this.db, query);
    const visitType = query.visitType ?? 'in_clinic';
    const offered = await offeredVisitTypes(this.db, practice);
    if (!offered.some((o) => o.visitType === visitType)) {
      throw new BadRequestException({
        code: 'visit_type_not_offered',
        message: 'This doctor does not offer this visit type here',
      });
    }
    return this.computeAvailability(this.db, practice, query, visitType);
  }

  private async getPracticeOrThrow(
    db: Database | Transaction,
    where: { practitionerId: string; clinicId: string },
  ): Promise<PracticeConfig> {
    const [practice] = await db
      .select()
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.practitionerId, where.practitionerId),
          eq(practitionerClinic.clinicId, where.clinicId),
          eq(practitionerClinic.isActive, true),
        ),
      )
      .limit(1);
    if (!practice) {
      throw new NotFoundException(
        'This practitioner does not practise at this clinic',
      );
    }
    return practice;
  }

  /**
   * The open slots, as patients are offered them. Without a visit type,
   * every sitting counts (the clinic's day view).
   */
  async computeAvailability(
    db: Database | Transaction,
    practice: PracticeConfig,
    query: { fromDate: string; toDate: string },
    visitType: VisitType | undefined,
    excludeAppointmentId?: string,
  ): Promise<DayAvailability[]> {
    const fromStart = new Date(`${query.fromDate}T00:00:00+05:00`);
    const toEnd = new Date(`${query.toDate}T23:59:59+05:00`);

    const [busy, leave, blocks] = await Promise.all([
      db
        .select({
          scheduledStart: appointments.scheduledStart,
          scheduledEnd: appointments.scheduledEnd,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.practitionerId, practice.practitionerId),
            eq(appointments.clinicId, practice.clinicId),
            inArray(appointments.status, ACTIVE_APPOINTMENT_STATUSES),
            // A hold whose payment didn't come is free, released or not.
            or(
              ne(appointments.status, 'awaiting_payment'),
              gte(appointments.paymentDueAt, new Date()),
            ),
            gte(appointments.scheduledStart, fromStart),
            lte(appointments.scheduledStart, toEnd),
            excludeAppointmentId
              ? ne(appointments.id, excludeAppointmentId)
              : undefined,
          ),
        ),
      db
        .select({
          startsOn: practitionerLeave.startsOn,
          endsOn: practitionerLeave.endsOn,
        })
        .from(practitionerLeave)
        .where(
          and(
            eq(practitionerLeave.practitionerId, practice.practitionerId),
            // clinicId null = leave applies to all of this practitioner's clinics
            or(
              eq(practitionerLeave.clinicId, practice.clinicId),
              isNull(practitionerLeave.clinicId),
            ),
          ),
        ),
      db
        .select({
          startsAt: scheduleBlocks.startsAt,
          endsAt: scheduleBlocks.endsAt,
        })
        .from(scheduleBlocks)
        .where(
          and(
            eq(scheduleBlocks.practitionerId, practice.practitionerId),
            eq(scheduleBlocks.clinicId, practice.clinicId),
            lte(scheduleBlocks.startsAt, toEnd),
            gte(scheduleBlocks.endsAt, fromStart),
          ),
        ),
    ]);

    return computeAvailableSlots({
      timings: practice.timings as WeeklyTimings,
      slotLengthMinutes: practice.slotLengthMinutes,
      dailyPatientCap: practice.dailyPatientCap,
      fromDate: query.fromDate,
      toDate: query.toDate,
      busyRanges: busy.map((b) => ({
        start: b.scheduledStart,
        end: b.scheduledEnd,
      })),
      leaveRanges: leave,
      breaks: (practice.breaks as WeeklyBreak[] | null) ?? [],
      blockedRanges: blocks.map((b) => ({ start: b.startsAt, end: b.endsAt })),
      visitType,
    });
  }

  async createAppointment(callerId: string, input: CreateAppointmentInput) {
    if (input.subjectType === 'family_member') {
      await this.patientsService.assertFamilyMemberOwnedBy(
        callerId,
        input.familyMemberId!,
      );
    }

    const scheduledStart = new Date(input.scheduledStart);
    const visitType = input.visitType ?? 'in_clinic';
    const row = await this.withOpenSlot(
      {
        practitionerId: input.practitionerId,
        clinicId: input.clinicId,
        scheduledStart,
        visitType,
      },
      async (tx, scheduledEnd, fee, practice, offer) => {
        // The doctor wants this visit type paid as it's booked: it holds
        // the slot while the patient pays, and is booked (or requested)
        // once the money comes. Not when there's nothing to pay, or paying
        // in the app isn't set up.
        const prepay =
          offer.prepay && fee > 0 && onlinePaymentsEnabled(this.config);
        const [inserted] = await tx
          .insert(appointments)
          .values({
            patientId: callerId,
            subjectType: input.subjectType,
            familyMemberId:
              input.subjectType === 'family_member'
                ? input.familyMemberId
                : null,
            practitionerId: input.practitionerId,
            clinicId: input.clinicId,
            scheduledStart,
            scheduledEnd,
            visitType,
            fee: String(fee),
            visitAddress: visitType === 'home' ? input.visitAddress : null,
            // The doctor has the front desk accept app bookings first.
            status: prepay
              ? 'awaiting_payment'
              : practice.requiresApproval
                ? 'requested'
                : 'booked',
            paymentDueAt: prepay ? new Date(Date.now() + PREPAY_HOLD_MS) : null,
            reason: input.reason || null,
            bookedByUserId: callerId,
          })
          .returning();
        return inserted;
      },
    );
    if (!row) {
      throw new Error('Insert did not return the new appointment');
    }

    const appointment = {
      appointmentId: row.id,
      patientId: row.patientId,
      practitionerId: row.practitionerId,
      clinicId: row.clinicId,
      scheduledStart: row.scheduledStart,
    };
    // Nobody hears of it until it's paid (PrepaymentsService announces it).
    if (row.status === 'awaiting_payment') return row;
    // Awaited: Vercel can freeze the function once the response is sent.
    await (row.status === 'requested'
      ? this.eventEmitter.emitAsync(
          EVENT_APPOINTMENT_REQUESTED,
          new AppointmentRequestedEvent(appointment),
        )
      : this.eventEmitter.emitAsync(
          EVENT_APPOINTMENT_BOOKED,
          new AppointmentBookedEvent(appointment),
        ));
    return row;
  }

  async rescheduleAppointment(
    callerId: string,
    input: RescheduleAppointmentInput,
  ) {
    const appointment = await this.getAppointmentOrThrow(input.appointmentId);
    const isStaff = await this.assertCanManage(callerId, appointment);
    if (appointment.status !== 'booked') {
      throw this.wrongStatus('reschedule', appointment.status);
    }
    if (!isStaff) {
      await this.assertOutsideCancellationWindow(appointment);
    }

    const scheduledStart = new Date(input.scheduledStart);
    const previousStart = appointment.scheduledStart;
    const row = await this.withOpenSlot(
      {
        practitionerId: appointment.practitionerId,
        clinicId: appointment.clinicId,
        scheduledStart,
        visitType: appointment.visitType,
        excludeAppointmentId: appointment.id,
      },
      async (tx, scheduledEnd) => {
        const [updated] = await tx
          .update(appointments)
          .set({ scheduledStart, scheduledEnd })
          .where(
            and(
              eq(appointments.id, appointment.id),
              // Re-checked: it may have been cancelled since it was read.
              eq(appointments.status, 'booked'),
            ),
          )
          .returning();
        return updated;
      },
    );
    if (!row) {
      throw new ConflictException('This appointment can no longer be changed');
    }

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_RESCHEDULED,
      new AppointmentRescheduledEvent(
        {
          appointmentId: row.id,
          patientId: row.patientId,
          practitionerId: row.practitionerId,
          clinicId: row.clinicId,
          scheduledStart: row.scheduledStart,
        },
        previousStart,
      ),
    );
    // The old date just lost a booking — someone on the waitlist for it
    // may now be able to get in.
    await this.offerNextWaitlistSlot(
      row.practitionerId,
      row.clinicId,
      toClinicDateString(previousStart),
    );
    return row;
  }

  async cancelAppointment(callerId: string, input: CancelAppointmentInput) {
    const appointment = await this.getAppointmentOrThrow(input.appointmentId);
    const isStaff = await this.assertCanManage(callerId, appointment);
    if (!isActiveStatus(appointment.status)) {
      throw this.wrongStatus('cancel', appointment.status);
    }
    // A request the clinic hasn't confirmed, or a visit not paid for yet,
    // can be withdrawn any time.
    if (
      !isStaff &&
      appointment.status !== 'requested' &&
      appointment.status !== 'awaiting_payment'
    ) {
      await this.assertOutsideCancellationWindow(appointment);
    }

    const [row] = await this.db
      .update(appointments)
      .set({
        status: 'cancelled',
        paymentDueAt: null,
        cancellationReason: input.reason,
        cancelledByUserId: callerId,
        cancelledAt: new Date(),
      })
      .where(
        and(
          eq(appointments.id, appointment.id),
          // Re-checked: it may have changed since it was read.
          inArray(appointments.status, ACTIVE_APPOINTMENT_STATUSES),
        ),
      )
      .returning();
    if (!row) {
      throw new ConflictException('This appointment can no longer be changed');
    }

    // Paid for in the app: it goes back. Patients can only get here
    // outside the cancellation window (checked above).
    await this.eventEmitter.emitAsync(
      EVENT_VISITS_CANCELLED,
      new VisitsCancelledEvent(
        [row.id],
        callerId,
        isStaff ? 'staff' : 'patient',
      ),
    );
    // A hold nobody else heard of: no cancellation message either.
    if (appointment.status === 'awaiting_payment') return row;
    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_CANCELLED,
      new AppointmentCancelledEvent(
        {
          appointmentId: row.id,
          patientId: row.patientId,
          practitionerId: row.practitionerId,
          clinicId: row.clinicId,
          scheduledStart: row.scheduledStart,
        },
        isStaff,
      ),
    );
    await this.offerNextWaitlistSlot(
      row.practitionerId,
      row.clinicId,
      toClinicDateString(row.scheduledStart),
    );
    return row;
  }

  /**
   * Includes the practitioner's name/slug — the list needs to say who each
   * appointment is with, and a "leave a review" link needs the slug — and
   * the clinic's name and area, for where (the home screen's next visit).
   */
  async listMyAppointments(callerId: string) {
    await releaseLapsedHolds(this.db, eq(appointments.patientId, callerId));
    // What was paid for it in the app at booking, and whether it went back.
    const prepaid = <T>(column: string) =>
      sql<T | null>`(
        select ${sql.raw(`op.${column}`)} from ${onlinePayments} op
        where op.appointment_id = ${appointments.id} and op.status = 'approved'
        order by op.resolved_at desc limit 1)`;
    return this.db
      .select({
        id: appointments.id,
        patientId: appointments.patientId,
        subjectType: appointments.subjectType,
        familyMemberId: appointments.familyMemberId,
        practitionerId: appointments.practitionerId,
        practitionerFullName: practitioners.fullName,
        practitionerSlug: practitioners.slug,
        clinicId: appointments.clinicId,
        clinicName: clinics.name,
        clinicArea: clinics.area,
        clinicCity: clinics.city,
        scheduledStart: appointments.scheduledStart,
        scheduledEnd: appointments.scheduledEnd,
        status: appointments.status,
        reason: appointments.reason,
        cancellationReason: appointments.cancellationReason,
        visitType: appointments.visitType,
        fee: appointments.fee,
        visitAddress: appointments.visitAddress,
        /** Null until the patient sends the pre-visit form. */
        preVisitSentAt: preVisitForms.submittedAt,
        /** awaiting_payment: the slot is held until then. */
        paymentDueAt: appointments.paymentDueAt,
        prepaidAmount: prepaid<number>('amount').mapWith(Number),
        prepaidMethod: prepaid<string>('method'),
        prepaidRefund: prepaid<string>('refund_status'),
        /** The doctor sent this visit's summary: /patient/visits/:id. */
        summarySentAt: visitSummaries.sentAt,
        /** A video or audio visit whose call the doctor ended. */
        callEndedAt: videoCalls.endedAt,
      })
      .from(appointments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .leftJoin(preVisitForms, eq(preVisitForms.appointmentId, appointments.id))
      .leftJoin(
        visitSummaries,
        eq(visitSummaries.appointmentId, appointments.id),
      )
      .leftJoin(videoCalls, eq(videoCalls.appointmentId, appointments.id))
      .where(eq(appointments.patientId, callerId))
      .orderBy(desc(appointments.scheduledStart));
  }

  async joinWaitlist(callerId: string, input: JoinWaitlistInput) {
    if (input.subjectType === 'family_member') {
      await this.patientsService.assertFamilyMemberOwnedBy(
        callerId,
        input.familyMemberId!,
      );
    }

    const [row] = await this.db
      .insert(waitlistEntries)
      .values({
        patientId: callerId,
        subjectType: input.subjectType,
        familyMemberId:
          input.subjectType === 'family_member' ? input.familyMemberId : null,
        practitionerId: input.practitionerId,
        clinicId: input.clinicId,
        requestedDate: input.requestedDate,
        status: 'waiting',
      })
      .returning();
    return row;
  }

  /** Includes practitioner/clinic names — same reasoning as listMyAppointments. */
  listMyWaitlistEntries(callerId: string) {
    return this.db
      .select({
        id: waitlistEntries.id,
        subjectType: waitlistEntries.subjectType,
        familyMemberId: waitlistEntries.familyMemberId,
        practitionerId: waitlistEntries.practitionerId,
        practitionerFullName: practitioners.fullName,
        practitionerSlug: practitioners.slug,
        clinicId: waitlistEntries.clinicId,
        clinicName: clinics.name,
        requestedDate: waitlistEntries.requestedDate,
        status: waitlistEntries.status,
        createdAt: waitlistEntries.createdAt,
      })
      .from(waitlistEntries)
      .innerJoin(
        practitioners,
        eq(practitioners.id, waitlistEntries.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, waitlistEntries.clinicId))
      .where(eq(waitlistEntries.patientId, callerId))
      .orderBy(desc(waitlistEntries.createdAt));
  }

  /** Withdraws a waitlist entry — the patient booked elsewhere, or no longer wants it. */
  async leaveWaitlist(
    callerId: string,
    waitlistEntryId: string,
  ): Promise<void> {
    const [row] = await this.db
      .update(waitlistEntries)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(waitlistEntries.id, waitlistEntryId),
          eq(waitlistEntries.patientId, callerId),
          inArray(waitlistEntries.status, ['waiting', 'offered']),
        ),
      )
      .returning({ id: waitlistEntries.id });
    if (!row) {
      throw new NotFoundException('Waitlist entry not found');
    }
  }

  /**
   * Offers a just-freed date to the longest-waiting patient for it —
   * "notified when a slot frees up" per the product doc. This only offers
   * (marks the entry 'offered' and notifies); the patient still has to book
   * it themselves through the normal flow like anyone else. Doesn't hold
   * or reserve the slot — a real reservation window is future work.
   */
  async offerNextWaitlistSlot(
    practitionerId: string,
    clinicId: string,
    freedDate: string,
  ): Promise<void> {
    const [entry] = await this.db
      .select()
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.practitionerId, practitionerId),
          eq(waitlistEntries.clinicId, clinicId),
          eq(waitlistEntries.requestedDate, freedDate),
          eq(waitlistEntries.status, 'waiting'),
        ),
      )
      .orderBy(asc(waitlistEntries.createdAt))
      .limit(1);
    if (!entry) return;

    await this.db
      .update(waitlistEntries)
      .set({ status: 'offered' })
      .where(eq(waitlistEntries.id, entry.id));

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_WAITLIST_OFFERED,
      new WaitlistOfferedEvent(
        entry.id,
        entry.patientId,
        practitionerId,
        clinicId,
        freedDate,
      ),
    );
  }

  private async getAppointmentOrThrow(appointmentId: string) {
    const [row] = await this.db
      .select()
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('Appointment not found');
    }
    return row;
  }

  private wrongStatus(
    action: 'cancel' | 'reschedule',
    status: string,
  ): ConflictException {
    return new ConflictException(
      `Cannot ${action} an appointment with status "${status}"`,
    );
  }

  /**
   * The clinic's cancellation window applies to patients only — clinic staff
   * can act any time (e.g. doctor emergency). It covers rescheduling too:
   * otherwise moving a visit out and then cancelling it would get around it.
   * See product doc 3.2 and practitioner_clinic.cancellation_window_hours.
   */
  private async assertOutsideCancellationWindow(appointment: {
    practitionerId: string;
    clinicId: string;
    scheduledStart: Date;
  }): Promise<void> {
    const [pc] = await this.db
      .select({
        cancellationWindowHours: practitionerClinic.cancellationWindowHours,
      })
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.practitionerId, appointment.practitionerId),
          eq(practitionerClinic.clinicId, appointment.clinicId),
        ),
      )
      .limit(1);

    const hoursUntil =
      (appointment.scheduledStart.getTime() - Date.now()) / (60 * 60 * 1000);
    if (pc && hoursUntil < pc.cancellationWindowHours) {
      throw new ForbiddenException(
        `This appointment can no longer be changed — it is within the clinic's ${pc.cancellationWindowHours}-hour cancellation window`,
      );
    }
  }

  /**
   * Returns true if the caller is authorized as clinic staff (as opposed to
   * the owning patient). Booking routes name no clinic, so ClinicRoleGuard
   * never runs for them and this is the only check: staff at the
   * appointment's branch who hold manageSchedule ("book, reschedule, check
   * in") and haven't had it revoked.
   */
  private async assertCanManage(
    callerId: string,
    appointment: { patientId: string; clinicId: string },
  ): Promise<boolean> {
    if (appointment.patientId === callerId) {
      return false;
    }
    const [staff] = await this.db
      .select({
        role: clinicStaff.role,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, appointment.clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    const allowed =
      staff &&
      staffPermissions(staff.role, staff.revokedPermissions).includes(
        'manageSchedule',
      );
    if (!allowed) {
      throw new ForbiddenException(
        'You do not have access to this appointment',
      );
    }
    return true;
  }

  /**
   * Runs `write` only if the slot is one availability would offer right now.
   * The check and the write share a transaction holding a lock on this
   * practitioner at this clinic, so two simultaneous requests can't both see
   * the same slot (or the last place under the daily cap) as free.
   *
   * Everything in here must use `tx`: the pool has a single connection (see
   * DatabaseModule), so a query on `this.db` would wait on itself forever.
   *
   * The database has the last word: appointments_no_double_booking refuses
   * an overlapping active appointment however it was written, and that
   * refusal reads as the same 409 as a slot found taken here.
   *
   * Also used by staff booking (ClinicScheduleService).
   */
  withOpenSlot<T>(
    params: SlotParams,
    write: (
      tx: Transaction,
      scheduledEnd: Date,
      fee: number,
      practice: PracticeConfig,
      offer: OfferedVisitType,
    ) => Promise<T>,
  ): Promise<T> {
    const lockKey = `${params.practitionerId}:${params.clinicId}`;
    const date = toClinicDateString(params.scheduledStart);
    const start = params.scheduledStart.toISOString();

    const run = this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );
      const practice = await this.getPracticeOrThrow(tx, params);
      // Holds whose payment never came give their slots back first.
      await releaseLapsedHolds(
        tx,
        and(
          eq(appointments.practitionerId, params.practitionerId),
          eq(appointments.clinicId, params.clinicId),
        ),
      );
      const offer = (await offeredVisitTypes(tx, practice)).find(
        (o) => o.visitType === params.visitType,
      );
      if (!offer) {
        throw new BadRequestException({
          code: 'visit_type_not_offered',
          message: 'This doctor does not offer this visit type here',
        });
      }
      const [day] = await this.computeAvailability(
        tx,
        practice,
        { fromDate: date, toDate: date },
        params.visitType,
        params.excludeAppointmentId,
      );
      const slot = day?.slots.find((s) => s.start === start);
      if (!slot) {
        throw new ConflictException('This slot is not available');
      }
      return write(tx, new Date(slot.end), offer.fee, practice, offer);
    });
    return run.catch((err: unknown) => {
      if (violatesConstraint(err, NO_DOUBLE_BOOKING)) {
        throw new ConflictException('This slot is not available');
      }
      throw err;
    });
  }
}
