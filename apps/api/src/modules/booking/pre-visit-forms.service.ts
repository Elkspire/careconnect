import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { redFlagsIn } from '@careconnect/shared-types';
import type { PreVisitFormAnswers } from '@careconnect/validation';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { appointments, preVisitForms } from '../../common/database/schema';
import { AlertRulesService } from '../clinic/alert-rules.service';
import {
  EVENT_RED_FLAG_REPORTED,
  RedFlagReportedEvent,
} from '../notifications/events';
import { isActiveStatus } from './booking.service';

/**
 * The patient's side of the pre-visit form: theirs and their family's
 * appointments only. The clinic reads it through ClinicalService, which
 * checks who treats the patient and puts the look on the audit trail.
 */
@Injectable()
export class PreVisitFormsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly alerts: AlertRulesService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** `form` is null until it's sent. */
  async get(callerId: string, appointmentId: string) {
    await this.ownAppointment(callerId, appointmentId);
    const [form] = await this.db
      .select()
      .from(preVisitForms)
      .where(eq(preVisitForms.appointmentId, appointmentId))
      .limit(1);
    return { form: form ?? null };
  }

  /** Sending it again replaces it, until the visit is over. A red flag alerts the clinic. */
  async save(
    callerId: string,
    appointmentId: string,
    answers: PreVisitFormAnswers,
  ) {
    const visit = await this.ownAppointment(callerId, appointmentId);
    if (!isActiveStatus(visit.status)) {
      throw new ConflictException('This visit is over or was cancelled');
    }
    const values = { ...answers, submittedAt: new Date() };
    const flags = redFlagsIn(answers.symptoms);
    const record = flags.length > 0 ? await this.alerts.recordFor(visit) : null;
    const { form, alerted } = await this.db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(preVisitForms)
        .values({ appointmentId, ...values })
        .onConflictDoUpdate({
          target: preVisitForms.appointmentId,
          set: values,
        })
        .returning({ submittedAt: preVisitForms.submittedAt });
      return {
        form: saved!,
        alerted:
          record !== null &&
          (await this.alerts.raiseRedFlags(tx, appointmentId, record, flags)),
      };
    });
    if (alerted) {
      await this.eventEmitter.emitAsync(
        EVENT_RED_FLAG_REPORTED,
        new RedFlagReportedEvent(
          visit.clinicId,
          appointmentId,
          visit.practitionerId,
        ),
      );
    }
    return form;
  }

  private async ownAppointment(callerId: string, appointmentId: string) {
    const [row] = await this.db
      .select({
        status: appointments.status,
        clinicId: appointments.clinicId,
        practitionerId: appointments.practitionerId,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.patientId, callerId),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Appointment not found');
    return row;
  }
}
