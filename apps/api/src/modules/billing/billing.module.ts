import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { ClaimsService } from './claims.service';
import { SandboxWalletController } from './sandbox-wallet.controller';
import { walletGatewayProvider } from './wallet-gateway';

@Module({
  controllers: [BillingController, SandboxWalletController],
  providers: [BillingService, ClaimsService, walletGatewayProvider],
})
export class BillingModule {}
