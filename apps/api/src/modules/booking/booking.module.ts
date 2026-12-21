import { Module } from '@nestjs/common';
import { AlertRulesModule } from '../clinic/alert-rules.module';
import { PatientsModule } from '../patients/patients.module';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { ClinicScheduleController } from './clinic-schedule.controller';
import { ClinicScheduleService } from './clinic-schedule.service';
import { NoShowService } from './no-show.service';
import { PreVisitFormsService } from './pre-visit-forms.service';

@Module({
  imports: [PatientsModule, AlertRulesModule],
  controllers: [BookingController, ClinicScheduleController],
  providers: [
    BookingService,
    ClinicScheduleService,
    NoShowService,
    PreVisitFormsService,
  ],
  exports: [NoShowService],
})
export class BookingModule {}
