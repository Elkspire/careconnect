import {
  type AuditAction,
  staffPermissions,
  type StaffPermissionKey,
} from '@careconnect/shared-types';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  clinicStaff,
  clinics,
  organisationSettings,
  patients,
  platformAdmins,
  practitioners,
} from '../../common/database/schema';
import { hasPassedSecondStep } from '../../common/security/second-step';
import type { RequestOrigin } from '../../common/util/request-origin';
import { AuditLogService } from '../audit/audit.service';

export type LoginRole = 'patient' | 'practitioner' | 'staff';

export interface MeResponse {
  id: string;
  phone?: string;
  email?: string;
  patient: { id: string; fullName: string; preferredLanguage: string } | null;
  practitioner: {
    id: string;
    fullName: string;
    verificationStatus: string;
  } | null;
  /** A lock-screen PIN is set (the front desk can lock). */
  hasPin?: boolean;
  /** This sign-in session's screen is locked: show the PIN pad. */
  screenLocked?: boolean;
  /** A CareConnect platform admin (platform_admins): lands on the admin panel. */
  isPlatformAdmin: boolean;
  clinicStaff: Array<{
    clinicId: string;
    clinicSlug: string;
    clinicName: string;
    role: string;
    status: string;
    /** What they can do there: their role's ceiling minus what's revoked. */
    permissions: StaffPermissionKey[];
    /** Their name as the clinic invited them (staff without a practitioner profile). */
    staffName: string | null;
    /** The organisation signs staff out after 10 idle minutes (Security settings). */
    autoLockIdle: boolean;
    /** The organisation asks for an authenticator code on new devices, and this one hasn't passed it. */
    secondStepRequired: boolean;
  }>;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly auditLog: AuditLogService,
  ) {}

  async getMe(
    userId: string,
    deviceToken?: string,
  ): Promise<Omit<MeResponse, 'id' | 'phone' | 'email'>> {
    const [patient, practitioner, staffRows, admin] = await Promise.all([
      this.db
        .select({
          id: patients.id,
          fullName: patients.fullName,
          preferredLanguage: patients.preferredLanguage,
        })
        .from(patients)
        .where(eq(patients.id, userId))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db
        .select({
          id: practitioners.id,
          fullName: practitioners.fullName,
          verificationStatus: practitioners.verificationStatus,
        })
        .from(practitioners)
        .where(eq(practitioners.id, userId))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db
        .select({
          clinicId: clinicStaff.clinicId,
          clinicSlug: clinics.slug,
          clinicName: clinics.name,
          role: clinicStaff.role,
          status: clinicStaff.status,
          staffName: clinicStaff.fullName,
          revokedPermissions: clinicStaff.revokedPermissions,
          // No settings row yet: the default, on.
          autoLockIdle: sql<boolean>`coalesce(${organisationSettings.autoLockIdle}, true)`,
          requireSecondStep: sql<boolean>`coalesce(${organisationSettings.requireSecondStep}, false)`,
        })
        .from(clinicStaff)
        .innerJoin(clinics, eq(clinics.id, clinicStaff.clinicId))
        .leftJoin(
          organisationSettings,
          eq(organisationSettings.organisationId, clinics.organisationId),
        )
        .where(eq(clinicStaff.userId, userId)),
      this.db
        .select({ id: platformAdmins.id })
        .from(platformAdmins)
        .where(eq(platformAdmins.id, userId))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ]);

    // Only looked up when some branch asks for it.
    const passed = staffRows.some((row) => row.requireSecondStep)
      ? await hasPassedSecondStep(this.db, userId, deviceToken)
      : true;

    return {
      patient,
      practitioner,
      isPlatformAdmin: !!admin,
      clinicStaff: staffRows.map(
        ({ revokedPermissions, requireSecondStep, ...row }) => ({
          ...row,
          permissions: staffPermissions(row.role, revokedPermissions),
          secondStepRequired: requireSecondStep && !passed,
        }),
      ),
    };
  }

  /**
   * Puts an event about this user's access (a sign-in, a verified device)
   * on the audit trail of every branch they work at, so each owner sees it.
   */
  async recordAccessEvent(
    userId: string,
    origin: RequestOrigin,
    action: AuditAction,
    resourceType:
      | 'session'
      | 'trusted_device'
      | 'screen_lock'
      | 'staff_pin'
      | 'failed_sign_in',
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    const branches = await this.db
      .select({ clinicId: clinicStaff.clinicId, role: clinicStaff.role })
      .from(clinicStaff)
      .where(
        and(eq(clinicStaff.userId, userId), eq(clinicStaff.status, 'active')),
      );
    await this.auditLog.recordMany(
      branches.map((branch) => ({
        ...origin,
        actorUserId: userId,
        actorRole: branch.role,
        action,
        resourceType,
        clinicId: branch.clinicId,
        metadata,
      })),
    );
  }

  /**
   * Lets the login page reject a role pick before sending an OTP, and say
   * which card the number actually belongs to. Each login card maps to one
   * kind of account:
   *   - 'patient'      → has a patients row
   *   - 'practitioner' → a doctor: a practitioners row, or active staff as
   *                      owner / junior_doctor
   *   - 'staff'        → active staff as receptionist, nurse or billing
   * A brand-new number (or one with none of the above) may pick patient or
   * practitioner — onboarding takes it from there — but not staff:
   * receptionists can't sign themselves up, a clinic owner invites them.
   */
  async checkRoleEligibility(
    email: string,
    role: LoginRole,
  ): Promise<{ ok: boolean; suggestedRole?: LoginRole }> {
    // emailSchema lower-cases it; Supabase Auth stores emails lower-case.
    const [authUser] = await this.db
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(sql`lower(${authUsers.email})`, email))
      .limit(1);
    if (!authUser) {
      return { ok: role !== 'staff' };
    }

    const [patient, practitioner, staffRows] = await Promise.all([
      this.db
        .select({ id: patients.id })
        .from(patients)
        .where(eq(patients.id, authUser.id))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db
        .select({ id: practitioners.id })
        .from(practitioners)
        .where(eq(practitioners.id, authUser.id))
        .limit(1)
        .then((rows) => rows[0] ?? null),
      this.db
        .select({ role: clinicStaff.role })
        .from(clinicStaff)
        .where(
          and(
            eq(clinicStaff.userId, authUser.id),
            eq(clinicStaff.status, 'active'),
          ),
        ),
    ]);

    const held: Record<LoginRole, boolean> = {
      patient: !!patient,
      practitioner:
        !!practitioner ||
        staffRows.some((s) => s.role === 'owner' || s.role === 'junior_doctor'),
      // Post-login sends each to their branch (billing staff to Billing).
      staff: staffRows.some((s) =>
        ['receptionist', 'nurse', 'billing'].includes(s.role),
      ),
    };

    if (held[role]) {
      return { ok: true };
    }
    // An account that holds nothing yet is effectively brand new. (Nurses
    // and billing staff still count as that here, as they always have, so
    // the other cards keep letting them in.)
    const receptionist = staffRows.some((s) => s.role === 'receptionist');
    if (
      role !== 'staff' &&
      !held.patient &&
      !held.practitioner &&
      !receptionist
    ) {
      return { ok: true };
    }
    const suggestedRole = (['practitioner', 'staff', 'patient'] as const).find(
      (r) => held[r],
    );
    return { ok: false, suggestedRole };
  }
}
