import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  PRACTITIONER_STAFF_ROLES,
  type PatientAcuity,
  type PatientStatus,
} from '@careconnect/shared-types';
import type { VitalTargets } from '@careconnect/validation';
import { and, eq, inArray, isNull, max } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinics,
  clinicStaff,
  practicePatients,
  practitioners,
} from '../../common/database/schema';
import { PatientMergeService } from './patient-merge.service';

/** A patient, or one of their family members: who a visit is for. */
export interface Subject {
  patientId: string;
  familyMemberId: string | null;
}

export interface PatientCare {
  acuity: PatientAcuity | null;
  status: PatientStatus;
  primaryDoctorId: string | null;
  primaryDoctorName: string | null;
  dischargedAt: Date | null;
}

const keyOf = (s: Subject) => `${s.patientId}:${s.familyMemberId ?? ''}`;

/** Visits that happened: what the analytics and reviews count as a visit. */
const VISITED = ['checked_in', 'completed'] as const;

/**
 * A practice's own view of its patients: acuity, primary doctor and
 * status. Kept per organisation (practice_patients), so every branch of a
 * practice sees the same. Status isn't stored: new until the first visit
 * at any of its branches, then current; discharged from dischargedAt
 * until they visit again.
 */
@Injectable()
export class PatientCareService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly merges: PatientMergeService,
  ) {}

  async organisationOf(clinicId: string): Promise<string> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) {
      throw new NotFoundException('Clinic not found');
    }
    return branch.organisationId;
  }

  /** Each subject's care at the practice this branch belongs to, by `patientId:familyMemberId`. */
  async careFor(
    clinicId: string,
    subjects: Subject[],
  ): Promise<Map<string, PatientCare>> {
    const result = new Map<string, PatientCare>();
    if (subjects.length === 0) return result;
    const organisationId = await this.organisationOf(clinicId);
    // A kept record's visits include those of the records merged into it.
    const { mergedHere } = await this.merges.resolver(organisationId);
    const withMerged = (s: Subject) => [
      s,
      ...(mergedHere.get(keyOf(s)) ?? []).map((m) => m.merged),
    ];
    const patientIds = [
      ...new Set(subjects.flatMap(withMerged).map((s) => s.patientId)),
    ];

    const [records, visits] = await Promise.all([
      this.db
        .select({
          patientId: practicePatients.patientId,
          familyMemberId: practicePatients.familyMemberId,
          acuity: practicePatients.acuity,
          primaryDoctorId: practicePatients.primaryDoctorId,
          primaryDoctorName: practitioners.fullName,
          dischargedAt: practicePatients.dischargedAt,
        })
        .from(practicePatients)
        .leftJoin(
          practitioners,
          eq(practitioners.id, practicePatients.primaryDoctorId),
        )
        .where(
          and(
            eq(practicePatients.organisationId, organisationId),
            inArray(practicePatients.patientId, patientIds),
          ),
        ),
      this.db
        .select({
          patientId: appointments.patientId,
          familyMemberId: appointments.familyMemberId,
          lastVisit: max(appointments.scheduledStart),
        })
        .from(appointments)
        .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
        .where(
          and(
            eq(clinics.organisationId, organisationId),
            inArray(appointments.patientId, patientIds),
            inArray(appointments.status, [...VISITED]),
          ),
        )
        .groupBy(appointments.patientId, appointments.familyMemberId),
    ]);

    const recordByKey = new Map(records.map((r) => [keyOf(r), r]));
    const lastVisitByKey = new Map(visits.map((v) => [keyOf(v), v.lastVisit]));
    for (const subject of subjects) {
      const key = keyOf(subject);
      const record = recordByKey.get(key);
      const lastVisit =
        withMerged(subject)
          .map((s) => lastVisitByKey.get(keyOf(s)) ?? null)
          .filter((d): d is Date => d !== null)
          .sort((x, y) => y.getTime() - x.getTime())[0] ?? null;
      const dischargedAt = record?.dischargedAt ?? null;
      const status: PatientStatus =
        dischargedAt && !(lastVisit && lastVisit > dischargedAt)
          ? 'discharged'
          : lastVisit
            ? 'current'
            : 'new';
      result.set(key, {
        acuity: record?.acuity ?? null,
        status,
        primaryDoctorId: record?.primaryDoctorId ?? null,
        primaryDoctorName: record?.primaryDoctorName ?? null,
        dischargedAt,
      });
    }
    return result;
  }

  async careOf(clinicId: string, subject: Subject): Promise<PatientCare> {
    return (await this.careFor(clinicId, [subject])).get(keyOf(subject))!;
  }

  /**
   * Who can be a primary doctor here: the practice's doctors (owner, doctor,
   * junior doctor) active at any of its branches.
   */
  async primaryDoctors(clinicId: string) {
    const organisationId = await this.organisationOf(clinicId);
    return this.db
      .selectDistinct({
        id: practitioners.id,
        fullName: practitioners.fullName,
      })
      .from(clinicStaff)
      .innerJoin(clinics, eq(clinics.id, clinicStaff.clinicId))
      .innerJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(
          eq(clinics.organisationId, organisationId),
          eq(clinicStaff.status, 'active'),
          inArray(clinicStaff.role, [...PRACTITIONER_STAFF_ROLES]),
        ),
      )
      .orderBy(practitioners.fullName);
  }

  /** Saves the practice's care details for one subject. */
  async save(
    clinicId: string,
    subject: Subject,
    userId: string,
    values: {
      acuity: PatientAcuity | null;
      primaryDoctorId: string | null;
      discharged: boolean;
    },
  ): Promise<void> {
    const organisationId = await this.organisationOf(clinicId);
    if (
      values.primaryDoctorId &&
      !(await this.primaryDoctors(clinicId)).some(
        (d) => d.id === values.primaryDoctorId,
      )
    ) {
      throw new NotFoundException('That doctor does not work at this practice');
    }
    const current = await this.careOf(clinicId, subject);
    // Discharging keeps the first discharge time; re-admitting clears it.
    const dischargedAt = values.discharged
      ? current.status === 'discharged'
        ? current.dischargedAt
        : new Date()
      : null;
    const set = {
      acuity: values.acuity,
      primaryDoctorId: values.primaryDoctorId,
      dischargedAt,
      updatedBy: userId,
      updatedAt: new Date(),
    };
    const [updated] = await this.db
      .update(practicePatients)
      .set(set)
      .where(
        and(
          eq(practicePatients.organisationId, organisationId),
          eq(practicePatients.patientId, subject.patientId),
          subject.familyMemberId
            ? eq(practicePatients.familyMemberId, subject.familyMemberId)
            : isNull(practicePatients.familyMemberId),
        ),
      )
      .returning({ id: practicePatients.id });
    if (!updated) {
      await this.db
        .insert(practicePatients)
        .values({ organisationId, ...subject, ...set })
        .onConflictDoUpdate({
          target: [
            practicePatients.organisationId,
            practicePatients.patientId,
            practicePatients.familyMemberId,
          ],
          set,
        });
    }
  }

  /** The patient's own target ranges at this practice ({} if none). */
  async targetsOf(clinicId: string, subject: Subject): Promise<VitalTargets> {
    const organisationId = await this.organisationOf(clinicId);
    const [row] = await this.db
      .select({ targets: practicePatients.vitalTargets })
      .from(practicePatients)
      .where(this.isRecord(organisationId, subject))
      .limit(1);
    return row?.targets ?? {};
  }

  async saveTargets(
    clinicId: string,
    subject: Subject,
    userId: string,
    targets: VitalTargets,
  ): Promise<void> {
    const organisationId = await this.organisationOf(clinicId);
    const set = {
      vitalTargets: Object.keys(targets).length > 0 ? targets : null,
      updatedBy: userId,
      updatedAt: new Date(),
    };
    const [updated] = await this.db
      .update(practicePatients)
      .set(set)
      .where(this.isRecord(organisationId, subject))
      .returning({ id: practicePatients.id });
    if (!updated) {
      await this.db
        .insert(practicePatients)
        .values({ organisationId, ...subject, ...set })
        .onConflictDoUpdate({
          target: [
            practicePatients.organisationId,
            practicePatients.patientId,
            practicePatients.familyMemberId,
          ],
          set,
        });
    }
  }

  private isRecord(organisationId: string, subject: Subject) {
    return and(
      eq(practicePatients.organisationId, organisationId),
      eq(practicePatients.patientId, subject.patientId),
      subject.familyMemberId
        ? eq(practicePatients.familyMemberId, subject.familyMemberId)
        : isNull(practicePatients.familyMemberId),
    );
  }
}

export { keyOf as careKey };
