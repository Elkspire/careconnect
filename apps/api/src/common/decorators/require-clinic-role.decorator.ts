import { SetMetadata } from '@nestjs/common';
import type {
  ClinicStaffRole,
  StaffPermissionKey,
} from '@careconnect/shared-types';

export const CLINIC_ROLES_KEY = 'clinicRoles';
export const CLINIC_PERMISSION_KEY = 'clinicPermissions';

/**
 * Limits a route to active staff with one of these roles at the clinic
 * branch resolved for this request (see ClinicRoleGuard). Used for the
 * owner's practice settings (working hours, leave, analytics), which no
 * permission can hand to anyone else.
 */
export const RequireClinicRole = (...roles: ClinicStaffRole[]) =>
  SetMetadata(CLINIC_ROLES_KEY, roles);

/**
 * Limits a route to active staff at the clinic branch who hold at least one
 * of these permissions: in their role's ceiling (ROLE_PERMISSION_CEILING)
 * and not revoked for them (branch_staff.revoked_permissions). The owner
 * holds every permission. Which roles that lets in follows from the
 * ceilings; routes don't list roles.
 */
export const RequireStaffPermission = (
  ...permissions: [StaffPermissionKey, ...StaffPermissionKey[]]
) => SetMetadata(CLINIC_PERMISSION_KEY, permissions);
