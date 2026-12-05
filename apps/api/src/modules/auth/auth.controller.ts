import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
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
  SetPinDto,
  UnlockDto,
  VerifyAuthenticatorDto,
} from './auth.dto';
import { SecondStepService } from './second-step.service';
import { ScreenLockService } from './screen-lock.service';
import { AccountService, type DeletionPreview } from './account.service';
import { AuthService, type LoginRole, type MeResponse } from './auth.service';

@Controller()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly accountService: AccountService,
    private readonly secondStep: SecondStepService,
    private readonly screenLock: ScreenLockService,
  ) {}

  /** Sets or changes the caller's lock-screen PIN (from an unlocked session). */
  @Put('me/pin')
  @HttpCode(204)
  async setPin(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Body() body: SetPinDto,
  ): Promise<void> {
    await this.screenLock.setPin(
      user.id,
      user.sessionId,
      body.pin,
      requestOrigin(request),
    );
  }

  /** Locks this sign-in session's screen (the front desk's Lock, or 10 idle minutes). */
  @Post('me/lock')
  @HttpCode(204)
  async lock(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
  ): Promise<void> {
    await this.screenLock.lock(user.id, user.sessionId, requestOrigin(request));
  }

  /** The PIN pad: unlocks this session, or signs it out after too many wrong PINs. */
  @Post('me/unlock')
  @HttpCode(200)
  unlock(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Body() body: UnlockDto,
  ) {
    const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    return this.screenLock.unlock(
      user.id,
      user.sessionId,
      body.pin,
      token,
      requestOrigin(request),
    );
  }

  /** Profile-bootstrap: tells the web/mobile client whether this session is a patient, a practitioner, and/or clinic staff, and where to route/onboard them. */
  @Get('me')
  async getMe(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
  ): Promise<MeResponse> {
    const [profile, hasPin, screenLocked] = await Promise.all([
      this.authService.getMe(user.id, deviceToken(request)),
      this.screenLock.hasPin(user.id),
      this.screenLock.isLocked(user.sessionId),
    ]);
    return {
      id: user.id,
      phone: user.phone,
      email: user.email,
      hasPin,
      screenLocked,
      ...profile,
    };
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
    return this.authService.checkRoleEligibility(query.email, query.role);
  }
}
