import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Request } from 'express';
import {
  CLINIC_STAFF_ROLE,
  type ClinicStaffRole,
  DEVICE_TOKEN_HEADER,
  SCREEN_LOCKED,
  SECOND_STEP_REQUIRED,
  type StaffPermissionKey,
  staffPermissions,
} from '@careconnect/shared-types';
import { DRIZZLE, type Database } from '../database/database.module';
import { clinicStaff } from '../database/schema';
import {
  branchRequiresSecondStep,
  hasPassedSecondStep,
} from '../security/second-step';
import { isSessionLocked } from '../security/screen-lock';

/** The remembered-device token the web app forwards from its cookie. */
export function deviceToken(request: Request): string | undefined {
  const value = request.headers?.[DEVICE_TOKEN_HEADER];
  return (Array.isArray(value) ? value[0] : value) || undefined;
}

import {
  CLINIC_PERMISSION_KEY,
  CLINIC_ROLES_KEY,
} from '../decorators/require-clinic-role.decorator';

/**
 * Enforces per-branch RBAC: the caller must be `active` staff at the clinic
 * branch this request targets, with one of the roles the route requires
 * (RequireClinicRole) and/or holding one of the permissions it requires
 * (RequireStaffPermission: in the role's ceiling, not revoked for them).
 * Must be applied after SupabaseAuthGuard (needs request.user).
 *
 * Resolves the target clinic from `request.params.clinicId` by default. A
 * route nested under a different resource (e.g. an appointmentId) should
 * resolve and set `request.resolvedClinicId` upstream (see booking module
 * in a later milestone) before this guard runs.
 */
@Injectable()
export class ClinicRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles =
      this.reflector.getAllAndOverride<ClinicStaffRole[] | undefined>(
        CLINIC_ROLES_KEY,
        [context.getHandler(), context.getClass()],
      ) ?? [];
    const requiredPermissions =
      this.reflector.getAllAndOverride<StaffPermissionKey[] | undefined>(
        CLINIC_PERMISSION_KEY,
        [context.getHandler(), context.getClass()],
      ) ?? [];
    if (requiredRoles.length === 0 && requiredPermissions.length === 0) {
      return true;
    }
    // Roles that could pass at all: the listed ones, or those whose
    // ceiling holds one of the permissions. Revocations are checked below.
    const eligibleRoles = (
      requiredRoles.length > 0 ? requiredRoles : CLINIC_STAFF_ROLE
    ).filter(
      (role) =>
        requiredPermissions.length === 0 ||
        staffPermissions(role).some((p) => requiredPermissions.includes(p)),
    );

    const request = context
      .switchToHttp()
      .getRequest<
        Request & { resolvedClinicId?: string; clinicRole?: string }
      >();
    if (!request.user) {
      throw new UnauthorizedException('No authenticated user on request');
    }

    if (eligibleRoles.length === 0) {
      throw new ForbiddenException(
        'You do not have the required role at this clinic',
      );
    }

    const rawClinicId = request.resolvedClinicId ?? request.params.clinicId;
    const clinicId = Array.isArray(rawClinicId) ? rawClinicId[0] : rawClinicId;
    if (!clinicId) {
      throw new ForbiddenException(
        'No clinic could be resolved for this request',
      );
    }

    const [membership] = await this.db
      .select({
        role: clinicStaff.role,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, request.user.id),
          eq(clinicStaff.status, 'active'),
          inArray(clinicStaff.role, eligibleRoles),
        ),
      )
      .limit(1);

    if (!membership) {
      throw new ForbiddenException(
        'You do not have the required role at this clinic',
      );
    }

    if (
      requiredPermissions.length > 0 &&
      !staffPermissions(membership.role, membership.revokedPermissions).some(
        (p) => requiredPermissions.includes(p),
      )
    ) {
      throw new ForbiddenException(
        'This permission has been revoked for you at this clinic',
      );
    }

    // A locked screen (the front desk's PIN lock): nothing for this session
    // until the PIN is entered. Checked here so a reload or a direct API
    // call can't read past the lock screen.
    if (await isSessionLocked(this.db, request.user.sessionId)) {
      throw new HttpException(
        {
          statusCode: HttpStatus.LOCKED,
          code: SCREEN_LOCKED,
          message: 'This screen is locked. Enter your PIN to continue.',
        },
        HttpStatus.LOCKED,
      );
    }

    // The organisation's "second sign-in step on new devices" (Security
    // settings): checked here, not only in the web app, so calling the API
    // directly with a fresh SMS sign-in doesn't get round it.
    if (
      (await branchRequiresSecondStep(this.db, clinicId)) &&
      !(await hasPassedSecondStep(
        this.db,
        request.user.id,
        deviceToken(request),
      ))
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: SECOND_STEP_REQUIRED,
        message:
          'This clinic asks for an authenticator code on new devices. Verify this device first.',
      });
    }

    request.clinicRole = membership.role;
    return true;
  }
}
