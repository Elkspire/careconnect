import { Module } from '@nestjs/common';
import { EmailAdapter } from './channels/email.adapter';
import { ExpoPushAdapter } from './channels/expo-push.adapter';
import { InAppAdapter } from './channels/in-app.adapter';
import { PushAdapter } from './channels/push.adapter';
import { SmsAdapter } from './channels/sms.adapter';
import { WhatsAppAdapter } from './channels/whatsapp.adapter';
import { NotificationDispatcher } from './notification-dispatcher.service';
import { NotificationListenerService } from './notification-listener.service';
import { NotificationsController } from './notifications.controller';
import { ReminderService } from './reminder.service';
import { PreVisitFormReminderService } from './pre-visit-form-reminder.service';
import { NotificationQueueService } from './notification-queue.service';
import { DeliveryProblemsController } from './delivery-problems.controller';

@Module({
  controllers: [NotificationsController, DeliveryProblemsController],
  providers: [
    SmsAdapter,
    WhatsAppAdapter,
    PushAdapter,
    ExpoPushAdapter,
    InAppAdapter,
    EmailAdapter,
    NotificationDispatcher,
    NotificationListenerService,
    ReminderService,
    PreVisitFormReminderService,
    NotificationQueueService,
  ],
  exports: [
    NotificationDispatcher,
    ReminderService,
    PreVisitFormReminderService,
    NotificationQueueService,
  ],
})
export class NotificationsModule {}
