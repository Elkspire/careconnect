import type { PatientListQuery } from '@careconnect/validation';
import { and, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import type { Database } from '../../common/database/database.module';
import {
  appointments,
  clinicalNotes,
  medicalSummaries,
  medications,
} from '../../common/database/schema';
import { toClinicDateString } from '../booking/availability';
import { careKey } from './patient-care.service';

/** Lower case, one space between words: "Type 2  Diabetes" finds "type 2 diabetes". */
const normal = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Whether any of these mentions the words, or, for a code like "E11", starts with it. */
export function mentions(
  values: ReadonlyArray<string | null | undefined>,
  words: string,
): boolean {
  const wanted = normal(words);
  const code = wanted.replace(/\./g, '');
  return values.some((value) => {
    if (!value) return false;
    const text = normal(value);
    return (
      text.includes(wanted) ||
      (/^[a-z]\d/.test(code) && text.replace(/\./g, '').startsWith(code))
    );
  });
}

type Subject = { patientId: string; familyMemberId: string | null };

/**
 * The people, among these, with a visit booked at this branch from now on;
 * null when the search doesn't ask.
 */
export async function withUpcomingVisit(
  db: Database,
  clinicId: string,
  filters: PatientListQuery,
  patientIds: string[],
): Promise<Set<string> | null> {
  if (!filters.upcoming || patientIds.length === 0) return null;
  const rows = await db
    .select({
      patientId: appointments.patientId,
      familyMemberId: appointments.familyMemberId,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, clinicId),
        inArray(appointments.patientId, patientIds),
        inArray(appointments.status, ['requested', 'booked']),
        gte(appointments.scheduledStart, new Date()),
      ),
    );
  return new Set(rows.map(careKey));
}

/**
 * The people, among these, who meet every health criterion in the search
 * (condition, medicine, allergy); null when it has none. The medical
 * summary is the patient's own; diagnoses are from notes at this branch,
 * medicines from the practice's list.
 */
export async function meetingClinicalCriteria(
  db: Database,
  clinicId: string,
  organisationId: string,
  filters: PatientListQuery,
  patientIds: string[],
): Promise<Set<string> | null> {
  const { condition, medicine, allergy } = filters;
  if (!condition && !medicine && !allergy) return null;
  if (patientIds.length === 0) return new Set();
  const today = toClinicDateString(new Date());
  const [summaries, notes, medicines] = await Promise.all([
    db
      .select({
        patientId: medicalSummaries.patientId,
        familyMemberId: medicalSummaries.familyMemberId,
        allergies: medicalSummaries.allergies,
        chronicConditions: medicalSummaries.chronicConditions,
        activeMedications: medicalSummaries.activeMedications,
      })
      .from(medicalSummaries)
      .where(inArray(medicalSummaries.patientId, patientIds)),
    condition
      ? db
          .select({
            patientId: appointments.patientId,
            familyMemberId: appointments.familyMemberId,
            diagnosis: clinicalNotes.diagnosis,
            codes: clinicalNotes.diagnosisCodes,
          })
          .from(clinicalNotes)
          .innerJoin(
            appointments,
            eq(appointments.id, clinicalNotes.appointmentId),
          )
          .where(
            and(
              eq(appointments.clinicId, clinicId),
              inArray(appointments.patientId, patientIds),
            ),
          )
      : [],
    medicine
      ? db
          .select({
            patientId: medications.patientId,
            familyMemberId: medications.familyMemberId,
            drugName: medications.drugName,
          })
          .from(medications)
          .where(
            and(
              eq(medications.organisationId, organisationId),
              inArray(medications.patientId, patientIds),
              isNull(medications.stoppedAt),
              or(isNull(medications.endDate), gte(medications.endDate, today)),
            ),
          )
      : [],
  ]);

  const found = new Map<
    string,
    { conditions: string[]; medicines: string[]; allergies: string[] }
  >();
  const of = (s: Subject) => {
    const key = careKey(s);
    let entry = found.get(key);
    if (!entry) {
      entry = { conditions: [], medicines: [], allergies: [] };
      found.set(key, entry);
    }
    return entry;
  };
  for (const s of summaries) {
    const entry = of(s);
    entry.conditions.push(...s.chronicConditions);
    entry.medicines.push(...s.activeMedications);
    entry.allergies.push(...s.allergies);
  }
  for (const n of notes) {
    of(n).conditions.push(
      n.diagnosis ?? '',
      ...n.codes.flatMap((c) => [c.code, c.title]),
    );
  }
  for (const m of medicines) of(m).medicines.push(m.drugName);

  return new Set(
    [...found.entries()]
      .filter(
        ([, e]) =>
          (!condition || mentions(e.conditions, condition)) &&
          (!medicine || mentions(e.medicines, medicine)) &&
          (!allergy || mentions(e.allergies, allergy)),
      )
      .map(([key]) => key),
  );
}
