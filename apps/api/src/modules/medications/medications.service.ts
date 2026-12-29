import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  AddMedicationInput,
  MedicationDoseInput,
  MedicationSupplyInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  min,
  or,
  sql,
  type AnyColumn,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  clinicStaff,
  familyMembers,
  medicationDoses,
  medications,
  medicationSupplies,
  organisations,
  patients,
  practicePatientMerges,
  practitioners,
} from '../../common/database/schema';
import { toClinicDateString } from '../booking/availability';
import {
  ADHERENCE_DAYS,
  addDays,
  adherenceOf,
  dosesDueOn,
  type Adherence,
} from './adherence';
import { forecastSupply } from './supply';

/** A patient, or one of their family members. */
export interface MedicationSubject {
  patientId: string;
  familyMemberId: string | null;
}

const keyOf = (s: MedicationSubject) =>
  `${s.patientId}:${s.familyMemberId ?? ''}`;

const isSubject = (s: MedicationSubject) =>
  and(
    eq(medications.patientId, s.patientId),
    s.familyMemberId
      ? eq(medications.familyMemberId, s.familyMemberId)
      : isNull(medications.familyMemberId),
  )!;

/** A staff member's name as the branch that added the medicine knows them. */
const staffName = (userId: AnyColumn) =>
  sql<string | null>`coalesce(
    (select ${practitioners.fullName} from ${practitioners} where ${practitioners.id} = ${userId}),
    (select ${clinicStaff.fullName} from ${clinicStaff} where ${clinicStaff.userId} = ${userId} and ${clinicStaff.clinicId} = ${medications.branchId} limit 1)
  )`;

/**
 * The day a medicine's doses count from: its start, or the day a doctor
 * confirmed it if later. Before that the patient couldn't see it.
 */
export const countedFrom = (m: {
  startDate: string;
  confirmedAt: Date | null;
}) => {
  const confirmedOn = m.confirmedAt ? toClinicDateString(m.confirmedAt) : '';
  return confirmedOn > m.startDate ? confirmedOn : m.startDate;
};

const today = () => toClinicDateString(new Date());

/**
 * A practice merged the medicine's record into one of this account's
 * people (0033): the account sees it at home as that person's. Joined to
 * medications; no row if it wasn't merged, or not into this account.
 */
const mergedIntoAccount = (patientId: string) =>
  and(
    eq(practicePatientMerges.organisationId, medications.organisationId),
    eq(practicePatientMerges.mergedPatientId, medications.patientId),
    sql`${practicePatientMerges.mergedFamilyMemberId} is not distinct from ${medications.familyMemberId}`,
    isNull(practicePatientMerges.undoneAt),
    eq(practicePatientMerges.keptPatientId, patientId),
  );

/** Who an account sees a medicine as theirs for: the merged-into person, else its own. */
const shownForMember = sql<
  string | null
>`case when ${practicePatientMerges.id} is null then ${medications.familyMemberId} else ${practicePatientMerges.keptFamilyMemberId} end`;

/**
 * Medicines a practice keeps for its patients, and the doses patients check
 * off at home. The clinic side (ClinicService) checks who may see whose;
 * the patient side only ever reaches their own and their family's.
 */
@Injectable()
export class MedicationsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** A practice's medicines for these people (a record and those merged into it), newest first. */
  async listFor(organisationId: string, subjects: MedicationSubject[]) {
    const rows = await this.db
      .select({
        id: medications.id,
        patientId: medications.patientId,
        familyMemberId: medications.familyMemberId,
        drugName: medications.drugName,
        dose: medications.dose,
        frequency: medications.frequency,
        timesPerDay: medications.timesPerDay,
        days: medications.days,
        timing: medications.timing,
        startDate: medications.startDate,
        endDate: medications.endDate,
        createdAt: medications.createdAt,
        addedByName: staffName(medications.addedBy),
        stoppedAt: medications.stoppedAt,
        stoppedByName: staffName(medications.stoppedBy),
        stopReason: medications.stopReason,
        awaitingConfirmation: medications.awaitingConfirmation,
        confirmedByName: staffName(medications.confirmedBy),
        confirmedAt: medications.confirmedAt,
      })
      .from(medications)
      .where(
        and(
          eq(medications.organisationId, organisationId),
          or(...subjects.map(isSubject)),
        ),
      )
      .orderBy(desc(medications.startDate), desc(medications.createdAt));
    const adherence = await this.adherenceFor(rows);
    return rows.map(({ patientId: _p, familyMemberId: _f, ...m }) => ({
      ...m,
      ...adherence.get(m.id)!,
    }));
  }

  /** `awaitingConfirmation`: a doctor has to confirm it before the patient sees it. */
  async add(
    organisationId: string,
    branchId: string,
    subject: MedicationSubject,
    userId: string,
    input: AddMedicationInput,
    awaitingConfirmation: boolean,
  ) {
    const [row] = await this.db
      .insert(medications)
      .values({
        organisationId,
        branchId,
        ...subject,
        drugName: input.drugName,
        dose: input.dose || null,
        frequency: input.frequency,
        timesPerDay: input.timesPerDay ?? null,
        days: input.days ? [...input.days].sort() : null,
        timing: input.timing ?? null,
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        addedBy: userId,
        awaitingConfirmation,
      })
      .returning({
        id: medications.id,
        awaitingConfirmation: medications.awaitingConfirmation,
      });
    return row!;
  }

  /** A doctor agrees with it: from now on the patient sees it. */
  async confirm(
    organisationId: string,
    subjects: MedicationSubject[],
    medicationId: string,
    userId: string,
  ) {
    const [row] = await this.db
      .update(medications)
      .set({
        awaitingConfirmation: false,
        confirmedBy: userId,
        confirmedAt: new Date(),
      })
      .where(
        and(
          eq(medications.id, medicationId),
          eq(medications.organisationId, organisationId),
          or(...subjects.map(isSubject)),
          eq(medications.awaitingConfirmation, true),
          isNull(medications.stoppedAt),
        ),
      )
      .returning({ id: medications.id });
    if (!row) throw new NotFoundException('No medication to confirm');
    return row;
  }

  /**
   * Whose medicines at this branch wait for a doctor, oldest first. Not
   * which medicines: those are on the record, where looking is audited.
   */
  async listAwaitingConfirmation(branchId: string) {
    return this.db
      .select({
        id: medications.id,
        patientId: medications.patientId,
        familyMemberId: medications.familyMemberId,
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        addedByName: staffName(medications.addedBy),
        createdAt: medications.createdAt,
      })
      .from(medications)
      .innerJoin(patients, eq(patients.id, medications.patientId))
      .leftJoin(familyMembers, eq(familyMembers.id, medications.familyMemberId))
      .where(
        and(
          eq(medications.branchId, branchId),
          eq(medications.awaitingConfirmation, true),
          isNull(medications.stoppedAt),
          // A course that has ended has nothing left to confirm.
          or(isNull(medications.endDate), gte(medications.endDate, today())),
        ),
      )
      .orderBy(asc(medications.createdAt));
  }

  async stop(
    organisationId: string,
    subjects: MedicationSubject[],
    medicationId: string,
    userId: string,
    reason: string | undefined,
  ) {
    const [row] = await this.db
      .update(medications)
      .set({
        stoppedAt: new Date(),
        stoppedBy: userId,
        stopReason: reason || null,
      })
      .where(
        and(
          eq(medications.id, medicationId),
          eq(medications.organisationId, organisationId),
          or(...subjects.map(isSubject)),
          isNull(medications.stoppedAt),
        ),
      )
      .returning({ id: medications.id });
    if (!row) throw new NotFoundException('Medication not found');
    return row;
  }

  /**
   * The patient's side: today's doses of every medicine they or their
   * family are on, at any practice, with each one's adherence. Medicines
   * on a record a practice merged into one of theirs count as theirs.
   */
  async todayFor(patientId: string) {
    const day = today();
    const rows = await this.db
      .select({
        id: medications.id,
        patientId: medications.patientId,
        familyMemberId: medications.familyMemberId,
        shownForMemberId: shownForMember,
        forName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        practiceName: organisations.name,
        drugName: medications.drugName,
        dose: medications.dose,
        frequency: medications.frequency,
        timesPerDay: medications.timesPerDay,
        days: medications.days,
        timing: medications.timing,
        startDate: medications.startDate,
        endDate: medications.endDate,
        stoppedAt: medications.stoppedAt,
        confirmedAt: medications.confirmedAt,
        supply: {
          unitsLeft: medicationSupplies.unitsLeft,
          unitsPerDose: medicationSupplies.unitsPerDose,
          countedOn: medicationSupplies.countedOn,
          dosesLeftThatDay: medicationSupplies.dosesLeftThatDay,
        },
      })
      .from(medications)
      .leftJoin(
        medicationSupplies,
        eq(medicationSupplies.medicationId, medications.id),
      )
      .leftJoin(practicePatientMerges, mergedIntoAccount(patientId))
      .innerJoin(patients, eq(patients.id, patientId))
      .innerJoin(
        organisations,
        eq(organisations.id, medications.organisationId),
      )
      .leftJoin(familyMembers, sql`${familyMembers.id} = ${shownForMember}`)
      .where(
        and(
          or(
            eq(medications.patientId, patientId),
            isNotNull(practicePatientMerges.id),
          ),
          isNull(medications.stoppedAt),
          eq(medications.awaitingConfirmation, false),
          sql`${medications.startDate} <= ${day}`,
          or(
            isNull(medications.endDate),
            sql`${medications.endDate} >= ${day}`,
          ),
        ),
      )
      // Their own first, then each family member's.
      .orderBy(sql`${shownForMember} nulls first`, medications.drugName);
    const [adherence, todays] = await Promise.all([
      this.adherenceFor(rows),
      this.dosesOn(
        rows.map((r) => r.id),
        day,
      ),
    ]);
    return rows.map(
      ({
        patientId: _p,
        stoppedAt: _s,
        confirmedAt: _c,
        shownForMemberId,
        supply,
        ...m
      }) => {
        const schedule = { ...m, stoppedOn: null };
        const due = dosesDueOn(schedule, day);
        const taken = todays.filter(
          (d) => d.medicationId === m.id && d.slot <= due,
        ).length;
        return {
          ...m,
          /** What's left, for one the patient has counted. */
          supply: supply && forecastSupply(schedule, supply, day, taken),
          familyMemberId: shownForMemberId,
          today: day,
          slots: Array.from({ length: due }, (_, i) => ({
            slot: i + 1,
            takenAt:
              todays.find((d) => d.medicationId === m.id && d.slot === i + 1)
                ?.takenAt ?? null,
          })),
          ...adherence.get(m.id)!,
        };
      },
    );
  }

  private async dosesOn(medicationIds: string[], day: string) {
    if (medicationIds.length === 0) return [];
    return this.db
      .select({
        medicationId: medicationDoses.medicationId,
        slot: medicationDoses.slot,
        takenAt: medicationDoses.takenAt,
      })
      .from(medicationDoses)
      .where(
        and(
          inArray(medicationDoses.medicationId, medicationIds),
          eq(medicationDoses.dueOn, day),
        ),
      );
  }

  /** Checks off one of today's doses; already checked off is fine. */
  async takeDose(
    patientId: string,
    userId: string,
    medicationId: string,
    { slot }: MedicationDoseInput,
  ) {
    const day = today();
    const m = await this.mine(patientId, medicationId);
    if (slot > dosesDueOn({ ...m, stoppedOn: m.stoppedOn }, day)) {
      throw new NotFoundException('No such dose today');
    }
    await this.db
      .insert(medicationDoses)
      .values({ medicationId, dueOn: day, slot, recordedBy: userId })
      .onConflictDoNothing();
  }

  async untakeDose(patientId: string, medicationId: string, slot: number) {
    await this.mine(patientId, medicationId);
    await this.db
      .delete(medicationDoses)
      .where(
        and(
          eq(medicationDoses.medicationId, medicationId),
          eq(medicationDoses.dueOn, today()),
          eq(medicationDoses.slot, slot),
        ),
      );
  }

  /** The patient counted what's left, or has just refilled it: one new reminder to come. */
  async setSupply(
    patientId: string,
    userId: string,
    medicationId: string,
    { unitsLeft, unitsPerDose }: MedicationSupplyInput,
  ) {
    const m = await this.mine(patientId, medicationId);
    if (m.frequency === 'as_needed') {
      throw new BadRequestException(
        'No telling when an as-needed medicine runs out',
      );
    }
    const day = today();
    const due = dosesDueOn(m, day);
    const taken = (await this.dosesOn([medicationId], day)).filter(
      (d) => d.slot <= due,
    ).length;
    const count = {
      accountId: userId,
      unitsLeft,
      unitsPerDose,
      countedOn: day,
      dosesLeftThatDay: due - taken,
      // A new count: both reminders can come again.
      remindedAt: null,
      lastDayRemindedAt: null,
    };
    await this.db
      .insert(medicationSupplies)
      .values({ medicationId, ...count })
      .onConflictDoUpdate({
        target: medicationSupplies.medicationId,
        set: count,
      });
  }

  async clearSupply(patientId: string, medicationId: string) {
    await this.mine(patientId, medicationId);
    await this.db
      .delete(medicationSupplies)
      .where(eq(medicationSupplies.medicationId, medicationId));
  }

  /** One of the patient's or their family's medicines (merges followed), or not found. */
  private async mine(patientId: string, medicationId: string) {
    const [m] = await this.db
      .select({
        frequency: medications.frequency,
        timesPerDay: medications.timesPerDay,
        days: medications.days,
        startDate: medications.startDate,
        endDate: medications.endDate,
        stoppedAt: medications.stoppedAt,
      })
      .from(medications)
      .leftJoin(practicePatientMerges, mergedIntoAccount(patientId))
      .where(
        and(
          eq(medications.id, medicationId),
          eq(medications.awaitingConfirmation, false),
          or(
            eq(medications.patientId, patientId),
            isNotNull(practicePatientMerges.id),
          ),
        ),
      )
      .limit(1);
    if (!m) throw new NotFoundException('Medication not found');
    return {
      ...m,
      stoppedOn: m.stoppedAt ? toClinicDateString(m.stoppedAt) : null,
    };
  }

  /** Each medicine's adherence and last check-off, by id. */
  private async adherenceFor(
    rows: Array<{
      id: string;
      patientId: string;
      familyMemberId: string | null;
      frequency: 'daily' | 'specific_days' | 'as_needed';
      timesPerDay: number | null;
      days: number[] | null;
      startDate: string;
      endDate: string | null;
      stoppedAt: Date | null;
      confirmedAt: Date | null;
    }>,
  ) {
    const result = new Map<
      string,
      { adherence: Adherence; lastTakenAt: Date | null }
    >();
    if (rows.length === 0) return result;
    const day = today();
    const patientIds = [...new Set(rows.map((r) => r.patientId))];
    const [recent, firsts, lasts] = await Promise.all([
      this.db
        .select({
          medicationId: medicationDoses.medicationId,
          dueOn: medicationDoses.dueOn,
          slot: medicationDoses.slot,
        })
        .from(medicationDoses)
        .where(
          and(
            inArray(
              medicationDoses.medicationId,
              rows.map((r) => r.id),
            ),
            gte(medicationDoses.dueOn, addDays(day, -ADHERENCE_DAYS)),
          ),
        ),
      // When each person first checked off any medicine: adherence counts from then.
      this.db
        .select({
          patientId: medications.patientId,
          familyMemberId: medications.familyMemberId,
          first: min(medicationDoses.dueOn),
        })
        .from(medicationDoses)
        .innerJoin(
          medications,
          eq(medications.id, medicationDoses.medicationId),
        )
        .where(inArray(medications.patientId, patientIds))
        .groupBy(medications.patientId, medications.familyMemberId),
      this.db
        .select({
          medicationId: medicationDoses.medicationId,
          last: sql<string>`max(${medicationDoses.takenAt})`,
        })
        .from(medicationDoses)
        .where(
          inArray(
            medicationDoses.medicationId,
            rows.map((r) => r.id),
          ),
        )
        .groupBy(medicationDoses.medicationId),
    ]);
    const firstBy = new Map(firsts.map((f) => [keyOf(f), f.first]));
    for (const r of rows) {
      const stoppedOn = r.stoppedAt ? toClinicDateString(r.stoppedAt) : null;
      const last = lasts.find((l) => l.medicationId === r.id)?.last;
      result.set(r.id, {
        adherence: adherenceOf(
          { ...r, startDate: countedFrom(r), stoppedOn },
          recent.filter((d) => d.medicationId === r.id),
          firstBy.get(keyOf(r)) ?? null,
          day,
        ),
        lastTakenAt: last ? new Date(last) : null,
      });
    }
    return result;
  }
}
