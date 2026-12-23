import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  DeclineAppointmentRequestInput,
  StaffCreateAppointmentInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinicStaff,
  familyMembers,
  patientAssignments,
  patients,
  practicePatientBranches,
  practicePatients,
  practitionerClinic,
  practitionerLeave,
  practitioners,
  scheduleBlocks,
} from '../../common/database/schema';
import {
  AppointmentBookedEvent,
  AppointmentNoShowEvent,
  AppointmentRequestDeclinedEvent,
  EVENT_APPOINTMENT_BOOKED,
  EVENT_APPOINTMENT_NO_SHOW,
  EVENT_APPOINTMENT_REQUEST_DECLINED,
  EVENT_VISITS_CANCELLED,
  type NoShowMessage,
  VisitsCancelledEvent,
} from '../notifications/events';
import {
  clinicDateTime,
  DAY_MS,
  isOnLeave,
  toClinicDateString,
  weekdayKeyOf,
  type WeeklyBreak,
  type WeeklyTimings,
} from './availability';
import { BookingService } from './booking.service';
import { offeredVisitTypes } from './visit-types';

/** Who an appointment is for: the account holder, or one of their family members. */
const subjectName = sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`;
const subjectMrn = sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`;
const subjectDob = sql<
  string | null
>`case when ${appointments.familyMemberId} is null then ${patients.dob} else ${familyMembers.dob} end`;
const subjectGender = sql<
  string | null
>`case when ${appointments.familyMemberId} is null then ${patients.gender} else ${familyMembers.gender} end`;

const personKey = (p: { patientId: string; familyMemberId: string | null }) =>
  `${p.patientId}:${p.familyMemberId ?? ''}`;

/**
 * The clinic side of booking — the plan's Schedule screen: a day per
 * doctor at the branch, staff booking a patient in, and the patients' own
 * booking requests waiting to be accepted. Moving and cancelling go
 * through BookingService, which already lets staff do both.
 */
@Injectable()
export class ClinicScheduleService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly booking: BookingService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * One day at the branch: each doctor practising here (the caller first,
   * then by name) with their hours, whether they're on leave and the
   * slots still open, and every appointment that isn't cancelled.
   *
   * A junior doctor sees only their assigned patients by name; anyone
   * else's visit is still there, as busy time with no patient details,
   * so the free time shown is real.
   */
  async getDay(clinicId: string, callerId: string, date: string) {
    const dayStart = clinicDateTime(date, '00:00');
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);

    const [doctors, rows, assigned] = await Promise.all([
      this.db
        .select({
          practice: practitionerClinic,
          fullName: practitioners.fullName,
          practitionerType: practitioners.practitionerType,
        })
        .from(practitionerClinic)
        .innerJoin(
          practitioners,
          eq(practitioners.id, practitionerClinic.practitionerId),
        )
        .where(
          and(
            eq(practitionerClinic.clinicId, clinicId),
            eq(practitionerClinic.isActive, true),
          ),
        )
        .orderBy(asc(practitioners.fullName)),
      this.db
        .select({
          id: appointments.id,
          practitionerId: appointments.practitionerId,
          patientId: appointments.patientId,
          familyMemberId: appointments.familyMemberId,
          patientFullName: subjectName,
          mrn: subjectMrn,
          dob: subjectDob,
          gender: subjectGender,
          scheduledStart: appointments.scheduledStart,
          scheduledEnd: appointments.scheduledEnd,
          status: appointments.status,
          reason: appointments.reason,
        })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .leftJoin(
          familyMembers,
          eq(familyMembers.id, appointments.familyMemberId),
        )
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            gte(appointments.scheduledStart, dayStart),
            lt(appointments.scheduledStart, dayEnd),
            ne(appointments.status, 'cancelled'),
          ),
        )
        .orderBy(asc(appointments.scheduledStart)),
      this.assignedPeople(clinicId, callerId),
    ]);

    const leave =
      doctors.length === 0
        ? []
        : await this.db
            .select({
              practitionerId: practitionerLeave.practitionerId,
              startsOn: practitionerLeave.startsOn,
              endsOn: practitionerLeave.endsOn,
            })
            .from(practitionerLeave)
            .where(
              and(
                inArray(
                  practitionerLeave.practitionerId,
                  doctors.map((d) => d.practice.practitionerId),
                ),
                or(
                  eq(practitionerLeave.clinicId, clinicId),
                  isNull(practitionerLeave.clinicId),
                ),
                sql`${practitionerLeave.startsOn} <= ${date}`,
                sql`${practitionerLeave.endsOn} >= ${date}`,
              ),
            );

    const blocks =
      doctors.length === 0
        ? []
        : await this.db
            .select({
              practitionerId: scheduleBlocks.practitionerId,
              startsAt: scheduleBlocks.startsAt,
              endsAt: scheduleBlocks.endsAt,
              reason: scheduleBlocks.reason,
            })
            .from(scheduleBlocks)
            .where(
              and(
                eq(scheduleBlocks.clinicId, clinicId),
                lt(scheduleBlocks.startsAt, dayEnd),
                gt(scheduleBlocks.endsAt, dayStart),
              ),
            );

    const weekday = weekdayKeyOf(date);
    // The same open slots patients are offered (breaks and one-off blocks
    // included), for any visit type.
    const open = await Promise.all(
      doctors.map((d) =>
        this.booking.computeAvailability(
          this.db,
          d.practice,
          { fromDate: date, toDate: date },
          undefined,
        ),
      ),
    );
    const visitTypes = await Promise.all(
      doctors.map((d) => offeredVisitTypes(this.db, d.practice)),
    );
    return {
      date,
      doctors: doctors
        .map(({ practice, fullName, practitionerType }, i) => {
          const timings = practice.timings as WeeklyTimings;
          const ownLeave = leave.filter(
            (l) => l.practitionerId === practice.practitionerId,
          );
          return {
            practitionerId: practice.practitionerId,
            fullName,
            practitionerType,
            isYou: practice.practitionerId === callerId,
            hours: timings[weekday] ?? [],
            onLeave: isOnLeave(date, ownLeave),
            slotLengthMinutes: practice.slotLengthMinutes,
            requiresApproval: practice.requiresApproval,
            openSlots: open[i]?.[0]?.slots ?? [],
            visitTypes: visitTypes[i]!.map((v) => v.visitType),
            // Shown on the day view; computeAvailability already keeps
            // them out of openSlots.
            breaks: (
              (practice.breaks as Array<
                WeeklyBreak & { label?: string }
              > | null) ?? []
            )
              .filter((b) => b.days.includes(weekday))
              .map((b) => ({
                label: b.label ?? '',
                start: b.start,
                end: b.end,
              })),
            blocks: blocks
              .filter((b) => b.practitionerId === practice.practitionerId)
              .map(({ startsAt, endsAt, reason }) => ({
                startsAt,
                endsAt,
                reason,
              })),
          };
        })
        .sort((a, b) => Number(b.isYou) - Number(a.isYou)),
      appointments: rows.map((r) => {
        const visible = !assigned || assigned.has(personKey(r));
        return visible
          ? { ...r, hidden: false }
          : {
              ...r,
              patientId: null,
              familyMemberId: null,
              patientFullName: null,
              mrn: null,
              dob: null,
              gender: null,
              reason: null,
              hidden: true,
            };
      }),
    };
  }

  /**
   * Staff booking someone the branch already knows (registered here, or
   * seen here before) — the patient search only finds those. Confirmed
   * straight away; the patient is sent the usual confirmation.
   */
  async createAppointment(
    clinicId: string,
    callerId: string,
    input: StaffCreateAppointmentInput,
  ) {
    const person = {
      patientId: input.patientId,
      familyMemberId: input.familyMemberId ?? null,
    };
    if (!(await this.knownHere(clinicId, person))) {
      throw new NotFoundException('Patient not found at this clinic');
    }
    const assigned = await this.assignedPeople(clinicId, callerId);
    if (assigned && !assigned.has(personKey(person))) {
      throw new ForbiddenException('This patient is not assigned to you');
    }

    const scheduledStart = new Date(input.scheduledStart);
    const visitType = input.visitType ?? 'in_clinic';
    const row = await this.booking.withOpenSlot(
      {
        practitionerId: input.practitionerId,
        clinicId,
        scheduledStart,
        visitType,
      },
      async (tx, scheduledEnd, fee) => {
        const [inserted] = await tx
          .insert(appointments)
          .values({
            patientId: person.patientId,
            subjectType: person.familyMemberId ? 'family_member' : 'self',
            familyMemberId: person.familyMemberId,
            practitionerId: input.practitionerId,
            clinicId,
            scheduledStart,
            scheduledEnd,
            visitType,
            fee: String(fee),
            status: 'booked',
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

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_BOOKED,
      new AppointmentBookedEvent(this.eventBase(row)),
    );
    return row;
  }

  /**
   * The desk marking a booking whose time has come as a no-show, without
   * waiting for NoShowService's sweep. The patient is asked to book again;
   * `message` says how that went, so the desk knows when to ring instead.
   */
  async markNoShow(clinicId: string, callerId: string, appointmentId: string) {
    const [visit] = await this.db
      .select({
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        scheduledStart: appointments.scheduledStart,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinicId),
        ),
      )
      .limit(1);
    if (!visit) {
      throw new NotFoundException('Appointment not found');
    }
    const assigned = await this.assignedPeople(clinicId, callerId);
    if (assigned && !assigned.has(personKey(visit))) {
      throw new ForbiddenException('This patient is not assigned to you');
    }

    // All in the update: the patient may be checking in at the next desk,
    // or moving the visit, right now.
    const [row] = await this.db
      .update(appointments)
      .set({ status: 'no_show' })
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinicId),
          eq(appointments.status, 'booked'),
          lt(appointments.scheduledStart, new Date()),
        ),
      )
      .returning();
    if (!row) {
      throw new ConflictException(
        'Only a booking whose time has passed, and who has not arrived, can be a no-show',
      );
    }

    // Awaited: Vercel can freeze the function once the response is sent.
    const [message] = (await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_NO_SHOW,
      new AppointmentNoShowEvent(this.eventBase(row)),
    )) as Array<NoShowMessage | undefined>;
    return { id: row.id, status: row.status, message: message ?? 'none' };
  }

  /** Patients' booking requests still waiting, soonest first. Ones whose time has passed are left to the evening job to close. */
  listRequests(clinicId: string) {
    return this.db
      .select({
        id: appointments.id,
        practitionerId: appointments.practitionerId,
        practitionerFullName: practitioners.fullName,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        patientFullName: subjectName,
        mrn: subjectMrn,
        scheduledStart: appointments.scheduledStart,
        scheduledEnd: appointments.scheduledEnd,
        reason: appointments.reason,
        createdAt: appointments.createdAt,
      })
      .from(appointments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          eq(appointments.status, 'requested'),
          gt(appointments.scheduledStart, new Date()),
        ),
      )
      .orderBy(asc(appointments.scheduledStart));
  }

  /** Confirms a request; the patient gets the usual booking confirmation. */
  async acceptRequest(clinicId: string, appointmentId: string) {
    const [row] = await this.db
      .update(appointments)
      .set({ status: 'booked' })
      .where(
        and(
          this.requestAt(clinicId, appointmentId),
          gt(appointments.scheduledStart, new Date()),
        ),
      )
      .returning();
    if (!row) {
      throw await this.requestGone(clinicId, appointmentId);
    }

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_BOOKED,
      new AppointmentBookedEvent(this.eventBase(row)),
    );
    return row;
  }

  /** Turns a request down: the slot is freed and the patient told why, if a reason is given. */
  async declineRequest(
    clinicId: string,
    callerId: string,
    appointmentId: string,
    input: DeclineAppointmentRequestInput,
  ) {
    const reason = input.reason || null;
    const [row] = await this.db
      .update(appointments)
      .set({
        status: 'cancelled',
        cancellationReason: reason,
        cancelledByUserId: callerId,
        cancelledAt: new Date(),
      })
      .where(this.requestAt(clinicId, appointmentId))
      .returning();
    if (!row) {
      throw await this.requestGone(clinicId, appointmentId);
    }

    // Paid at booking: declined, so it goes back.
    await this.eventEmitter.emitAsync(
      EVENT_VISITS_CANCELLED,
      new VisitsCancelledEvent([row.id], callerId, 'staff'),
    );
    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_APPOINTMENT_REQUEST_DECLINED,
      new AppointmentRequestDeclinedEvent(this.eventBase(row), reason),
    );
    await this.booking.offerNextWaitlistSlot(
      row.practitionerId,
      row.clinicId,
      toClinicDateString(row.scheduledStart),
    );
    return row;
  }

  private requestAt(clinicId: string, appointmentId: string): SQL {
    return and(
      eq(appointments.id, appointmentId),
      eq(appointments.clinicId, clinicId),
      eq(appointments.status, 'requested'),
    )!;
  }

  /** Why a request couldn't be accepted or declined: not this branch's, or already dealt with. */
  private async requestGone(clinicId: string, appointmentId: string) {
    const [row] = await this.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.clinicId, clinicId),
        ),
      )
      .limit(1);
    if (!row) {
      return new NotFoundException('Appointment not found');
    }
    return new ConflictException(
      row.status === 'requested'
        ? 'This request is for a time that has already passed'
        : 'This request has already been dealt with',
    );
  }

  /** Registered at this branch, or has had an appointment here. */
  private async knownHere(
    clinicId: string,
    person: { patientId: string; familyMemberId: string | null },
  ): Promise<boolean> {
    const samePerson = <
      T extends typeof practicePatients | typeof appointments,
    >(
      table: T,
    ) =>
      and(
        eq(table.patientId, person.patientId),
        person.familyMemberId
          ? eq(table.familyMemberId, person.familyMemberId)
          : isNull(table.familyMemberId),
      );
    const [registered, seen] = await Promise.all([
      this.db
        .select({ id: practicePatients.id })
        .from(practicePatients)
        .innerJoin(
          practicePatientBranches,
          eq(practicePatientBranches.practicePatientId, practicePatients.id),
        )
        .where(
          and(
            eq(practicePatientBranches.clinicId, clinicId),
            samePerson(practicePatients),
          ),
        )
        .limit(1),
      this.db
        .select({ id: appointments.id })
        .from(appointments)
        .where(
          and(eq(appointments.clinicId, clinicId), samePerson(appointments)),
        )
        .limit(1),
    ]);
    return registered.length > 0 || seen.length > 0;
  }

  /**
   * For a junior doctor, the people assigned to them here (as personKey);
   * null for anyone else, who isn't limited.
   */
  private async assignedPeople(
    clinicId: string,
    callerId: string,
  ): Promise<Set<string> | null> {
    const [junior] = await this.db
      .select({ id: clinicStaff.id })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.role, 'junior_doctor'),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (!junior) {
      return null;
    }
    const rows = await this.db
      .select({
        patientId: patientAssignments.patientId,
        familyMemberId: patientAssignments.familyMemberId,
      })
      .from(patientAssignments)
      .where(
        and(
          eq(patientAssignments.clinicId, clinicId),
          eq(patientAssignments.juniorDoctorUserId, callerId),
        ),
      );
    return new Set(rows.map(personKey));
  }

  private eventBase(row: typeof appointments.$inferSelect) {
    return {
      appointmentId: row.id,
      patientId: row.patientId,
      practitionerId: row.practitionerId,
      clinicId: row.clinicId,
      scheduledStart: row.scheduledStart,
    };
  }
}
