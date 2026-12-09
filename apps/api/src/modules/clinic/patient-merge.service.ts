import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinics,
  familyMembers,
  patients,
  practiceDuplicateDismissals,
  practicePatientMerges,
  practicePatients,
} from '../../common/database/schema';
import type { Subject } from './patient-care.service';

/** `patientId:familyMemberId` (empty for the account holder): one person, as a map key. */
export const subjectKey = (s: Subject) =>
  `${s.patientId}:${s.familyMemberId ?? ''}`;
export const subjectFromKey = (key: string): Subject => {
  const [patientId, familyMemberId] = key.split(':');
  return { patientId: patientId!, familyMemberId: familyMemberId || null };
};

export type DuplicateReason = 'nationalId' | 'phoneDob';

export interface PracticeSubject extends Subject {
  fullName: string;
  mrn: string;
  nationalId: string | null;
  dob: string | null;
  /** The account's mobile; a family member shares their account holder's. */
  phone: string | null;
  /** The account's email; a family member shares their account holder's. */
  email: string | null;
}

export interface ActiveMerge {
  id: string;
  kept: Subject;
  merged: Subject;
  mergedAt: Date;
}

/** Name words, lower case, letters only: "M. Imran Qureshi" -> [m, imran, qureshi]. */
const nameWords = (name: string) =>
  name
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

/**
 * Whether two names could be the same person: every word of the shorter
 * matches a word of the longer, whole or as an initial ("M." for
 * "Muhammad"). Used to tell a duplicate from twins on one account.
 */
export function namesAlike(a: string, b: string): boolean {
  const [shorter, longer] = [nameWords(a), nameWords(b)].sort(
    (x, y) => x.length - y.length,
  );
  if (!shorter!.length) return false;
  return shorter!.every((word) =>
    longer!.some((other) =>
      word.length === 1 || other.length === 1
        ? word[0] === other[0]
        : word === other,
    ),
  );
}

/**
 * Which pairs of people a practice has seen look like the same person:
 * the same CNIC / B-Form, or the same mobile and date of birth. A mobile
 * belongs to an account, so the second only pairs people on one account:
 * someone who added themself as a family member, or the same child added
 * twice. Two children on one account with one birthday are twins unless
 * their names match too.
 */
export function findDuplicatePairs(people: PracticeSubject[]): Array<{
  a: PracticeSubject;
  b: PracticeSubject;
  reasons: DuplicateReason[];
}> {
  const pairs = new Map<
    string,
    { a: PracticeSubject; b: PracticeSubject; reasons: DuplicateReason[] }
  >();
  const add = (
    x: PracticeSubject,
    y: PracticeSubject,
    reason: DuplicateReason,
  ) => {
    const [a, b] = subjectKey(x) < subjectKey(y) ? [x, y] : [y, x];
    const key = `${subjectKey(a)}|${subjectKey(b)}`;
    const pair = pairs.get(key) ?? { a, b, reasons: [] };
    if (!pair.reasons.includes(reason)) pair.reasons.push(reason);
    pairs.set(key, pair);
  };
  const groupBy = (keyOf: (p: PracticeSubject) => string | null) => {
    const groups = new Map<string, PracticeSubject[]>();
    for (const person of people) {
      const key = keyOf(person);
      if (!key) continue;
      groups.set(key, [...(groups.get(key) ?? []), person]);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  };

  for (const group of groupBy((p) => p.nationalId)) {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++)
        add(group[i]!, group[j]!, 'nationalId');
  }
  for (const group of groupBy((p) =>
    p.phone && p.dob ? `${p.phone}|${p.dob}` : null,
  )) {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const [x, y] = [group[i]!, group[j]!];
        const twins =
          x.familyMemberId &&
          y.familyMemberId &&
          x.patientId === y.patientId &&
          !namesAlike(x.fullName, y.fullName);
        if (!twins) add(x, y, 'phoneDob');
      }
  }
  return [...pairs.values()];
}

/**
 * Duplicate patients at a practice (organisation), and merging them. A
 * merge only links two records inside the practice; see 0033.
 */
@Injectable()
export class PatientMergeService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async organisationOf(clinicId: string): Promise<string> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) throw new NotFoundException('Clinic not found');
    return branch.organisationId;
  }

  /** Everyone with an appointment at any of the practice's branches. */
  async practiceSubjects(organisationId: string): Promise<PracticeSubject[]> {
    const columns = {
      patientName: patients.fullName,
      patientMrn: patients.mrn,
      patientNationalId: patients.nationalId,
      patientDob: patients.dob,
      memberName: familyMembers.fullName,
      memberMrn: familyMembers.mrn,
      memberNationalId: familyMembers.nationalId,
      memberDob: familyMembers.dob,
      phone: patients.phone,
      email: sql<
        string | null
      >`coalesce(${patients.email}, ${authUsers.email})`,
    };
    // Patients the practice registered (Add patient), seen or not yet.
    const registered = await this.db
      .select({
        patientId: practicePatients.patientId,
        familyMemberId: practicePatients.familyMemberId,
        ...columns,
      })
      .from(practicePatients)
      .innerJoin(patients, eq(patients.id, practicePatients.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, practicePatients.familyMemberId),
      )
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(
        and(
          eq(practicePatients.organisationId, organisationId),
          isNotNull(practicePatients.registeredAt),
          isNull(patients.deletedAt),
        ),
      );
    const seen = await this.db
      .selectDistinct({
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        patientName: patients.fullName,
        patientMrn: patients.mrn,
        patientNationalId: patients.nationalId,
        patientDob: patients.dob,
        memberName: familyMembers.fullName,
        memberMrn: familyMembers.mrn,
        memberNationalId: familyMembers.nationalId,
        memberDob: familyMembers.dob,
        phone: patients.phone,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
      })
      .from(appointments)
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(
        and(
          eq(clinics.organisationId, organisationId),
          // A deleted account is anonymised: nothing left to match on.
          isNull(patients.deletedAt),
        ),
      );
    const seenKeys = new Set(seen.map((r) => subjectKey(r)));
    const rows = [
      ...seen,
      ...registered.filter((r) => !seenKeys.has(subjectKey(r))),
    ];
    return rows.map((r) =>
      r.familyMemberId
        ? {
            patientId: r.patientId,
            familyMemberId: r.familyMemberId,
            fullName: r.memberName ?? r.patientName,
            mrn: r.memberMrn ?? r.patientMrn,
            nationalId: r.memberNationalId,
            dob: r.memberDob,
            phone: r.phone,
            email: r.email,
          }
        : {
            patientId: r.patientId,
            familyMemberId: null,
            fullName: r.patientName,
            mrn: r.patientMrn,
            nationalId: r.patientNationalId,
            dob: r.patientDob,
            phone: r.phone,
            email: r.email,
          },
    );
  }

  async activeMerges(organisationId: string): Promise<ActiveMerge[]> {
    const rows = await this.db
      .select()
      .from(practicePatientMerges)
      .where(
        and(
          eq(practicePatientMerges.organisationId, organisationId),
          isNull(practicePatientMerges.undoneAt),
        ),
      );
    return rows.map((r) => ({
      id: r.id,
      kept: {
        patientId: r.keptPatientId,
        familyMemberId: r.keptFamilyMemberId,
      },
      merged: {
        patientId: r.mergedPatientId,
        familyMemberId: r.mergedFamilyMemberId,
      },
      mergedAt: r.mergedAt,
    }));
  }

  /**
   * For showing records: what each merged-away key now shows as, and what
   * each kept key holds. Merges are kept flat (see merge), so one hop.
   */
  async resolver(organisationId: string) {
    const merges = await this.activeMerges(organisationId);
    const mergedInto = new Map(merges.map((m) => [subjectKey(m.merged), m]));
    const mergedHere = new Map<string, ActiveMerge[]>();
    for (const m of merges) {
      const key = subjectKey(m.kept);
      mergedHere.set(key, [...(mergedHere.get(key) ?? []), m]);
    }
    return {
      merges,
      mergedInto,
      mergedHere,
      /** The key a record shows under: its own, or the one it was merged into. */
      shownAs: (key: string) => {
        const merge = mergedInto.get(key);
        return merge ? subjectKey(merge.kept) : key;
      },
    };
  }

  /** Possible duplicates at this practice, leaving out merged and dismissed pairs. */
  async duplicates(clinicId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const [people, { mergedInto }, dismissed] = await Promise.all([
      this.practiceSubjects(organisationId),
      this.resolver(organisationId),
      this.db
        .select({
          a: practiceDuplicateDismissals.subjectA,
          b: practiceDuplicateDismissals.subjectB,
        })
        .from(practiceDuplicateDismissals)
        .where(eq(practiceDuplicateDismissals.organisationId, organisationId)),
    ]);
    const dismissedPairs = new Set(dismissed.map((d) => `${d.a}|${d.b}`));
    return findDuplicatePairs(
      people.filter((p) => !mergedInto.has(subjectKey(p))),
    ).filter(
      (pair) =>
        !dismissedPairs.has(`${subjectKey(pair.a)}|${subjectKey(pair.b)}`),
    );
  }

  private async requireAtPractice(organisationId: string, subjects: Subject[]) {
    const people = await this.practiceSubjects(organisationId);
    const found = subjects.map((s) =>
      people.find((p) => subjectKey(p) === subjectKey(s)),
    );
    if (found.some((p) => !p)) {
      throw new NotFoundException('Patient not found at this practice');
    }
    return found as PracticeSubject[];
  }

  /**
   * Links `merged` into `kept` at this practice. Anything already merged
   * into `merged` moves to `kept`, so merges never chain.
   */
  async merge(
    clinicId: string,
    userId: string,
    kept: Subject,
    merged: Subject,
  ): Promise<{ id: string; kept: PracticeSubject; merged: PracticeSubject }> {
    if (subjectKey(kept) === subjectKey(merged)) {
      throw new BadRequestException('Choose two different records');
    }
    const organisationId = await this.organisationOf(clinicId);
    const [keptPerson, mergedPerson] = await this.requireAtPractice(
      organisationId,
      [kept, merged],
    );
    const { mergedInto } = await this.resolver(organisationId);
    if (mergedInto.has(subjectKey(kept))) {
      throw new ConflictException(
        'The record to keep has itself been merged into another. Merge into that one instead.',
      );
    }
    if (mergedInto.has(subjectKey(merged))) {
      throw new ConflictException('That record is already merged');
    }

    const id = await this.db.transaction(async (tx) => {
      await tx
        .update(practicePatientMerges)
        .set({
          keptPatientId: kept.patientId,
          keptFamilyMemberId: kept.familyMemberId,
        })
        .where(
          and(
            eq(practicePatientMerges.organisationId, organisationId),
            isNull(practicePatientMerges.undoneAt),
            eq(practicePatientMerges.keptPatientId, merged.patientId),
            merged.familyMemberId
              ? eq(
                  practicePatientMerges.keptFamilyMemberId,
                  merged.familyMemberId,
                )
              : isNull(practicePatientMerges.keptFamilyMemberId),
          ),
        );
      const [row] = await tx
        .insert(practicePatientMerges)
        .values({
          organisationId,
          keptPatientId: kept.patientId,
          keptFamilyMemberId: kept.familyMemberId,
          mergedPatientId: merged.patientId,
          mergedFamilyMemberId: merged.familyMemberId,
          mergedBy: userId,
        })
        .returning({ id: practicePatientMerges.id });
      return row!.id;
    });
    return { id, kept: keptPerson!, merged: mergedPerson! };
  }

  /** Separates a merged record again. */
  async undo(clinicId: string, userId: string, mergeId: string) {
    const organisationId = await this.organisationOf(clinicId);
    const [row] = await this.db
      .update(practicePatientMerges)
      .set({ undoneAt: new Date(), undoneBy: userId })
      .where(
        and(
          eq(practicePatientMerges.id, mergeId),
          eq(practicePatientMerges.organisationId, organisationId),
          isNull(practicePatientMerges.undoneAt),
        ),
      )
      .returning();
    if (!row) throw new NotFoundException('Merge not found');
    const people = await this.practiceSubjects(organisationId);
    const find = (s: Subject) =>
      people.find((p) => subjectKey(p) === subjectKey(s)) ?? null;
    return {
      kept: find({
        patientId: row.keptPatientId,
        familyMemberId: row.keptFamilyMemberId,
      }),
      merged: find({
        patientId: row.mergedPatientId,
        familyMemberId: row.mergedFamilyMemberId,
      }),
    };
  }

  /** Staff say these two are different people: stop flagging them. */
  async dismiss(clinicId: string, userId: string, a: Subject, b: Subject) {
    if (subjectKey(a) === subjectKey(b)) {
      throw new BadRequestException('Choose two different records');
    }
    const organisationId = await this.organisationOf(clinicId);
    const [first, second] = await this.requireAtPractice(organisationId, [
      a,
      b,
    ]);
    const [subjectA, subjectB] = [subjectKey(a), subjectKey(b)].sort();
    await this.db
      .insert(practiceDuplicateDismissals)
      .values({
        organisationId,
        subjectA: subjectA!,
        subjectB: subjectB!,
        dismissedBy: userId,
      })
      .onConflictDoNothing();
    return { a: first!, b: second! };
  }
}
