import {
  type ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { drizzle } from 'drizzle-orm/pg-proxy';
import type { ClinicStaffRole } from '@careconnect/shared-types';
import type { Database } from '../database/database.module';
import {
  RequireClinicRole,
  RequireStaffPermission,
} from '../decorators/require-clinic-role.decorator';
import { ClinicRoleGuard } from './clinic-role.guard';

class Routes {
  open() {}

  @RequireClinicRole('owner', 'receptionist')
  byRole() {}

  @RequireStaffPermission('manageSchedule')
  byPermission() {}

  @RequireStaffPermission('viewRecords', 'manageSchedule')
  byEitherPermission() {}

  @RequireStaffPermission('writePrescriptions')
  prescribe() {}
}

@RequireStaffPermission('editRecords')
class ClassLevelRoutes {
  inherits() {}

  @RequireStaffPermission('billingPayments')
  overrides() {}
}

const USER = { id: 'user-1' };
type Membership = { role: ClinicStaffRole; revokedPermissions: string[] };

/**
 * Drizzle builds the guard's real SQL; only the round trip is replaced, so
 * the filters the query sends can be asserted on.
 */
function setup(
  membership?: Membership,
  secondStep: { required?: boolean; trustedDevice?: boolean } = {},
) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle((sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('"organisation_settings"')) {
      return Promise.resolve({ rows: secondStep.required ? [[true]] : [] });
    }
    if (sql.includes('"trusted_devices"')) {
      return Promise.resolve({
        rows: secondStep.trustedDevice ? [['device-1']] : [],
      });
    }
    return Promise.resolve({
      rows: membership
        ? [[membership.role, `{${membership.revokedPermissions.join(',')}}`]]
        : [],
    });
  });
  const guard = new ClinicRoleGuard(new Reflector(), db as unknown as Database);

  const check = (
    controller: typeof Routes | typeof ClassLevelRoutes,
    method: string,
    request: object = {},
  ) =>
    guard.canActivate({
      getHandler: () =>
        (controller.prototype as unknown as Record<string, unknown>)[method],
      getClass: () => controller,
      switchToHttp: () => ({
        getRequest: () => ({
          user: USER,
          params: { clinicId: 'clinic-a' },
          ...request,
        }),
      }),
    } as unknown as ExecutionContext);

  return { check, queries };
}

const staff = (
  role: ClinicStaffRole,
  ...revokedPermissions: string[]
): Membership => ({ role, revokedPermissions });

describe('ClinicRoleGuard', () => {
  it('lets routes with no clinic role through without a query', async () => {
    const { check, queries } = setup();
    await expect(check(Routes, 'open', { user: undefined })).resolves.toBe(
      true,
    );
    expect(queries).toEqual([]);
  });

  it('refuses an unauthenticated request', async () => {
    const { check, queries } = setup(staff('owner'));
    await expect(
      check(Routes, 'byRole', { user: undefined }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(queries).toEqual([]);
  });

  it('refuses when no clinic can be resolved', async () => {
    const { check, queries } = setup(staff('owner'));
    await expect(
      check(Routes, 'byRole', { params: {} }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(queries).toEqual([]);
  });

  it('refuses someone with no matching membership', async () => {
    const { check } = setup();
    await expect(check(Routes, 'byRole')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows a member with a required role', async () => {
    const { check } = setup(staff('receptionist'));
    await expect(check(Routes, 'byRole')).resolves.toBe(true);
  });

  it('only accepts an active membership of this user at this clinic in a required role', async () => {
    const { check, queries } = setup(staff('owner'));
    await check(Routes, 'byRole');

    // The membership, then whether the clinic asks for the second step.
    expect(queries).toHaveLength(2);
    const { sql, params } = queries[0]!;
    const where = sql.slice(sql.indexOf(' where '));
    expect(where).toContain('"branch_staff"."branch_id" = $1');
    expect(where).toContain('"branch_staff"."user_id" = $2');
    expect(where).toContain('"branch_staff"."status" = $3');
    expect(where).toContain('"branch_staff"."role" in ($4, $5)');
    expect(where).not.toContain(' or ');
    expect(params.slice(0, 5)).toEqual([
      'clinic-a',
      USER.id,
      'active',
      'owner',
      'receptionist',
    ]);
  });

  it('uses the clinic resolved upstream over the one in the URL', async () => {
    const { check, queries } = setup(staff('owner'));
    await check(Routes, 'byRole', { resolvedClinicId: 'clinic-b' });
    expect(queries[0]!.params[0]).toBe('clinic-b');
  });

  describe('permissions', () => {
    it('lets in every role whose ceiling holds the permission, and no other', async () => {
      const { check, queries } = setup(staff('nurse'));
      await check(Routes, 'byPermission');
      expect(queries[0]!.params.slice(3, -1)).toEqual([
        'owner',
        'doctor',
        'junior_doctor',
        'nurse',
        'receptionist',
      ]);
    });

    it('refuses staff whose permission was revoked', async () => {
      const { check } = setup(staff('receptionist', 'manageSchedule'));
      await expect(check(Routes, 'byPermission')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('ignores other revoked permissions', async () => {
      const { check } = setup(staff('receptionist', 'billingPayments'));
      await expect(check(Routes, 'byPermission')).resolves.toBe(true);
    });

    it('accepts any one of several permissions', async () => {
      // Clinical records off (the default), schedule on.
      const { check } = setup(staff('receptionist', 'viewRecords'));
      await expect(check(Routes, 'byEitherPermission')).resolves.toBe(true);
    });

    it('refuses when every one of them was revoked', async () => {
      const { check } = setup(
        staff('receptionist', 'viewRecords', 'manageSchedule'),
      );
      await expect(check(Routes, 'byEitherPermission')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('refuses a role whose ceiling lacks it, twice over', async () => {
      // Even if the database handed back a nurse, the permission check
      // still refuses; the role list it sends keeps a real nurse out.
      const { check, queries } = setup(staff('nurse'));
      await expect(check(Routes, 'prescribe')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(queries[0]!.params.slice(3, -1)).toEqual([
        'owner',
        'doctor',
        'junior_doctor',
      ]);
    });

    it('never narrows an owner', async () => {
      const { check } = setup(staff('owner'));
      await expect(check(Routes, 'prescribe')).resolves.toBe(true);
    });

    it('does not apply to routes that need no permission', async () => {
      const { check } = setup(staff('receptionist', 'manageSchedule'));
      await expect(check(Routes, 'byRole')).resolves.toBe(true);
    });
  });

  describe('class-level rules', () => {
    it('apply to every handler', async () => {
      const { check } = setup(staff('junior_doctor', 'editRecords'));
      await expect(check(ClassLevelRoutes, 'inherits')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('give way to a permission set on the handler', async () => {
      const { check, queries } = setup(staff('billing'));
      await expect(check(ClassLevelRoutes, 'overrides')).resolves.toBe(true);
      expect(queries[0]!.params.slice(3, -1)).toEqual([
        'owner',
        'receptionist',
        'billing',
      ]);
    });

    it('refuse outright when no role could ever pass', async () => {
      const { check, queries } = setup(staff('owner'));
      class NobodyRoutes {
        @RequireClinicRole('billing')
        @RequireStaffPermission('editRecords')
        nobody() {}
      }
      await expect(
        check(NobodyRoutes as unknown as typeof Routes, 'nobody'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(queries).toEqual([]);
    });
  });

  describe('second sign-in step', () => {
    const refusal = async (promise: Promise<boolean>) => {
      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      return (error as ForbiddenException).getResponse();
    };

    it('lets anyone through where the clinic does not ask for it', async () => {
      const { check } = setup(staff('receptionist'));
      await expect(check(Routes, 'byRole')).resolves.toBe(true);
    });

    it('stops an SMS-only session on a new device, with a code the web app acts on', async () => {
      const { check } = setup(staff('receptionist'), { required: true });
      expect(
        await refusal(check(Routes, 'byRole', { headers: {} })),
      ).toMatchObject({ code: 'second_step_required' });
    });

    it('lets in a remembered device, and only with its token', async () => {
      const { check, queries } = setup(staff('receptionist'), {
        required: true,
        trustedDevice: true,
      });
      await expect(
        check(Routes, 'byRole', { headers: { 'x-cc-device': 'token-1' } }),
      ).resolves.toBe(true);
      const lookup = queries.find((q) => q.sql.includes('"trusted_devices"'))!;
      // Stored hashed: the token itself never reaches the database.
      expect(lookup.params).not.toContain('token-1');
      expect(lookup.params).toContain('user-1');
    });
  });
});
