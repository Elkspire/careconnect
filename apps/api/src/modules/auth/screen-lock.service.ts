import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { MAX_PIN_ATTEMPTS } from '@careconnect/shared-types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { sessionLocks, staffPins } from '../../common/database/schema';
import {
  hashPin,
  isSessionLocked,
  pinMatches,
} from '../../common/security/screen-lock';
import { SUPABASE_ADMIN } from '../../common/supabase/supabase-admin.module';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuthService } from './auth.service';

/**
 * The front desk's lock screen: a staff member's own 4-digit PIN locks and
 * unlocks their sign-in session. While locked, ClinicRoleGuard refuses the
 * session's clinic requests, so reloading the page or calling the API
 * directly doesn't get round it. Five wrong PINs sign the session out.
 */
@Injectable()
export class ScreenLockService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SUPABASE_ADMIN) private readonly supabaseAdmin: SupabaseClient,
    private readonly authService: AuthService,
  ) {}

  async hasPin(userId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ userId: staffPins.userId })
      .from(staffPins)
      .where(eq(staffPins.userId, userId))
      .limit(1);
    return !!row;
  }

  isLocked(sessionId: string | undefined): Promise<boolean> {
    return isSessionLocked(this.db, sessionId);
  }

  private requireSession(sessionId: string | undefined): string {
    if (!sessionId) {
      throw new BadRequestException('This sign-in has no session to lock');
    }
    return sessionId;
  }

  /**
   * Sets or changes the PIN. Only from an unlocked session: whoever is at
   * the screen has already proved who they are (password, or this PIN).
   */
  async setPin(
    userId: string,
    sessionId: string | undefined,
    pin: string,
    origin: RequestOrigin,
  ): Promise<void> {
    if (await this.isLocked(sessionId)) {
      throw new ForbiddenException('Unlock the screen first');
    }
    const pinHash = await hashPin(pin);
    await this.db
      .insert(staffPins)
      .values({ userId, pinHash })
      .onConflictDoUpdate({
        target: staffPins.userId,
        set: { pinHash, updatedAt: new Date() },
      });
    await this.authService.recordAccessEvent(
      userId,
      origin,
      'update',
      'staff_pin',
    );
  }

  /** Locks this session's screen. Unlocking needs a PIN, so one has to be set. */
  async lock(
    userId: string,
    sessionId: string | undefined,
    origin: RequestOrigin,
  ): Promise<void> {
    const session = this.requireSession(sessionId);
    if (!(await this.hasPin(userId))) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'no_pin',
        message: 'Set a PIN before locking the screen',
      });
    }
    const [row] = await this.db
      .insert(sessionLocks)
      .values({ sessionId: session, userId })
      .onConflictDoNothing()
      .returning({ sessionId: sessionLocks.sessionId });
    if (row) {
      await this.authService.recordAccessEvent(
        userId,
        origin,
        'create',
        'screen_lock',
      );
    }
  }

  /**
   * Checks the PIN. Right: the lock is lifted. Wrong: says how many tries
   * are left; the last wrong one signs this session out (the lock stays,
   * so a token another instance still trusts for a minute is refused too).
   */
  async unlock(
    userId: string,
    sessionId: string | undefined,
    pin: string,
    accessToken: string,
    origin: RequestOrigin,
  ): Promise<{ unlocked: true }> {
    const session = this.requireSession(sessionId);
    if (!(await this.isLocked(session))) {
      return { unlocked: true };
    }
    const [stored] = await this.db
      .select({ pinHash: staffPins.pinHash })
      .from(staffPins)
      .where(eq(staffPins.userId, userId))
      .limit(1);
    if (stored && (await pinMatches(pin, stored.pinHash))) {
      await this.db
        .delete(sessionLocks)
        .where(eq(sessionLocks.sessionId, session));
      await this.authService.recordAccessEvent(
        userId,
        origin,
        'delete',
        'screen_lock',
      );
      return { unlocked: true };
    }

    const [row] = await this.db
      .update(sessionLocks)
      .set({ failedAttempts: sql`${sessionLocks.failedAttempts} + 1` })
      .where(eq(sessionLocks.sessionId, session))
      .returning({ failedAttempts: sessionLocks.failedAttempts });
    const attemptsLeft =
      MAX_PIN_ATTEMPTS - (row?.failedAttempts ?? MAX_PIN_ATTEMPTS);
    if (attemptsLeft <= 0) {
      await this.supabaseAdmin.auth.admin
        .signOut(accessToken, 'local')
        .catch(() => undefined);
      await this.authService.recordAccessEvent(
        userId,
        origin,
        'delete',
        'session',
        { reason: 'pin_attempts' },
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.UNAUTHORIZED,
          code: 'pin_attempts_exceeded',
          message: 'Too many wrong PINs. Sign in again with your password.',
        },
        HttpStatus.UNAUTHORIZED,
      );
    }
    throw new BadRequestException({
      statusCode: 400,
      code: 'wrong_pin',
      message: 'That PIN is not right',
      attemptsLeft,
    });
  }
}
