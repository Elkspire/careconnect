import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238: SHA-1, 6 digits, 30 seconds), what
 * Google Authenticator, Microsoft Authenticator and the like produce.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

/** A new secret: 20 random bytes in base32, as authenticator apps take it. */
export function generateTotpSecret(): string {
  let bits = '';
  for (const byte of randomBytes(20)) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) {
    out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  }
  return out;
}

function base32Decode(secret: string): Buffer {
  let bits = '';
  for (const char of secret.replace(/=+$/, '').toUpperCase()) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) throw new Error('Invalid base32 secret');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export const totpStep = (at: number) => Math.floor(at / 1000 / STEP_SECONDS);

/** The code for one 30-second step. */
export function totpCodeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32Decode(secret))
    .update(counter)
    .digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(
    6,
    '0',
  );
}

/**
 * The step `code` belongs to, or null if it matches none. Accepts the
 * previous and next step as well, for a phone clock a little off.
 */
export function matchTotp(
  secret: string,
  code: string,
  at = Date.now(),
): number | null {
  const given = Buffer.from(code.replace(/\s/g, ''));
  if (!/^\d{6}$/.test(given.toString())) return null;
  const now = totpStep(at);
  for (const step of [now, now - 1, now + 1]) {
    if (timingSafeEqual(given, Buffer.from(totpCodeAt(secret, step)))) {
      return step;
    }
  }
  return null;
}

/** What the QR code holds: authenticator apps read the secret and labels from it. */
export function otpauthUrl(secret: string, accountName: string): string {
  const label = encodeURIComponent(`CareConnect:${accountName}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=CareConnect&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}
