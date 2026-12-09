import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { DoctorStatus } from '@careconnect/shared-types';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  branchTvLinks,
  clinics,
  practitionerClinic,
  practitioners,
} from '../../common/database/schema';
import { formatVisitToken } from './clinic.service';
import { clinicToday, effectiveDoctorStatus } from './doctor-status.service';

/** How many upcoming tokens the TV lists per doctor. */
const NEXT_TOKENS = 4;

export interface WaitingRoomDoctor {
  id: string;
  name: string;
  status: DoctorStatus;
  minutes: number | null;
  since: Date | null;
  /** Tokens of the patients with the doctor now (usually one). */
  nowSeeing: string[];
  /** The next few tokens, in the order they'll be called. */
  next: string[];
  /** Everyone checked in and not yet called, `next` included. */
  waiting: number;
}

export interface WaitingRoom {
  clinicName: string;
  /** The server's clock: a TV's own is often wrong. */
  now: Date;
  doctors: WaitingRoomDoctor[];
}

/**
 * The waiting-room TV (0046_waiting_room_tv.sql): opened with a private
 * link, not a sign-in, on a screen everyone can see. So it gives out
 * tokens, doctors and their status, and nothing about a patient: no name,
 * no reason, not even which tokens are urgent.
 */
@Injectable()
export class WaitingRoomService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** The branch's link key, made the first time someone asks for it. */
  async link(clinicId: string): Promise<{ key: string }> {
    await this.db
      .insert(branchTvLinks)
      .values({ clinicId })
      .onConflictDoNothing();
    const [row] = await this.db
      .select({ key: branchTvLinks.accessKey })
      .from(branchTvLinks)
      .where(eq(branchTvLinks.clinicId, clinicId))
      .limit(1);
    return { key: row!.key };
  }

  /** A new link; a TV on the old one stops showing the queue. */
  async replaceLink(clinicId: string): Promise<{ key: string }> {
    const fresh = { accessKey: crypto.randomUUID(), createdAt: new Date() };
    await this.db
      .insert(branchTvLinks)
      .values({ clinicId, ...fresh })
      .onConflictDoUpdate({ target: branchTvLinks.clinicId, set: fresh });
    return { key: fresh.accessKey };
  }

  async show(key: string): Promise<WaitingRoom> {
    const [branch] = await this.db
      .select({ id: clinics.id, name: clinics.name })
      .from(branchTvLinks)
      .innerJoin(clinics, eq(clinics.id, branchTvLinks.clinicId))
      .where(eq(branchTvLinks.accessKey, key))
      .limit(1);
    if (!branch) throw new NotFoundException('This TV link no longer works');

    const now = new Date();
    const [todayStart, todayEnd] = clinicToday(now);
    const [doctors, visits] = await Promise.all([
      this.db
        .select({
          id: practitionerClinic.practitionerId,
          name: practitioners.fullName,
          tokenPrefix: practitionerClinic.tokenPrefix,
          status: practitionerClinic.status,
          statusMinutes: practitionerClinic.statusMinutes,
          statusChangedAt: practitionerClinic.statusChangedAt,
        })
        .from(practitionerClinic)
        .innerJoin(
          practitioners,
          eq(practitioners.id, practitionerClinic.practitionerId),
        )
        .where(
          and(
            eq(practitionerClinic.clinicId, branch.id),
            eq(practitionerClinic.isActive, true),
          ),
        )
        .orderBy(asc(practitioners.fullName)),
      this.db
        .select({
          practitionerId: appointments.practitionerId,
          status: appointments.status,
          stage: appointments.visitStage,
          tokenNumber: appointments.tokenNumber,
          triageFlags: appointments.triageFlags,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.clinicId, branch.id),
            gte(appointments.scheduledStart, todayStart),
            lt(appointments.scheduledStart, todayEnd),
            inArray(appointments.status, ['booked', 'checked_in', 'completed']),
          ),
        )
        .orderBy(asc(appointments.tokenNumber)),
    ]);

    return {
      clinicName: branch.name,
      now,
      doctors: doctors.flatMap((doctor) => {
        const today = visits.filter((v) => v.practitionerId === doctor.id);
        const current = effectiveDoctorStatus(doctor, now);
        // Not in today: nobody booked, and nothing said about them.
        if (today.length === 0 && current.status === 'available') return [];

        const inClinic = today.filter(
          (v) => v.status === 'checked_in' && v.tokenNumber !== null,
        );
        const token = (v: { tokenNumber: number | null }) =>
          formatVisitToken(doctor.tokenPrefix, v.tokenNumber)!;
        // The token slip's order (ClinicService.tokenSlip): urgent patients
        // first, then by token, which the query already sorted by.
        const queue = inClinic.filter(
          (v) =>
            v.stage === 'waiting' ||
            v.stage === 'vitals' ||
            v.stage === 'ready',
        );
        const inOrder = [
          ...queue.filter((v) => v.triageFlags.length > 0),
          ...queue.filter((v) => v.triageFlags.length === 0),
        ];
        return [
          {
            id: doctor.id,
            name: doctor.name,
            ...current,
            nowSeeing: inClinic
              .filter((v) => v.stage === 'with_doctor')
              .map(token),
            next: inOrder.slice(0, NEXT_TOKENS).map(token),
            waiting: queue.length,
          },
        ];
      }),
    };
  }
}
