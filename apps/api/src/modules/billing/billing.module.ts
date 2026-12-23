import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { ClaimsService } from './claims.service';
import { DayCloseService } from './day-close.service';
import { onlineGatewayProvider } from './online-gateway';
import { PatientBillsController } from './patient-bills.controller';
import { PatientBillsService } from './patient-bills.service';
import { webhookVerifiersProvider } from './payment-webhooks';
import {
  AdminPaymentsController,
  PaymentWebhooksController,
} from './payment-webhooks.controller';
import { PaymentWebhooksService } from './payment-webhooks.service';
import { PrepaymentsController } from './prepayments.controller';
import { PrepaymentsService } from './prepayments.service';
import { ReceiptsService } from './receipts.service';
import { RefundsService } from './refunds.service';
import { SandboxWalletController } from './sandbox-wallet.controller';
import { sehatCardGatewayProvider } from './sehat-card';
import { WAITING_WEBHOOKS } from './settlement';
import { walletGatewayProvider } from './wallet-gateway';

@Module({
  imports: [NotificationsModule],
  controllers: [
    BillingController,
    PatientBillsController,
    PrepaymentsController,
    PaymentWebhooksController,
    AdminPaymentsController,
    SandboxWalletController,
  ],
  providers: [
    BillingService,
    ClaimsService,
    DayCloseService,
    PatientBillsService,
    PaymentWebhooksService,
    PrepaymentsService,
    // The billing services reach it at call time, by this token.
    { provide: WAITING_WEBHOOKS, useExisting: PaymentWebhooksService },
    webhookVerifiersProvider,
    ReceiptsService,
    RefundsService,
    walletGatewayProvider,
    onlineGatewayProvider,
    sehatCardGatewayProvider,
  ],
  // The queue asks it what a visit still owes before finishing it.
  exports: [BillingService],
})
export class BillingModule {}
