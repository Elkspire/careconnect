import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type CreateClinicalNoteInput,
  type CurrentMedicine,
  type DiagnosisCode,
  isEmptyNote,
  matchAllergies,
  repeatedMedicines,
  type SavePrescriptionInput,
  type SignClinicalNoteInput,
  type UpdateClinicalNoteInput,
} from '@careconnect/validation';
import {
  PRACTITIONER_STAFF_ROLES,
  staffPermissions,
  type AppointmentSubjectType,
} from '@careconnect/shared-types';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  clinicalNotes,
  clinics,
  clinicStaff,
  familyMembers,
  patientAssignments,
  patients,
  practitioners,
  preVisitForms,
  prescriptionItems,
  visitSummaries,
} from '../../common/database/schema';
import { staffNameAt } from '../../common/database/staff-name';
import { MedicalSummaryService } from '../medical-summary/medical-summary.service';
import {
  EVENT_PRESCRIPTION_AWAITING_COSIGN,
  PrescriptionAwaitingCosignEvent,
} from '../notifications/events';
import { isDeepStrictEqual } from 'node:util';
import { CurrentMedicinesService } from './current-medicines.service';
import { icd10Title } from './icd10';

/** How much of a note the record's timeline shows; the rest is a click away. */
const EXCERPT_LENGTH = 300;

const noteSigned = () =>
  new ConflictException({
    code: 'note_signed',
    message: 'This note is signed and can no longer be changed',
  });

const noteChanged = () =>
  new ConflictException({
    code: 'note_changed',
    message: 'Someone else has changed this note; reload to see it',
  });

/** The drugs that may not be safe with a recorded allergy. */
export const allergyMatches = (drugNames: string[], allergies: string[]) => [
  ...new Set(matchAllergies(drugNames, allergies).map((m) => m.drugName)),
];

/** The codes with the list's own titles, whatever the browser sent. */
export function withIcd10Titles<T extends { diagnosisCodes?: DiagnosisCode[] }>(
  input: T,
): T {
  if (!input.diagnosisCodes) return input;
  return {
    ...input,
    diagnosisCodes: input.diagnosisCodes.map(({ code }) => {
      const title = icd10Title(code);
      if (!title) {
        throw new BadRequestException(`There is no ICD-10 code ${code}`);
      }
      return { code, title };
    }),
  };
}

/**
 * Physically isolated: this is the only module that ever touches
 * clinical_notes. Who may read or write a note is decided in two layers:
 *
 * - ClinicRoleGuard checks the permission for the route (viewRecords to
 *   read, editRecords to write a note, writePrescriptions to prescribe)
 *   against the caller's role and any permissions the owner revoked.
 * - This service then checks the patient: the caller must be the
 *   appointment's treating practitioner, or active staff at the branch the
 *   appointment belongs to. A junior doctor only reaches patients assigned
 *   to them (patient_assignments).
 *
 * A note always keeps `practitionerId` as the treating doctor regardless of
 * who wrote it; `createdBy` records the actual author (a doctor, junior
 * doctor or nurse), so the owner always sees notes written by their staff
 * as part of their own patients' records.
 *
 * Co-sign: a prescription saved by someone without "Sign without co-sign"
 * (junior doctors, or a doctor the owner took it from) waits for the
 * owner. Until the owner co-signs, the patient doesn't see it — not in
 * their history, not in a share, not through RLS (0030) — while staff
 * see it marked as waiting (CosignQueueService).
 *
 * Signing: a note is a draft, saved as it's typed, until a doctor signs
 * it. From then on it can't change (a trigger refuses too, 0059), and only
 * then does the patient see it. The prescription has its own rule above:
 * the patient gets it when it goes out, signed note or not.
 */
@Injectable()
export class ClinicalService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly medicalSummaryService: MedicalSummaryService,
    private readonly eventEmitter: EventEmitter2,
    private readonly currentMedicines: CurrentMedicinesService,
  ) {}

  /** Whether this staff member's prescriptions, and the medicines they add, reach the patient without someone else's approval. */
  async signsWithoutCosign(
    callerId: string,
    clinicId: string,
  ): Promise<boolean> {
    const [staffRow] = await this.db
      .select({
        role: clinicStaff.role,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    return (
      !!staffRow &&
      staffPermissions(staffRow.role, staffRow.revokedPermissions).includes(
        'signWithoutCosign',
      )
    );
  }

  /**
   * Whether this staff member may see or work on this patient's notes at
   * this branch: any active staff member the guard let through, except
   * that a junior doctor only reaches patients assigned to them ("a junior
   * doctor sees the patients assigned to them, not the whole practice").
   * Mirrors ClinicService's assignment check.
   */
  async isBranchClinicianFor(
    callerId: string,
    clinicId: string,
    patientId: string,
    familyMemberId?: string | null,
  ): Promise<boolean> {
    const [staffRow] = await this.db
      .select({ role: clinicStaff.role })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (!staffRow) {
      return false;
    }
    if (staffRow.role !== 'junior_doctor') {
      return true;
    }
    const [assignmentRow] = await this.db
      .select({ id: patientAssignments.id })
      .from(patientAssignments)
      .where(
        and(
          eq(patientAssignments.clinicId, clinicId),
          eq(patientAssignments.juniorDoctorUserId, callerId),
          eq(patientAssignments.patientId, patientId),
          familyMemberId
            ? eq(patientAssignments.familyMemberId, familyMemberId)
            : isNull(patientAssignments.familyMemberId),
        ),
      )
      .limit(1);
    return !!assignmentRow;
  }

  async createNote(
    callerId: string,
    clinicId: string,
    body: CreateClinicalNoteInput,
  ) {
    const input = withIcd10Titles(body);
    const [appointment] = await this.db
      .select({
        practitionerId: appointments.practitionerId,
        patientId: appointments.patientId,
        clinicId: appointments.clinicId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, input.appointmentId))
      .limit(1);
    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }
    if (appointment.clinicId !== clinicId) {
      throw new ForbiddenException(
        'This appointment does not belong to this clinic',
      );
    }
    const isTreatingPractitioner = appointment.practitionerId === callerId;
    if (
      !isTreatingPractitioner &&
      !(await this.isBranchClinicianFor(
        callerId,
        clinicId,
        appointment.patientId,
        appointment.familyMemberId,
      ))
    ) {
      throw new ForbiddenException(
        'You are not treating this patient at this clinic',
      );
    }

    const [row] = await this.db
      .insert(clinicalNotes)
      .values({
        appointmentId: input.appointmentId,
        patientId: appointment.patientId,
        practitionerId: appointment.practitionerId,
        notes: input.notes,
        diagnosis: input.diagnosis,
        diagnosisCodes: input.diagnosisCodes,
        history: input.history,
        painPoints: input.painPoints,
        createdBy: callerId,
      })
      .onConflictDoNothing({ target: clinicalNotes.appointmentId })
      .returning();
    // Someone else started it a moment ago: theirs stands.
    if (!row) return this.alreadySaved(input.appointmentId, input);
    return row;
  }

  async getNote(callerId: string, clinicId: string, appointmentId: string) {
    const [row] = await this.db
      .select({
        note: clinicalNotes,
        appointmentClinicId: appointments.clinicId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .where(eq(clinicalNotes.appointmentId, appointmentId))
      .limit(1);
    if (!row || row.appointmentClinicId !== clinicId) {
      throw new NotFoundException('Clinical note not found');
    }
    if (
      row.note.practitionerId !== callerId &&
      !(await this.isBranchClinicianFor(
        callerId,
        clinicId,
        row.note.patientId,
        row.familyMemberId,
      ))
    ) {
      throw new NotFoundException('Clinical note not found');
    }
    return {
      ...row.note,
      familyMemberId: row.familyMemberId,
      prescribedByName: row.note.prescribedBy
        ? await this.staffName(clinicId, row.note.prescribedBy)
        : null,
      prescriptionReturnedByName: row.note.prescriptionReturnedBy
        ? await this.staffName(clinicId, row.note.prescriptionReturnedBy)
        : null,
      signedByName: row.note.signedBy
        ? await this.staffName(clinicId, row.note.signedBy)
        : null,
    };
  }

  /** A staff member's name as the branch knows it: their practitioner name, or the name given at invite. */
  private async staffName(
    clinicId: string,
    userId: string,
  ): Promise<string | null> {
    const [row] = await this.db
      .select({
        name: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(eq(clinicStaff.clinicId, clinicId), eq(clinicStaff.userId, userId)),
      )
      .limit(1);
    return row?.name ?? null;
  }

  /** A draft, saved as it's typed. */
  async updateNote(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    { revision, ...body }: UpdateClinicalNoteInput,
  ) {
    const input = withIcd10Titles(body);
    await this.getAuthorizedNote(callerId, clinicId, appointmentId);
    const [row] = await this.db
      .update(clinicalNotes)
      .set({ ...input, revision: sql`${clinicalNotes.revision} + 1` })
      .where(this.draftAt(appointmentId, revision))
      .returning();
    if (!row) return this.alreadySaved(appointmentId, input);
    return row;
  }

  /** The note if it's still a draft, and at this revision if one is given. */
  private draftAt(appointmentId: string, revision?: number) {
    return and(
      eq(clinicalNotes.appointmentId, appointmentId),
      isNull(clinicalNotes.signedAt),
      revision === undefined ? undefined : eq(clinicalNotes.revision, revision),
    );
  }

  private async whyNotDraft(appointmentId: string) {
    const [note] = await this.db
      .select({ signedAt: clinicalNotes.signedAt })
      .from(clinicalNotes)
      .where(eq(clinicalNotes.appointmentId, appointmentId))
      .limit(1);
    if (!note) return new NotFoundException('Clinical note not found');
    return note.signedAt ? noteSigned() : noteChanged();
  }

  /** The owner, a doctor or a junior doctor at this branch; not a nurse. */
  async isDoctorAt(callerId: string, clinicId: string): Promise<boolean> {
    const [staffRow] = await this.db
      .select({ role: clinicStaff.role })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    return !!staffRow && PRACTITIONER_STAFF_ROLES.includes(staffRow.role);
  }

  /**
   * Signs the note as it stands at this revision: exactly what the doctor
   * was looking at. Nurses write notes too, but a doctor signs them.
   */
  async signNote(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    { revision }: SignClinicalNoteInput,
  ) {
    const { note } = await this.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    if (!(await this.isDoctorAt(callerId, clinicId))) {
      throw new ForbiddenException('Only a doctor can sign a note');
    }
    if (note.signedAt) throw noteSigned();
    if (note.revision !== revision) throw noteChanged();
    if (isEmptyNote(note)) {
      throw new ConflictException({
        code: 'note_empty',
        message: 'There is nothing in this note to sign',
      });
    }
    const [row] = await this.db
      .update(clinicalNotes)
      .set({ signedAt: new Date(), signedBy: callerId })
      .where(this.draftAt(appointmentId, revision))
      .returning({
        appointmentId: clinicalNotes.appointmentId,
        signedAt: clinicalNotes.signedAt,
      });
    if (!row) throw await this.whyNotDraft(appointmentId);
    return row;
  }

  /**
   * A patient reading their own visit history — the "every doctor I visit
   * adds their note to my file, so my history builds itself" half of the
   * patient-owns-the-record principle. Deliberately a different access
   * shape than everything else in this file (filtered by patientId, not
   * practitionerId/junior-doctor membership): a patient has always been
   * allowed to see what's written about them, this is just the first
   * place that actually exposes it. clinical_notes itself never leaves
   * this module — the route only returns the fields below. A draft's text
   * isn't among them: `notes` is null until it's signed, and the visit is
   * left out altogether unless it has a prescription.
   *
   * `subject` narrows to one specific subject (self, or one family
   * member) — used by SharesModule to build a second-opinion share's
   * bundle for the one person it was scoped to, rather than the patient's
   * whole family. Omitted, this returns everything, same as before.
   */
  async listMyHistory(
    patientId: string,
    subject?: { subjectType: AppointmentSubjectType; familyMemberId?: string },
  ) {
    const conditions = [eq(clinicalNotes.patientId, patientId)];
    if (subject) {
      conditions.push(eq(appointments.subjectType, subject.subjectType));
      conditions.push(
        subject.subjectType === 'family_member'
          ? eq(appointments.familyMemberId, subject.familyMemberId!)
          : isNull(appointments.familyMemberId),
      );
    }
    const visits = await this.db
      .select({
        noteId: clinicalNotes.id,
        prescriptionAwaitingCosign: clinicalNotes.prescriptionAwaitingCosign,
        appointmentId: clinicalNotes.appointmentId,
        signedAt: clinicalNotes.signedAt,
        notes: clinicalNotes.notes,
        diagnosis: clinicalNotes.diagnosis,
        diagnosisCodes: clinicalNotes.diagnosisCodes,
        history: clinicalNotes.history,
        painPoints: clinicalNotes.painPoints,
        createdAt: clinicalNotes.createdAt,
        subjectType: appointments.subjectType,
        familyMemberFullName: familyMembers.fullName,
        practitionerFullName: practitioners.fullName,
        clinicName: clinics.name,
        scheduledStart: appointments.scheduledStart,
        /** The doctor sent a summary of it: the patient has a page for it. */
        hasSummary: sql<boolean>`${visitSummaries.id} is not null`,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .leftJoin(
        visitSummaries,
        eq(visitSummaries.appointmentId, clinicalNotes.appointmentId),
      )
      .innerJoin(
        practitioners,
        eq(practitioners.id, clinicalNotes.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(and(...conditions))
      .orderBy(desc(appointments.scheduledStart));
    if (visits.length === 0) {
      return [];
    }

    // Not yet co-signed: it hasn't gone out to the patient.
    const issuedNoteIds = visits
      .filter((v) => !v.prescriptionAwaitingCosign)
      .map((v) => v.noteId);
    const items =
      issuedNoteIds.length === 0
        ? []
        : await this.db
            .select({
              clinicalNoteId: prescriptionItems.clinicalNoteId,
              drugName: prescriptionItems.drugName,
              dosage: prescriptionItems.dosage,
              frequency: prescriptionItems.frequency,
              duration: prescriptionItems.duration,
              instructions: prescriptionItems.instructions,
              directionsUr: prescriptionItems.directionsUr,
            })
            .from(prescriptionItems)
            .where(inArray(prescriptionItems.clinicalNoteId, issuedNoteIds))
            .orderBy(asc(prescriptionItems.sortOrder));
    const itemsByNoteId = new Map<string, typeof items>();
    for (const item of items) {
      const list = itemsByNoteId.get(item.clinicalNoteId) ?? [];
      list.push(item);
      itemsByNoteId.set(item.clinicalNoteId, list);
    }

    return visits
      .map(({ noteId, signedAt, ...visit }) => ({
        ...visit,
        ...(!signedAt && {
          notes: null,
          diagnosis: null,
          diagnosisCodes: null,
          history: null,
          painPoints: null,
        }),
        prescriptionItems: itemsByNoteId.get(noteId) ?? [],
      }))
      .filter(
        (v) =>
          v.notes !== null ||
          v.prescriptionAwaitingCosign ||
          v.prescriptionItems.length > 0,
      );
  }

  /**
   * The notes and prescriptions of these visits, for the record's timeline
   * (ClinicService has already checked the caller may open the record).
   * Visits can also come from a duplicate record merged into it, so each
   * person is checked again here, exactly as for opening the note itself.
   */
  async listForTimeline(
    callerId: string,
    clinicId: string,
    visits: Array<{
      appointmentId: string;
      patientId: string;
      familyMemberId: string | null;
      practitionerId: string;
    }>,
  ) {
    const people = new Map(
      visits.map((v) => [`${v.patientId}:${v.familyMemberId ?? ''}`, v]),
    );
    const allowed = new Set<string>();
    for (const [key, person] of people) {
      if (
        await this.isBranchClinicianFor(
          callerId,
          clinicId,
          person.patientId,
          person.familyMemberId,
        )
      ) {
        allowed.add(key);
      }
    }
    const appointmentIds = visits
      .filter(
        (v) =>
          v.practitionerId === callerId ||
          allowed.has(`${v.patientId}:${v.familyMemberId ?? ''}`),
      )
      .map((v) => v.appointmentId);
    if (appointmentIds.length === 0) {
      return { notes: [], prescriptions: [] };
    }

    const rows = await this.db
      .select({
        noteId: clinicalNotes.id,
        appointmentId: clinicalNotes.appointmentId,
        notes: clinicalNotes.notes,
        diagnosis: clinicalNotes.diagnosis,
        diagnosisCodes: clinicalNotes.diagnosisCodes,
        history: clinicalNotes.history,
        painPoints: clinicalNotes.painPoints,
        visitAt: appointments.scheduledStart,
        signedAt: clinicalNotes.signedAt,
        createdAt: clinicalNotes.createdAt,
        authorName: staffNameAt(clinicId, clinicalNotes.createdBy),
        prescribedByName: staffNameAt(clinicId, clinicalNotes.prescribedBy),
        awaitingCosign: clinicalNotes.prescriptionAwaitingCosign,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          inArray(clinicalNotes.appointmentId, appointmentIds),
        ),
      );
    const items = rows.length
      ? await this.db
          .select({
            clinicalNoteId: prescriptionItems.clinicalNoteId,
            drugName: prescriptionItems.drugName,
            dosage: prescriptionItems.dosage,
            frequency: prescriptionItems.frequency,
            duration: prescriptionItems.duration,
            createdAt: prescriptionItems.createdAt,
          })
          .from(prescriptionItems)
          .where(
            inArray(
              prescriptionItems.clinicalNoteId,
              rows.map((r) => r.noteId),
            ),
          )
          .orderBy(asc(prescriptionItems.sortOrder))
      : [];

    return {
      notes: rows.map((r) => ({
        appointmentId: r.appointmentId,
        at: r.createdAt,
        visitAt: r.visitAt,
        diagnosis: r.diagnosis,
        diagnosisCodes: r.diagnosisCodes,
        painPoints: r.painPoints,
        excerpt:
          r.notes.length > EXCERPT_LENGTH
            ? `${r.notes.slice(0, EXCERPT_LENGTH).trimEnd()}…`
            : r.notes,
        history: r.history,
        signed: r.signedAt !== null,
        authorName: r.authorName,
      })),
      prescriptions: rows.flatMap((r) => {
        const own = items.filter((i) => i.clinicalNoteId === r.noteId);
        if (own.length === 0) return [];
        return {
          appointmentId: r.appointmentId,
          // Saving a prescription replaces its items, so this is when it was last written.
          at: own[0]!.createdAt,
          prescribedByName: r.prescribedByName,
          awaitingCosign: r.awaitingCosign,
          items: own.map(({ drugName, dosage, frequency, duration }) => ({
            drugName,
            dosage,
            frequency,
            duration,
          })),
        };
      }),
    };
  }

  /**
   * The patient's (or family member's) recorded allergies for this
   * appointment — shown at the top of the clinical-notes page so a
   * prescriber sees them before writing, not just as a post-save keyword
   * check. Appointment-level, not note-level, since a doctor needs this
   * before any note/prescription exists yet.
   */
  async getAppointmentAllergies(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ): Promise<string[]> {
    const appt = await this.getTreatedAppointment(
      callerId,
      clinicId,
      appointmentId,
    );
    const summary = await this.medicalSummaryService.get(
      appt.patientId,
      appt.subjectType,
      appt.familyMemberId ?? undefined,
    );
    return summary?.allergies ?? [];
  }

  /** What the patient said before the visit; `form` is null if they didn't. */
  async getPreVisitForm(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ) {
    await this.getTreatedAppointment(callerId, clinicId, appointmentId);
    const [form] = await this.db
      .select()
      .from(preVisitForms)
      .where(eq(preVisitForms.appointmentId, appointmentId))
      .limit(1);
    return { form: form ?? null };
  }

  /** An appointment here whose patient the caller treats; refused otherwise. */
  private async getTreatedAppointment(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ) {
    const [appt] = await this.db
      .select({
        practitionerId: appointments.practitionerId,
        clinicId: appointments.clinicId,
        patientId: appointments.patientId,
        subjectType: appointments.subjectType,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appt || appt.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found');
    }
    if (
      appt.practitionerId !== callerId &&
      !(await this.isBranchClinicianFor(
        callerId,
        clinicId,
        appt.patientId,
        appt.familyMemberId,
      ))
    ) {
      throw new ForbiddenException(
        'You are not treating this patient at this clinic',
      );
    }
    return appt;
  }

  /** Shared by everything that acts on one note: find the note + the same owner/junior-doctor check as everywhere else in this file. */
  async getAuthorizedNote(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ) {
    const [row] = await this.db
      .select({
        note: clinicalNotes,
        appointmentClinicId: appointments.clinicId,
        subjectType: appointments.subjectType,
        familyMemberId: appointments.familyMemberId,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .where(eq(clinicalNotes.appointmentId, appointmentId))
      .limit(1);
    if (!row || row.appointmentClinicId !== clinicId) {
      throw new NotFoundException('Clinical note not found');
    }
    if (
      row.note.practitionerId !== callerId &&
      !(await this.isBranchClinicianFor(
        callerId,
        clinicId,
        row.note.patientId,
        row.familyMemberId,
      ))
    ) {
      throw new NotFoundException('Clinical note not found');
    }
    return row;
  }

  getPrescriptionItems(clinicalNoteId: string) {
    return this.db
      .select({
        id: prescriptionItems.id,
        drugName: prescriptionItems.drugName,
        dosage: prescriptionItems.dosage,
        frequency: prescriptionItems.frequency,
        duration: prescriptionItems.duration,
        instructions: prescriptionItems.instructions,
        directionsUr: prescriptionItems.directionsUr,
      })
      .from(prescriptionItems)
      .where(eq(prescriptionItems.clinicalNoteId, clinicalNoteId))
      .orderBy(asc(prescriptionItems.sortOrder));
  }

  async getPrescription(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ) {
    const { note } = await this.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    return this.getPrescriptionItems(note.id);
  }

  /** What the patient is already taking, for the prescription form to check each line against. */
  async listCurrentMedicines(
    callerId: string,
    clinicId: string,
    appointmentId: string,
  ): Promise<CurrentMedicine[]> {
    const { note, subjectType, familyMemberId } = await this.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    const summary = await this.medicalSummaryService.get(
      note.patientId,
      subjectType,
      familyMemberId ?? undefined,
    );
    return this.currentMedicines.listFor(
      clinicId,
      { patientId: note.patientId, familyMemberId },
      appointmentId,
      summary?.activeMedications ?? [],
    );
  }

  /**
   * Replaces the whole prescription for a visit. Refused if a line repeats
   * another, or a medicine the patient is already on, until the prescriber
   * says they've seen that (repeatedMedicines in @careconnect/validation).
   *
   * Flags medicines that may not be safe with the allergies recorded for the
   * patient (or family member): the same medicine, the same family, or a
   * related one (matchAllergies in @careconnect/validation). It knows common
   * names and brands, not every one, so it warns rather than refuses: the
   * prescriber confirms they've checked the allergies.
   */
  async savePrescription(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    input: SavePrescriptionInput,
  ) {
    const { note, subjectType, familyMemberId } = await this.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    const awaitingCosign =
      input.items.length > 0 &&
      !(await this.signsWithoutCosign(callerId, clinicId));

    const summary = await this.medicalSummaryService.get(
      note.patientId,
      subjectType,
      familyMemberId ?? undefined,
    );
    if (input.items.length > 0) {
      const seen = input.repeatsSeen ?? [];
      const repeats = repeatedMedicines(
        input.items.map((i) => i.drugName),
        await this.currentMedicines.listFor(
          clinicId,
          { patientId: note.patientId, familyMemberId },
          appointmentId,
          summary?.activeMedications ?? [],
        ),
      ).filter(
        (r) =>
          !seen.some(
            (s) => s.drugName === r.drugName && s.other === r.other.name,
          ),
      );
      if (repeats.length > 0) {
        throw new ConflictException({
          code: 'repeated_medicine',
          message: 'The patient is already on one of these medicines',
        });
      }
    }
    const allergyWarnings = allergyMatches(
      input.items.map((i) => i.drugName),
      summary?.allergies ?? [],
    );

    await this.db.transaction(async (tx) => {
      await tx
        .delete(prescriptionItems)
        .where(eq(prescriptionItems.clinicalNoteId, note.id));
      if (input.items.length > 0) {
        await tx.insert(prescriptionItems).values(
          input.items.map((item, i) => ({
            clinicalNoteId: note.id,
            ...item,
            sortOrder: i,
          })),
        );
      }
      // Any change starts over: an earlier co-sign covered the old items.
      await tx
        .update(clinicalNotes)
        .set({
          prescribedBy: input.items.length > 0 ? callerId : null,
          prescriptionAwaitingCosign: awaitingCosign,
          prescriptionCosignedBy: null,
          prescriptionCosignedAt: null,
          prescriptionReturnedAt: null,
          prescriptionReturnedBy: null,
          prescriptionReturnReason: null,
          updatedAt: new Date(),
        })
        .where(eq(clinicalNotes.id, note.id));
    });
    if (awaitingCosign) {
      this.eventEmitter.emit(
        EVENT_PRESCRIPTION_AWAITING_COSIGN,
        new PrescriptionAwaitingCosignEvent(clinicId, appointmentId, callerId),
      );
    }
    const items = await this.getPrescriptionItems(note.id);
    return { items, allergyWarnings, awaitingCosign };
  }

  /** The owner's queue: prescriptions at this branch waiting for their co-sign, oldest first. */
  async listAwaitingCosign(clinicId: string) {
    return this.db
      .select({
        appointmentId: appointments.id,
        scheduledStart: appointments.scheduledStart,
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        prescribedByName: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName}, ${authUsers.email})`,
        updatedAt: clinicalNotes.updatedAt,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(practitioners, eq(practitioners.id, clinicalNotes.prescribedBy))
      .leftJoin(
        clinicStaff,
        and(
          eq(clinicStaff.userId, clinicalNotes.prescribedBy),
          eq(clinicStaff.clinicId, clinicId),
        ),
      )
      .leftJoin(authUsers, eq(authUsers.id, clinicalNotes.prescribedBy))
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          eq(clinicalNotes.prescriptionAwaitingCosign, true),
          // Sent back: it's the prescriber's move.
          isNull(clinicalNotes.prescriptionReturnedAt),
        ),
      )
      .orderBy(asc(clinicalNotes.updatedAt));
  }

  /** The same save sent again, its first reply lost: it's already in. */
  private async alreadySaved(appointmentId: string, sent: object) {
    const [note] = await this.db
      .select()
      .from(clinicalNotes)
      .where(eq(clinicalNotes.appointmentId, appointmentId))
      .limit(1);
    const same =
      note &&
      !note.signedAt &&
      Object.entries(sent).every(
        ([key, value]) =>
          value === undefined ||
          isDeepStrictEqual(note[key as keyof typeof note], value),
      );
    if (same) return note;
    throw await this.whyNotDraft(appointmentId);
  }
}
