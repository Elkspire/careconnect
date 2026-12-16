import { Inject, Injectable } from '@nestjs/common';
import {
  prescriptionEnds,
  type CurrentMedicine,
} from '@careconnect/validation';
import {
  and,
  desc,
  eq,
  gte,
  isNull,
  ne,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinicalNotes,
  clinics,
  medications,
  practicePatientMerges,
  prescriptionItems,
} from '../../common/database/schema';
import { toClinicDateString } from '../booking/availability';

interface Person {
  patientId: string;
  familyMemberId: string | null;
}

/** A prescription that doesn't say how long it lasts counts for this many days. */
const DAYS_IF_UNSAID = 30;
/** Prescriptions older than this aren't looked at, however long they say. */
const LOOK_BACK_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What a patient is already taking, to check a new prescription against:
 * the practice's medications list, its other prescriptions that haven't
 * run out, and the patient's medical summary. Records the practice merged
 * count as one person. The caller has already been checked for this patient.
 */
@Injectable()
export class CurrentMedicinesService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async listFor(
    clinicId: string,
    person: Person,
    /** The visit being prescribed for: its own prescription isn't "already taking". */
    appointmentId: string,
    summaryMedications: string[],
  ): Promise<CurrentMedicine[]> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) return [];
    const { organisationId } = branch;
    const people = await this.mergedWith(organisationId, person);
    const isOneOf = (patientId: AnyColumn, familyMemberId: AnyColumn) =>
      or(
        ...people.map((p) =>
          and(
            eq(patientId, p.patientId),
            p.familyMemberId
              ? eq(familyMemberId, p.familyMemberId)
              : isNull(familyMemberId),
          ),
        ),
      );
    const today = toClinicDateString(new Date());

    const [listed, prescribed] = await Promise.all([
      this.db
        .select({ name: medications.drugName, since: medications.startDate })
        .from(medications)
        .where(
          and(
            eq(medications.organisationId, organisationId),
            isOneOf(medications.patientId, medications.familyMemberId),
            isNull(medications.stoppedAt),
            or(isNull(medications.endDate), gte(medications.endDate, today)),
          ),
        )
        .orderBy(desc(medications.startDate)),
      this.db
        .select({
          name: prescriptionItems.drugName,
          duration: prescriptionItems.duration,
          at: prescriptionItems.createdAt,
        })
        .from(prescriptionItems)
        .innerJoin(
          clinicalNotes,
          eq(clinicalNotes.id, prescriptionItems.clinicalNoteId),
        )
        .innerJoin(
          appointments,
          eq(appointments.id, clinicalNotes.appointmentId),
        )
        .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
        .where(
          and(
            eq(clinics.organisationId, organisationId),
            isOneOf(appointments.patientId, appointments.familyMemberId),
            ne(appointments.id, appointmentId),
            gte(
              prescriptionItems.createdAt,
              new Date(Date.now() - LOOK_BACK_DAYS * DAY_MS),
            ),
          ),
        )
        .orderBy(desc(prescriptionItems.createdAt)),
    ]);

    return [
      ...listed.map((m) => ({ ...m, source: 'record' as const })),
      ...prescribed.flatMap((p) => {
        const since = toClinicDateString(p.at);
        const ends =
          prescriptionEnds(since, p.duration) ??
          // "Continue" doesn't run out.
          (/continue|ongoing|long ?term/i.test(p.duration ?? '')
            ? null
            : prescriptionEnds(since, `${DAYS_IF_UNSAID} days`));
        if (ends && ends <= today) return [];
        return { name: p.name, since, source: 'prescription' as const };
      }),
      ...summaryMedications.map((name) => ({
        name,
        since: null,
        source: 'summary' as const,
      })),
    ];
  }

  /** This person and every record the practice merged with theirs (0033). */
  private async mergedWith(
    organisationId: string,
    person: Person,
  ): Promise<Person[]> {
    const merges = practicePatientMerges;
    const active = and(
      eq(merges.organisationId, organisationId),
      isNull(merges.undoneAt),
    );
    const [into] = await this.db
      .select({
        patientId: merges.keptPatientId,
        familyMemberId: merges.keptFamilyMemberId,
      })
      .from(merges)
      .where(
        and(
          active,
          eq(merges.mergedPatientId, person.patientId),
          sql`${merges.mergedFamilyMemberId} is not distinct from ${person.familyMemberId}::uuid`,
        ),
      )
      .limit(1);
    const kept = into ?? person;
    const merged = await this.db
      .select({
        patientId: merges.mergedPatientId,
        familyMemberId: merges.mergedFamilyMemberId,
      })
      .from(merges)
      .where(
        and(
          active,
          eq(merges.keptPatientId, kept.patientId),
          sql`${merges.keptFamilyMemberId} is not distinct from ${kept.familyMemberId}::uuid`,
        ),
      );
    return [kept, ...merged];
  }
}
