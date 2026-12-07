import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { TRUSTED_DEVICE_DAYS } from '@careconnect/shared-types';
import { randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  staffAuthenticators,
  trustedDevices,
} from '../../common/database/schema';
import { hashDeviceToken } from '../../common/security/second-step';
import {
  generateTotpSecret,
  matchTotp,
  otpauthUrl,
} from '../../common/security/totp';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuthService } from './auth.service';

/** Wrong codes in a row before the authenticator locks for LOCK_MINUTES. */
export const MAX_FAILED_CODES = 5;
const LOCK_MINUTES = 15;

/**
 * The second sign-in step on new devices: a staff member sets up an
 * authenticator app once (a TOTP secret, shown as a QR code), then enters
 * its current code on each device they haven't verified in
 * TRUSTED_DEVICE_DAYS. A correct code remembers the device; ClinicRoleGuard
 * accepts its token from then on.
 *
 * Checked here rather than with Supabase's MFA, which can't set up an
 * authenticator for an account without an email (staff sign in by phone).
 */
@Injectable()
export class SecondStepService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly authService: AuthService,
  ) {}

  async status(userId: string): Promise<{ enrolled: boolean }> {
    const [row] = await this.db
      .select({ confirmedAt: staffAuthenticators.confirmedAt })
      .from(staffAuthenticators)
      .where(eq(staffAuthenticators.userId, userId))
      .limit(1);
    return { enrolled: !!row?.confirmedAt };
  }

  /**
   * A new secret for a staff member who hasn't finished setting one up.
   * Once confirmed it can't be replaced from here (that would let anyone
   * holding the SMS code swap in their own authenticator); the owner
   * resets it instead.
   */
  async startSetup(
    userId: string,
  ): Promise<{ secret: string; otpauthUrl: string }> {
    const [existing] = await this.db
      .select({
        secret: staffAuthenticators.secret,
        confirmedAt: staffAuthenticators.confirmedAt,
      })
      .from(staffAuthenticators)
      .where(eq(staffAuthenticators.userId, userId))
      .limit(1);
    if (existing?.confirmedAt) {
      throw new ConflictException(
        'Your authenticator is already set up. Ask your clinic owner to reset it if you lost it.',
      );
    }
    // A set-up already under way keeps its secret: the page may ask twice
    // (a reload, a second tab), and a new secret would leave the QR code
    // already scanned showing codes that no longer work.
    let secret = existing?.secret;
    if (!secret) {
      secret = generateTotpSecret();
      await this.db
        .insert(staffAuthenticators)
        .values({ userId, secret })
        .onConflictDoNothing();
      // Two requests at once: whichever insert won is the secret.
      const [row] = await this.db
        .select({ secret: staffAuthenticators.secret })
        .from(staffAuthenticators)
        .where(eq(staffAuthenticators.userId, userId))
        .limit(1);
      secret = row!.secret;
    }
    const [user] = await this.db
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, userId))
      .limit(1);
    const account = user?.email ?? 'staff';
    return { secret, otpauthUrl: otpauthUrl(secret, account) };
  }

  /**
   * Checks a code; on success confirms the authenticator (the first time)
   * and remembers this device. Five wrong codes lock it for 15 minutes, and
   * a code that was already used is refused, so a code seen over someone's
   * shoulder can't be replayed.
   */
  async verify(
    userId: string,
    code: string,
    origin: RequestOrigin,
  ): Promise<{ token: string; expiresAt: Date }> {
    const [authenticator] = await this.db
      .select()
      .from(staffAuthenticators)
      .where(eq(staffAuthenticators.userId, userId))
      .limit(1);
    if (!authenticator) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'not_set_up',
        message: 'Set up your authenticator first',
      });
    }
    if (authenticator.lockedUntil && authenticator.lockedUntil > new Date()) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'locked',
          message: 'Too many wrong codes. Try again in 15 minutes.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const step = matchTotp(authenticator.secret, code);
    if (
      step === null ||
      (authenticator.lastUsedStep !== null &&
        step <= authenticator.lastUsedStep)
    ) {
      const failed = authenticator.failedAttempts + 1;
      const lock = failed >= MAX_FAILED_CODES;
      await this.db
        .update(staffAuthenticators)
        .set({
          failedAttempts: lock ? 0 : failed,
          lockedUntil: lock
            ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000)
            : authenticator.lockedUntil,
        })
        .where(eq(staffAuthenticators.userId, userId));
      if (lock) {
        // On every branch's trail, so each owner sees the lockout.
        await this.authService.recordAccessEvent(
          userId,
          origin,
          'create',
          'failed_sign_in',
          {
            wrongCodes: MAX_FAILED_CODES,
            lockedMinutes: LOCK_MINUTES,
          },
        );
      }
      throw new BadRequestException({
        statusCode: 400,
        code: 'wrong_code',
        message: 'That code is not right',
      });
    }

    const firstTime = !authenticator.confirmedAt;
    // Conditional, so the same code sent twice at once is accepted once.
    const [accepted] = await this.db
      .update(staffAuthenticators)
      .set({
        confirmedAt: sql`coalesce(${staffAuthenticators.confirmedAt}, now())`,
        lastUsedStep: step,
        failedAttempts: 0,
        lockedUntil: null,
      })
      .where(
        and(
          eq(staffAuthenticators.userId, userId),
          or(
            isNull(staffAuthenticators.lastUsedStep),
            lt(staffAuthenticators.lastUsedStep, step),
          ),
        ),
      )
      .returning({ userId: staffAuthenticators.userId });
    if (!accepted) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'wrong_code',
        message: 'That code is not right',
      });
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + TRUSTED_DEVICE_DAYS * 24 * 60 * 60 * 1000,
    );
    await this.db.insert(trustedDevices).values({
      userId,
      tokenHash: hashDeviceToken(token),
      userAgent: origin.userAgent,
      ipAddress: origin.ipAddress,
      expiresAt,
    });
    await this.authService.recordAccessEvent(
      userId,
      origin,
      'create',
      'trusted_device',
      firstTime ? { firstSetUp: true } : {},
    );
    return { token, expiresAt };
  }
}
