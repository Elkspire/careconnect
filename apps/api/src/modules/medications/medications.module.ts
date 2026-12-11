import { Module } from '@nestjs/common';
import { MedicationsService } from './medications.service';
import { PatientMedicationsController } from './patient-medications.controller';

@Module({
  controllers: [PatientMedicationsController],
  providers: [MedicationsService],
  exports: [MedicationsService],
})
export class MedicationsModule {}
