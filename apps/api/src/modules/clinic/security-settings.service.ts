import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PRACTITIONER_STAFF_ROLES } from '@careconnect/shared-types';
import type { UpdateSecuritySettingsInput } from '@careconnect/validation';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  clinics,
  clinicStaff,
  organisationSettings,
} from '../../common/database/schema';

export interface SecuritySettings {
  maskPatientIdentifiers: boolean;
  autoLockIdle: boolean;
  recordingConsentPrompt: boolean;
  requireSecondStep: boolean;
}

/** The plan's defaults, used until the owner saves the Security page once. */
export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  maskPatientIdentifiers: true,
  autoLockIdle: true,
  recordingConsentPrompt: true,
  // Off until the owner chooses it: it sends every staff member to set up
  // an authenticator app.
  requireSecondStep: false,
};

/**
 * The owner's Security switches. They belong to the organisation, so a
 * change made from one branch applies to all of them; every API route
 * still names a branch, which this resolves to its organisation.
 */
@Injectable()
export class SecuritySettingsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  private async organisationOf(clinicId: string): Promise<string> {
    const [branch] = await this.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    if (!branch) {
      throw new NotFoundException('Clinic not found');
    }
    return branch.organisationId;
  }

  async get(clinicId: string): Promise<SecuritySettings> {
    const organisationId = await this.organisationOf(clinicId);
    const [row] = await this.db
      .select({
        maskPatientIdentifiers: organisationSettings.maskPatientIdentifiers,
        autoLockIdle: organisationSettings.autoLockIdle,
        recordingConsentPrompt: organisationSettings.recordingConsentPrompt,
        requireSecondStep: organisationSettings.requireSecondStep,
      })
      .from(organisationSettings)
      .where(eq(organisationSettings.organisationId, organisationId))
      .limit(1);
    return row ?? DEFAULT_SECURITY_SETTINGS;
  }

  /** Saves the switches; returns them, and the ones that changed (for the audit trail). */
  async update(
    clinicId: string,
    userId: string,
    input: UpdateSecuritySettingsInput,
  ): Promise<{
    settings: SecuritySettings;
    changed: Partial<SecuritySettings>;
  }> {
    const before = await this.get(clinicId);
    const organisationId = await this.organisationOf(clinicId);
    const values = { ...input, updatedBy: userId, updatedAt: new Date() };
    await this.db
      .insert(organisationSettings)
      .values({ organisationId, ...values })
      .onConflictDoUpdate({
        target: organisationSettings.organisationId,
        set: values,
      });
    const settings = await this.get(clinicId);
    const changed = Object.fromEntries(
      (Object.keys(settings) as (keyof SecuritySettings)[])
        .filter((key) => settings[key] !== before[key])
        .map((key) => [key, settings[key]]),
    );
    return { settings, changed };
  }

  /**
   * Whether patient phone numbers reach this caller masked: the
   * organisation masks them, and the caller isn't a practitioner here.
   * Done in the API, not the page, so a masked number never leaves it.
   */
  async masksFor(clinicId: string, callerId: string): Promise<boolean> {
    const [staff] = await this.db
      .select({ role: clinicStaff.role })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (staff && PRACTITIONER_STAFF_ROLES.includes(staff.role)) {
      return false;
    }
    return (await this.get(clinicId)).maskPatientIdentifiers;
  }
}
