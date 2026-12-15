import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  authUsers,
  patients,
} from '../../common/database/schema';
import { maskEmail } from '../../common/util/mask';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
import { BillingService } from './billing.service';

/** The receipt's "Send by email". */
@Injectable()
export class ReceiptsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly billing: BillingService,
    private readonly notifications: NotificationDispatcher,
  ) {}

  /**
   * Emails one payment's receipt to the email on the patient's record, else
   * their sign-in email (a family member's goes to the account holder). The
   * services aren't listed: an inbox can be shared. Not held for quiet
   * hours: they're at the desk.
   */
  async send(clinicId: string, invoiceId: string, paymentId: string) {
    const invoice = await this.billing.invoice(clinicId, invoiceId);
    const payment = invoice.payments.find((p) => p.id === paymentId);
    if (!payment) throw new NotFoundException('Payment not found');
    const [contact] = await this.db
      .select({
        patientId: patients.id,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(eq(appointments.id, invoice.appointmentId))
      .limit(1);
    if (!contact?.email) {
      throw new ConflictException({
        code: 'no_email',
        message: 'No email on file for this patient',
      });
    }

    const results = await this.notifications.dispatch({
      eventType: 'billing.receipt_sent',
      templateKey: 'payment_receipt',
      recipient: { userId: contact.patientId, email: contact.email },
      payload: {
        clinicName: invoice.issuer.name,
        ntn: invoice.issuer.ntn ?? '',
        receipt: `RCP-${String(payment.number).padStart(6, '0')}`,
        patientName: invoice.patientFullName,
        amount: String(payment.amount),
        method: payment.method,
        when: payment.receivedAt.toLocaleString('en-GB', {
          timeZone: 'Asia/Karachi',
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
      },
      locale: toNotificationLocale(contact.locale),
      relatedAppointmentId: invoice.appointmentId,
      clinicId,
      bypassQuietHours: true,
      channels: ['email'],
    });
    if (results[0]?.status !== 'sent') {
      throw new ServiceUnavailableException({
        code: 'receipt_not_sent',
        message: 'The receipt could not be sent',
      });
    }
    return { sentTo: maskEmail(contact.email) };
  }
}
