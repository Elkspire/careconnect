import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { ClaimsService } from './claims.service';
import { DayCloseService } from './day-close.service';
import { ReceiptsService } from './receipts.service';
import { RefundsService } from './refunds.service';
import { SandboxWalletController } from './sandbox-wallet.controller';
import { walletGatewayProvider } from './wallet-gateway';

@Module({
  imports: [NotificationsModule],
  controllers: [BillingController, SandboxWalletController],
  providers: [
    BillingService,
    ClaimsService,
    DayCloseService,
    ReceiptsService,
    RefundsService,
    walletGatewayProvider,
  ],
  // The queue asks it what a visit still owes before finishing it.
  exports: [BillingService],
})
export class BillingModule {}
