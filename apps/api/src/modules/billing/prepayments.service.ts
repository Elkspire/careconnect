import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { appointments } from '../../common/database/schema';
import {
  AppointmentBookedEvent,
  AppointmentRequestedEvent,
  EVENT_APPOINTMENT_BOOKED,
  EVENT_APPOINTMENT_REQUESTED,
  EVENT_PREPAID_VISIT_CONFIRMED,
  EVENT_PREPAYMENT_SWEEP,
  EVENT_VISITS_CANCELLED,
  PrepaidVisitConfirmedEvent,
  VisitsCancelledEvent,
} from '../notifications/events';
import { RefundsService } from './refunds.service';

/**
 * Visits paid for as they're booked (a visit type the doctor set to "paid
 * when booked"), around the payment itself (PatientBillsService.prepay and
 * settle): telling everyone once it's paid, and sending the money back
 * when such a visit is cancelled. See docs/payment-webhooks.md.
 */
@Injectable()
export class PrepaymentsService {
  private readonly logger = new Logger(PrepaymentsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly refunds: RefundsService,
    private readonly events: EventEmitter2,
  ) {}

  /** Paid: now it's a booking (or a request), with the usual messages. */
  @OnEvent(EVENT_PREPAID_VISIT_CONFIRMED)
  async onConfirmed(event: PrepaidVisitConfirmedEvent): Promise<void> {
    const [row] = await this.db
      .select()
      .from(appointments)
      .where(eq(appointments.id, event.appointmentId))
      .limit(1);
    if (!row || (row.status !== 'booked' && row.status !== 'requested')) {
      return;
    }
    const appointment = {
      appointmentId: row.id,
      patientId: row.patientId,
      practitionerId: row.practitionerId,
      clinicId: row.clinicId,
      scheduledStart: row.scheduledStart,
    };
    await (row.status === 'requested'
      ? this.events.emitAsync(
          EVENT_APPOINTMENT_REQUESTED,
          new AppointmentRequestedEvent(appointment),
        )
      : this.events.emitAsync(
          EVENT_APPOINTMENT_BOOKED,
          new AppointmentBookedEvent(appointment),
        ));
  }

  /**
   * Cancelled, by anyone: what was paid in the app goes back. Patients
   * can only cancel outside the clinic's cancellation window, so inside it
   * the money stays unless staff refund it.
   */
  @OnEvent(EVENT_VISITS_CANCELLED)
  async onCancelled(event: VisitsCancelledEvent): Promise<void> {
    if (event.appointmentIds.length === 0) return;
    try {
      await this.refunds.refundCancelledVisits(event.appointmentIds, {
        userId: event.actorUserId,
        role: event.actorRole,
      });
    } catch (err) {
      // Never in the way of the cancellation; the sweep tries again.
      this.logger.error(`Refunds after cancelling failed: ${String(err)}`);
    }
  }

  /** Every 5 minutes (the no-show sweep): anything cancelled whose money hasn't gone back. */
  @OnEvent(EVENT_PREPAYMENT_SWEEP)
  async onSweep(): Promise<void> {
    try {
      const ids = await this.refunds.cancelledAwaitingRefund();
      const sent = await this.refunds.refundCancelledVisits(ids, {
        userId: null,
        role: 'system',
      });
      if (sent > 0) {
        this.logger.log(`Refunded ${sent} payment(s) for cancelled visits`);
      }
    } catch (err) {
      this.logger.error(`Prepayment sweep failed: ${String(err)}`);
    }
  }
}
