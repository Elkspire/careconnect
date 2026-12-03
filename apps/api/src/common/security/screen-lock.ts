import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Database } from '../database/database.module';
import { sessionLocks } from '../database/schema';

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, keylen, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/**
 * "scrypt$<salt>$<hash>", both base64. A 4-digit PIN is weak on its own;
 * the sign-out after MAX_PIN_ATTEMPTS wrong tries is what protects it.
 */
export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pin, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function pinMatches(
  pin: string,
  stored: string,
): Promise<boolean> {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scryptAsync(
    pin,
    Buffer.from(salt, 'base64'),
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}

/** Whether this sign-in session's screen is locked (ClinicRoleGuard refuses it). */
export async function isSessionLocked(
  db: Database,
  sessionId: string | undefined,
): Promise<boolean> {
  if (!sessionId) return false;
  const [row] = await db
    .select({ sessionId: sessionLocks.sessionId })
    .from(sessionLocks)
    .where(eq(sessionLocks.sessionId, sessionId))
    .limit(1);
  return !!row;
}
