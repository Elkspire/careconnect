import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  type RawBodyRequest,
  UseGuards,
} from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AdminGuard } from '../../common/guards/admin.guard';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { MatchWebhookDto } from './billing.dto';
import {
  type PaymentKind,
  PaymentWebhooksService,
} from './payment-webhooks.service';

/**
 * Where payment gateways send their answers. Public: the gateway signs
 * each one instead, and an unsigned or stale one is refused (401) with
 * nothing kept. 200 tells the gateway to stop retrying, including for a
 * webhook it has sent before.
 */
@Controller('payments/webhooks')
@Public()
export class PaymentWebhooksController {
  constructor(private readonly webhooks: PaymentWebhooksService) {}

  @Post(':provider')
  @HttpCode(200)
  receive(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: IncomingHttpHeaders,
  ) {
    return this.webhooks.receive(provider, req.rawBody, headers);
  }
}

/** CareConnect admins: webhooks that need a person, and refunds. */
@Controller('admin/payments')
@UseGuards(AdminGuard)
export class AdminPaymentsController {
  constructor(private readonly webhooks: PaymentWebhooksService) {}

  @Get()
  overview() {
    return this.webhooks.overview();
  }

  @Post('webhooks/:eventId/match')
  @HttpCode(200)
  match(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() body: MatchWebhookDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.webhooks.match(eventId, body.reference, user.id);
  }

  @Post('webhooks/:eventId/dismiss')
  @HttpCode(200)
  dismiss(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.webhooks.dismiss(eventId, user.id);
  }

  @Post('refunds/:kind/:id/retry')
  @HttpCode(200)
  retry(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.webhooks.retryRefund(this.kindOf(kind), id);
  }

  private kindOf(kind: string): PaymentKind {
    if (kind === 'request' || kind === 'online') return kind;
    throw new NotFoundException('Refund not found');
  }
}
