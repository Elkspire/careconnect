import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ScheduledEmailsController } from './scheduled-emails.controller';
import { ScheduledEmailsService } from './scheduled-emails.service';

@Module({
  imports: [NotificationsModule],
  controllers: [ScheduledEmailsController],
  providers: [ScheduledEmailsService],
})
export class ScheduledEmailsModule {}
