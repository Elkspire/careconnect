import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { SandboxApproveDto } from './billing.dto';
import { BillingService } from './billing.service';
import { WALLET_GATEWAY, type WalletGateway } from './wallet-gateway';

/** The sandbox MPIN that fails, so the "not enough balance" path can be tried. */
export const SANDBOX_DECLINE_MPIN = '0000';

/**
 * The sandbox gateway's test page: plays the patient's phone for a
 * JazzCash / Easypaisa request. Public (the patient isn't signed in to
 * CareConnect, and neither is their wallet); the unguessable reference in
 * the link is the permission. Gone unless the sandbox is the gateway.
 */
@Controller('payments/sandbox')
@Public()
export class SandboxWalletController {
  constructor(
    private readonly billing: BillingService,
    @Inject(WALLET_GATEWAY) private readonly gateway: WalletGateway,
  ) {}

  private assertSandbox() {
    if (this.gateway.name !== 'sandbox') throw new NotFoundException();
  }

  @Get(':ref')
  show(@Param('ref') ref: string) {
    this.assertSandbox();
    return this.billing.sandboxRequest(ref);
  }

  @Post(':ref/approve')
  @HttpCode(200)
  async approve(@Param('ref') ref: string, @Body() body: SandboxApproveDto) {
    this.assertSandbox();
    await this.billing.sandboxRequest(ref);
    const status = await this.billing.resolveRequest(
      ref,
      body.mpin === SANDBOX_DECLINE_MPIN
        ? { approved: false, reason: 'Not enough balance in the wallet' }
        : { approved: true },
    );
    return { status };
  }

  @Post(':ref/decline')
  @HttpCode(200)
  async decline(@Param('ref') ref: string) {
    this.assertSandbox();
    await this.billing.sandboxRequest(ref);
    const status = await this.billing.resolveRequest(ref, {
      approved: false,
      reason: 'The patient declined',
    });
    return { status };
  }
}
