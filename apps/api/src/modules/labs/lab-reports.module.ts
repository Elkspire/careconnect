import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { LabReportsService } from './lab-reports.service';
import { PatientLabReportsController } from './patient-lab-reports.controller';

@Module({
  imports: [NotificationsModule],
  controllers: [PatientLabReportsController],
  providers: [LabReportsService],
  exports: [LabReportsService],
})
export class LabReportsModule {}
