import { Module } from '@nestjs/common';
import { AlertRulesService } from './alert-rules.service';
import { PatientMergeService } from './patient-merge.service';

/**
 * On its own so the cron can check for missed doses without all of ClinicModule,
 * which has the routes.
 */
@Module({
  providers: [AlertRulesService, PatientMergeService],
  exports: [AlertRulesService],
})
export class AlertRulesModule {}
