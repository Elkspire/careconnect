import { createHash } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { Database } from '../database/database.module';
import {
  clinics,
  organisationSettings,
  trustedDevices,
} from '../database/schema';

export const hashDeviceToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Whether the organisation that runs this branch asks staff for the second step. */
export async function branchRequiresSecondStep(
  db: Database,
  clinicId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ required: organisationSettings.requireSecondStep })
    .from(clinics)
    .innerJoin(
      organisationSettings,
      eq(organisationSettings.organisationId, clinics.organisationId),
    )
    .where(eq(clinics.id, clinicId))
    .limit(1);
  return row?.required ?? false;
}

/**
 * Whether this request has passed the second sign-in step: it comes from a
 * device where this user entered an authenticator code within
 * TRUSTED_DEVICE_DAYS (see SecondStepService.verify).
 */
export async function hasPassedSecondStep(
  db: Database,
  userId: string,
  deviceToken: string | undefined,
): Promise<boolean> {
  if (!deviceToken) {
    return false;
  }
  const [device] = await db
    .update(trustedDevices)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(trustedDevices.tokenHash, hashDeviceToken(deviceToken)),
        eq(trustedDevices.userId, userId),
        gt(trustedDevices.expiresAt, new Date()),
      ),
    )
    .returning({ id: trustedDevices.id });
  return !!device;
}
