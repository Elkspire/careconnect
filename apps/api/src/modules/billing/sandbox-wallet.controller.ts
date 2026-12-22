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
import { SandboxApproveDto, SandboxCardDto } from './billing.dto';
import { BillingService } from './billing.service';
import { PatientBillsService } from './patient-bills.service';
import {
  SANDBOX_DECLINE_MPIN,
  WALLET_GATEWAY,
  type WalletGateway,
} from './wallet-gateway';

export { SANDBOX_DECLINE_MPIN };

/** A patient's payment in the app (OP-…), not a desk's request (JC-… / EP-…). */
const isOnline = (ref: string) => ref.startsWith('OP-');

/**
 * The sandbox gateway's test pages: play the patient's phone for a
 * JazzCash / Easypaisa request (the desk's, or one made in the app), and
 * the card provider's page. Public (the patient isn't signed in to their
 * wallet or bank here); the unguessable reference in the link is the
 * permission. Gone unless the sandbox is the gateway.
 */
@Controller('payments/sandbox')
@Public()
export class SandboxWalletController {
  constructor(
    private readonly billing: BillingService,
    private readonly bills: PatientBillsService,
    @Inject(WALLET_GATEWAY) private readonly gateway: WalletGateway,
  ) {}

  private assertSandbox() {
    if (this.gateway.name !== 'sandbox') throw new NotFoundException();
  }

  @Get(':ref')
  show(@Param('ref') ref: string) {
    this.assertSandbox();
    return isOnline(ref)
      ? this.bills.sandboxPayment(ref)
      : this.billing.sandboxRequest(ref);
  }

  @Post(':ref/approve')
  @HttpCode(200)
  async approve(@Param('ref') ref: string, @Body() body: SandboxApproveDto) {
    this.assertSandbox();
    if (isOnline(ref)) {
      return { status: await this.bills.sandboxWallet(ref, body) };
    }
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
    if (isOnline(ref)) {
      const shown = await this.bills.sandboxPayment(ref);
      return {
        status:
          shown.method === 'card'
            ? await this.bills.sandboxCard(ref, null)
            : await this.bills.sandboxWallet(ref, null),
      };
    }
    await this.billing.sandboxRequest(ref);
    const status = await this.billing.resolveRequest(ref, {
      approved: false,
      reason: 'The patient declined',
    });
    return { status };
  }

  /** The card page's Pay: a test card and the bank's test code. */
  @Post(':ref/card')
  @HttpCode(200)
  async card(@Param('ref') ref: string, @Body() body: SandboxCardDto) {
    this.assertSandbox();
    if (!isOnline(ref)) throw new NotFoundException();
    return { status: await this.bills.sandboxCard(ref, body) };
  }
}
