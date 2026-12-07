import { Module } from '@nestjs/common';
import { PatientsModule } from '../patients/patients.module';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { ClinicScheduleController } from './clinic-schedule.controller';
import { ClinicScheduleService } from './clinic-schedule.service';
import { NoShowService } from './no-show.service';

@Module({
  imports: [PatientsModule],
  controllers: [BookingController, ClinicScheduleController],
  providers: [BookingService, ClinicScheduleService, NoShowService],
  exports: [NoShowService],
})
export class BookingModule {}
