import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  MAX_BLOCK_DAYS_AHEAD,
  type CreateScheduleBlockInput,
} from '@careconnect/validation';
import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  familyMembers,
  patients,
  practitionerClinic,
  scheduleBlocks,
} from '../../common/database/schema';

/** Appointments still taking up their time. */
const ACTIVE = ['booked', 'checked_in'] as const;

export interface BlockClash {
  appointmentId: string;
  scheduledStart: Date;
  patientName: string;
}

/**
 * One-off blocks in a doctor's diary at a branch ("OT — elective
 * C-section", a meeting). Availability leaves them out, so nothing new can
 * be booked in one. Appointments already booked in that time stay booked:
 * each block lists them, for the desk to move.
 */
@Injectable()
export class ScheduleBlocksService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** Blocks not yet over, soonest first, each with the bookings inside it. */
  async list(clinicId: string, practitionerId: string, now = new Date()) {
    await this.assertPractises(clinicId, practitionerId);
    const blocks = await this.db
      .select({
        id: scheduleBlocks.id,
        practitionerId: scheduleBlocks.practitionerId,
        startsAt: scheduleBlocks.startsAt,
        endsAt: scheduleBlocks.endsAt,
        reason: scheduleBlocks.reason,
      })
      .from(scheduleBlocks)
      .where(
        and(
          eq(scheduleBlocks.clinicId, clinicId),
          eq(scheduleBlocks.practitionerId, practitionerId),
          gt(scheduleBlocks.endsAt, now),
        ),
      )
      .orderBy(asc(scheduleBlocks.startsAt))
      .limit(100);
    return Promise.all(
      blocks.map(async (b) => ({
        ...b,
        clashes: await this.clashes(clinicId, practitionerId, b),
      })),
    );
  }

  async create(
    clinicId: string,
    callerId: string,
    input: CreateScheduleBlockInput,
    now = new Date(),
  ) {
    const practitionerId = input.practitionerId ?? callerId;
    await this.assertPractises(clinicId, practitionerId);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= now) {
      throw new BadRequestException({
        code: 'block_in_past',
        message: 'That time has already passed',
      });
    }
    if (
      startsAt.getTime() - now.getTime() >
      MAX_BLOCK_DAYS_AHEAD * 86_400_000
    ) {
      throw new BadRequestException({
        code: 'block_too_far',
        message: 'Blocks can be at most a year ahead',
      });
    }
    const [block] = await this.db
      .insert(scheduleBlocks)
      .values({
        practitionerId,
        clinicId,
        startsAt,
        endsAt,
        reason: input.reason,
        createdBy: callerId,
      })
      .returning({
        id: scheduleBlocks.id,
        practitionerId: scheduleBlocks.practitionerId,
        startsAt: scheduleBlocks.startsAt,
        endsAt: scheduleBlocks.endsAt,
        reason: scheduleBlocks.reason,
      });
    if (!block) throw new Error('Insert did not return the block');
    return {
      ...block,
      clashes: await this.clashes(clinicId, practitionerId, block),
    };
  }

  async remove(clinicId: string, blockId: string): Promise<void> {
    const [gone] = await this.db
      .delete(scheduleBlocks)
      .where(
        and(
          eq(scheduleBlocks.id, blockId),
          eq(scheduleBlocks.clinicId, clinicId),
        ),
      )
      .returning({ id: scheduleBlocks.id });
    if (!gone) throw new NotFoundException('No such block at this clinic');
  }

  private async clashes(
    clinicId: string,
    practitionerId: string,
    block: { startsAt: Date; endsAt: Date },
  ): Promise<BlockClash[]> {
    const rows = await this.db
      .select({
        appointmentId: appointments.id,
        scheduledStart: appointments.scheduledStart,
        patientName: patients.fullName,
        familyMemberName: familyMembers.fullName,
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
          eq(appointments.practitionerId, practitionerId),
          inArray(appointments.status, ACTIVE),
          lt(appointments.scheduledStart, block.endsAt),
          gt(appointments.scheduledEnd, block.startsAt),
        ),
      )
      .orderBy(asc(appointments.scheduledStart));
    return rows.map((r) => ({
      appointmentId: r.appointmentId,
      scheduledStart: r.scheduledStart,
      // The person being seen: the family member, when it's for one.
      patientName: r.familyMemberName ?? r.patientName ?? '',
    }));
  }

  /** The doctor must practise at this branch for their diary to be here. */
  private async assertPractises(clinicId: string, practitionerId: string) {
    const [row] = await this.db
      .select({ id: practitionerClinic.id })
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.clinicId, clinicId),
          eq(practitionerClinic.practitionerId, practitionerId),
        ),
      )
      .limit(1);
    if (!row) {
      throw new NotFoundException({
        code: 'not_practising_here',
        message: 'This doctor has no schedule at this clinic',
      });
    }
  }
}
