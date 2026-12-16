import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  repeatedMedicines,
  type ReturnPrescriptionInput,
} from '@careconnect/validation';
import { and, asc, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinicalNotes,
  clinicStaff,
  familyMembers,
  patients,
  prescriptionItems,
} from '../../common/database/schema';
import { staffNameAt } from '../../common/database/staff-name';
import { MedicalSummaryService } from '../medical-summary/medical-summary.service';
import {
  EVENT_PRESCRIPTION_RETURNED,
  PrescriptionReturnedEvent,
} from '../notifications/events';
import { allergyMatches, ClinicalService } from './clinical.service';
import { CurrentMedicinesService } from './current-medicines.service';

/** A prescription as it was on screen: its lines' ids change with every save. */
const sameItems = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * Prescriptions waiting for the owner. They co-sign one, which sends it to
 * the patient, or send it back with a reason, which leaves it waiting until
 * the prescriber changes it. Either way they decide on the lines they were
 * looking at: if those have changed since, it's refused.
 */
@Injectable()
export class CosignQueueService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly clinical: ClinicalService,
    private readonly medicalSummaries: MedicalSummaryService,
    private readonly currentMedicines: CurrentMedicinesService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Everything waiting or sent back, oldest first: all of it for the owner, else the caller's own. */
  async list(callerId: string, clinicId: string) {
    const [staff] = await this.db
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
    const canDecide = staff?.role === 'owner';
    const rows = await this.db
      .select({
        noteId: clinicalNotes.id,
        appointmentId: appointments.id,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        subjectType: appointments.subjectType,
        scheduledStart: appointments.scheduledStart,
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        mrn: sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
        dob: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.dob} else ${familyMembers.dob} end`,
        gender: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.gender} else ${familyMembers.gender} end`,
        diagnosis: clinicalNotes.diagnosis,
        diagnosisCodes: clinicalNotes.diagnosisCodes,
        prescribedByName: staffNameAt(clinicId, clinicalNotes.prescribedBy),
        returnedAt: clinicalNotes.prescriptionReturnedAt,
        returnedByName: staffNameAt(
          clinicId,
          clinicalNotes.prescriptionReturnedBy,
        ),
        returnReason: clinicalNotes.prescriptionReturnReason,
        // Saving a prescription replaces its lines, so this is when it was written.
        writtenAt: sql<Date>`(select min(${prescriptionItems.createdAt}) from ${prescriptionItems} where ${prescriptionItems.clinicalNoteId} = ${clinicalNotes.id})`,
      })
      .from(clinicalNotes)
      .innerJoin(appointments, eq(appointments.id, clinicalNotes.appointmentId))
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          eq(clinicalNotes.prescriptionAwaitingCosign, true),
          canDecide ? undefined : eq(clinicalNotes.prescribedBy, callerId),
        ),
      )
      .orderBy(asc(clinicalNotes.updatedAt));

    const prescriptions = await Promise.all(
      rows.map(async ({ noteId, subjectType, ...row }) => {
        // A junior doctor no longer assigned to the patient can't see them.
        if (
          !canDecide &&
          !(await this.clinical.isBranchClinicianFor(
            callerId,
            clinicId,
            row.patientId,
            row.familyMemberId,
          ))
        ) {
          return null;
        }
        const [items, summary] = await Promise.all([
          this.clinical.getPrescriptionItems(noteId),
          this.medicalSummaries.get(
            row.patientId,
            subjectType,
            row.familyMemberId ?? undefined,
          ),
        ]);
        const drugNames = items.map((i) => i.drugName);
        const allergies = summary?.allergies ?? [];
        return {
          ...row,
          items,
          allergies,
          allergyWarnings: allergyMatches(drugNames, allergies),
          repeats: repeatedMedicines(
            drugNames,
            await this.currentMedicines.listFor(
              clinicId,
              row,
              row.appointmentId,
              summary?.activeMedications ?? [],
            ),
          ),
        };
      }),
    );
    return {
      canDecide,
      prescriptions: prescriptions.filter((p) => p !== null),
    };
  }

  /** The owner approves it: from now on the patient sees it. */
  async cosign(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    itemIds: string[],
  ) {
    const cosignedAt = new Date();
    const note = await this.decide(callerId, clinicId, appointmentId, itemIds, {
      prescriptionAwaitingCosign: false,
      prescriptionCosignedBy: callerId,
      prescriptionCosignedAt: cosignedAt,
      prescriptionReturnedAt: null,
      prescriptionReturnedBy: null,
      prescriptionReturnReason: null,
    });
    return {
      appointmentId,
      patientId: note.patientId,
      prescriptionCosignedAt: cosignedAt,
    };
  }

  async sendBack(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    { itemIds, reason }: ReturnPrescriptionInput,
  ) {
    const note = await this.decide(callerId, clinicId, appointmentId, itemIds, {
      prescriptionReturnedAt: new Date(),
      prescriptionReturnedBy: callerId,
      prescriptionReturnReason: reason,
    });
    if (note.prescribedBy) {
      this.eventEmitter.emit(
        EVENT_PRESCRIPTION_RETURNED,
        new PrescriptionReturnedEvent(
          clinicId,
          appointmentId,
          note.prescribedBy,
        ),
      );
    }
    return { appointmentId, patientId: note.patientId };
  }

  private async decide(
    callerId: string,
    clinicId: string,
    appointmentId: string,
    itemIds: string[],
    set: Partial<typeof clinicalNotes.$inferInsert>,
  ) {
    const { note } = await this.clinical.getAuthorizedNote(
      callerId,
      clinicId,
      appointmentId,
    );
    return this.db.transaction(async (tx) => {
      // Locked: saving the prescription changes this row too, so it can't
      // change between the check and the co-sign.
      const [current] = await tx
        .select({
          patientId: clinicalNotes.patientId,
          prescribedBy: clinicalNotes.prescribedBy,
          awaiting: clinicalNotes.prescriptionAwaitingCosign,
        })
        .from(clinicalNotes)
        .where(eq(clinicalNotes.id, note.id))
        .for('update');
      if (!current?.awaiting) {
        throw new ConflictException({
          code: 'not_awaiting_cosign',
          message: 'This prescription is not waiting for a co-sign',
        });
      }
      const items = await tx
        .select({ id: prescriptionItems.id })
        .from(prescriptionItems)
        .where(eq(prescriptionItems.clinicalNoteId, note.id));
      if (
        !sameItems(
          items.map((i) => i.id),
          itemIds,
        )
      ) {
        throw new ConflictException({
          code: 'prescription_changed',
          message: 'This prescription has changed; reload to see it',
        });
      }
      await tx
        .update(clinicalNotes)
        .set(set)
        .where(eq(clinicalNotes.id, note.id));
      return current;
    });
  }
}
