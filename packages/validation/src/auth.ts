import { z } from "zod";

/**
 * E.164 phone number, required for Supabase phone-OTP auth.
 * Example: +923001234567
 */
export const phoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, "Phone number must be in E.164 format, e.g. +923001234567");

/**
 * Turns what people actually type into E.164 before it reaches Supabase:
 * strips spaces/dashes/brackets, and maps Pakistani local formats
 * ("03001234567", "923001234567", "00923001234567") to "+923001234567".
 * Anything else is returned cleaned but otherwise untouched, so
 * phoneSchema still gets the final say.
 */
export function normalizePhone(input: string): string {
  let p = input.trim().replace(/[\s\-().]/g, "");
  if (p.startsWith("00")) p = `+${p.slice(2)}`;
  if (/^03\d{9}$/.test(p)) p = `+92${p.slice(1)}`;
  if (/^92\d{10}$/.test(p)) p = `+${p}`;
  return p;
}


/** An email address as people type it: trimmed and lower-cased, since sign-in matches it exactly. */
export const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address").max(254);

/** Minimum password length; Supabase Auth checks the same (minimum_password_length). */
export const PASSWORD_MIN_LENGTH = 8;

export const checkRoleEligibilitySchema = z.object({
  email: emailSchema,
  role: z.enum(["patient", "practitioner", "staff"]),
});
export type CheckRoleEligibilityQuery = z.infer<typeof checkRoleEligibilitySchema>;

/** A code from the staff member's authenticator app (the second sign-in step). */
export const verifyAuthenticatorSchema = z.object({
  code: z.string().regex(/^\s*\d{3}\s?\d{3}\s*$/, "Enter the 6-digit code"),
});
export type VerifyAuthenticatorInput = z.infer<typeof verifyAuthenticatorSchema>;

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1),
});
export type SignInInput = z.infer<typeof signInSchema>;

/** A new password: sign-up, reset, or setting one after an invite. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(72);

export const signUpSchema = z.object({
  email: emailSchema,
  password: newPasswordSchema,
});
export type SignUpInput = z.infer<typeof signUpSchema>;

/**
 * A lock-screen PIN: 4 digits, not one anyone would guess first (all the
 * same digit, or a straight run like 1234 / 9876).
 */
export function isGuessablePin(pin: string): boolean {
  const d = [...pin].map(Number);
  const same = d.every((x) => x === d[0]);
  const up = d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  const down = d.every((x, i) => i === 0 || x === d[i - 1]! - 1);
  return same || up || down;
}

export const pinSchema = z
  .string()
  .regex(/^\d{4}$/, "Enter 4 digits")
  .refine((pin) => !isGuessablePin(pin), "Choose a PIN that's harder to guess");

export const setPinSchema = z.object({ pin: pinSchema });
export type SetPinInput = z.infer<typeof setPinSchema>;

/** Unlocking takes any 4 digits; whether they're right is the API's call. */
export const unlockSchema = z.object({ pin: z.string().regex(/^\d{4}$/) });
export type UnlockInput = z.infer<typeof unlockSchema>;
