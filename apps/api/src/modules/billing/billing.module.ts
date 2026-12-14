import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';

@Module({
  controllers: [BillingController],
  providers: [BillingService],
  // The queue asks it what a visit still owes before finishing it.
  exports: [BillingService],
})
export class BillingModule {}
