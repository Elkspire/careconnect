/** The database's own guard against double-booking (0039_no_double_booking.sql). */
export const NO_DOUBLE_BOOKING = 'appointments_no_double_booking';

/**
 * Whether a failed query was refused by this constraint. Drizzle wraps the
 * driver's error, so this looks down the `cause` chain for postgres-js's
 * `constraint_name`.
 */
export function violatesConstraint(err: unknown, constraint: string): boolean {
  let current: unknown = err;
  for (
    let depth = 0;
    depth < 5 && current && typeof current === 'object';
    depth++
  ) {
    if (
      (current as { constraint_name?: unknown }).constraint_name === constraint
    ) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
