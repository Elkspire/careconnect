import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { MedicationsService } from './medications.service';
import { PatientMedicationsController } from './patient-medications.controller';
import { RefillReminderService } from './refill-reminder.service';

@Module({
  imports: [NotificationsModule],
  controllers: [PatientMedicationsController],
  providers: [MedicationsService, RefillReminderService],
  exports: [MedicationsService, RefillReminderService],
})
export class MedicationsModule {}
