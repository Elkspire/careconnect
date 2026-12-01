const MASK = '•';

/**
 * A phone number with the middle hidden: the country and network code (the
 * first 5 digits, e.g. 92300) and the last 3 digits stay, enough for the
 * front desk to confirm "the number ending 567" with a caller.
 * 923001234567 -> 92300••••567. Anything shorter than 9 digits is hidden
 * whole except the last 2.
 */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return phone ?? null;
  const plus = phone.startsWith('+') ? '+' : '';
  const digits = phone.replace(/^\+/, '');
  if (digits.length < 9) {
    return (
      plus + MASK.repeat(Math.max(digits.length - 2, 0)) + digits.slice(-2)
    );
  }
  return (
    plus +
    digits.slice(0, 5) +
    MASK.repeat(digits.length - 8) +
    digits.slice(-3)
  );
}
