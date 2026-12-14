import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { ClaimsService } from './claims.service';
import { SandboxWalletController } from './sandbox-wallet.controller';
import { walletGatewayProvider } from './wallet-gateway';

@Module({
  controllers: [BillingController, SandboxWalletController],
  providers: [BillingService, ClaimsService, walletGatewayProvider],
  // The queue asks it what a visit still owes before finishing it.
  exports: [BillingService],
})
export class BillingModule {}
