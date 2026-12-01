import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { deviceToken } from '../../common/guards/clinic-role.guard';
import { requestOrigin } from '../../common/util/request-origin';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import {
  CheckRoleEligibilityQueryDto,
  VerifyAuthenticatorDto,
} from './auth.dto';
import { SecondStepService } from './second-step.service';
import { AccountService, type DeletionPreview } from './account.service';
import { AuthService, type LoginRole, type MeResponse } from './auth.service';

@Controller()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly accountService: AccountService,
    private readonly secondStep: SecondStepService,
  ) {}

  /** Profile-bootstrap: tells the web/mobile client whether this session is a patient, a practitioner, and/or clinic staff, and where to route/onboard them. */
  @Get('me')
  async getMe(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
  ): Promise<MeResponse> {
    const profile = await this.authService.getMe(user.id, deviceToken(request));
    return { id: user.id, phone: user.phone, email: user.email, ...profile };
  }

  /** Called by the web app right after sign-in: puts it on the audit trail of each branch the caller works at. */
  @Post('me/sign-ins')
  @HttpCode(204)
  async recordSignIn(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
  ): Promise<void> {
    await this.authService.recordAccessEvent(
      user.id,
      requestOrigin(request),
      'create',
      'session',
    );
  }

  /** Whether the caller has set up an authenticator app for the second sign-in step. */
  @Get('me/authenticator')
  authenticatorStatus(@CurrentUser() user: AuthenticatedUser) {
    return this.secondStep.status(user.id);
  }

  /** Starts setting one up: a new secret, and the otpauth:// link its QR code shows. */
  @Post('me/authenticator')
  startAuthenticatorSetup(@CurrentUser() user: AuthenticatedUser) {
    return this.secondStep.startSetup(user.id);
  }

  /** A code from the app: remembers this device for the second sign-in step. */
  @Post('me/authenticator/verify')
  verifyAuthenticator(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Body() body: VerifyAuthenticatorDto,
  ) {
    return this.secondStep.verify(user.id, body.code, requestOrigin(request));
  }

  /** What deleting this account would remove — drives the confirmation page's wording. */
  @Get('me/deletion-preview')
  getDeletionPreview(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DeletionPreview> {
    return this.accountService.preview(user.id);
  }

  /** Permanently deletes the caller's own account (see AccountService). */
  @Delete('me')
  @HttpCode(204)
  async deleteMe(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.accountService.deleteAccount(user.id);
  }

  /** Lets the login page check a role pick against a phone number before sending an OTP. No account yet is eligible, except for the staff role. */
  @Get('auth/check-role')
  @Public()
  checkRoleEligibility(
    @Query() query: CheckRoleEligibilityQueryDto,
  ): Promise<{ ok: boolean; suggestedRole?: LoginRole }> {
    return this.authService.checkRoleEligibility(query.phone, query.role);
  }
}
