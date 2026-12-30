import { ConsoleLogger } from '@nestjs/common';

/**
 * What would be patient data in a log line, taken out. Logs leave the
 * database's protection (they go to the host's log service, to whoever can
 * read it, and are kept on its terms), so no line may carry what a patient
 * said or is: no note text, no names, numbers or addresses.
 *
 * Most of it comes in through error messages, so those shapes first:
 * Drizzle's "Failed query: … params: <every value sent>", Postgres's
 * "Key (cnic)=(…)" and "Failing row contains (…)", and a refused value
 * quoted back. Then anything that looks like an email address, a phone
 * number or a CNIC, wherever it is.
 */
export function redactForLog(text: string): string {
  return (
    text
      // Drizzle: the values of a failed query, up to the end of that line.
      .replace(/(\bparams:)[^\n]*/g, '$1 [redacted]')
      // Postgres unique / foreign key: Key (col, col)=(value, value)
      .replace(/(\bKey \([^)]*\)=)\((?:[^()]|\([^()]*\))*\)/g, '$1([redacted])')
      // Postgres not-null / check: Failing row contains (…)
      .replace(
        /(Failing row contains )\((?:[^()]|\([^()]*\))*\)/g,
        '$1([redacted])',
      )
      // Postgres: invalid input value for enum x: "…" / invalid input syntax for type uuid: "…"
      .replace(
        /(invalid input (?:value|syntax) for [^:\n]+: )"[^"\n]*"/g,
        '$1"[redacted]"',
      )
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
      // CNIC (35202-1234567-1), then phone numbers (+92 300 1234567, 0300-1234567).
      .replace(/\b\d{5}-?\d{7}-?\d\b/g, '[number]')
      .replace(/(?:\+|\b00)?\d[\d -]{8,}\d\b/g, (match) =>
        // Only digit runs that look like a phone: 10 to 15 digits.
        /^\d{10,15}$/.test(match.replace(/[^\d]/g, '')) ? '[number]' : match,
      )
  );
}

const redact = (value: unknown): unknown =>
  typeof value === 'string'
    ? redactForLog(value)
    : value instanceof Error
      ? redactForLog(value.stack ?? value.message)
      : value;

/**
 * The app's logger: Nest's own console logger, with every message (and
 * stack) passed through redactForLog first. Every `new Logger(…)` in the
 * app writes through this once it's the app's logger (main.ts, api/index.ts).
 */
export class RedactingLogger extends ConsoleLogger {
  log(message: unknown, ...rest: unknown[]) {
    super.log(redact(message), ...rest.map(redact));
  }
  error(message: unknown, ...rest: unknown[]) {
    super.error(redact(message), ...rest.map(redact));
  }
  warn(message: unknown, ...rest: unknown[]) {
    super.warn(redact(message), ...rest.map(redact));
  }
  debug(message: unknown, ...rest: unknown[]) {
    super.debug(redact(message), ...rest.map(redact));
  }
  verbose(message: unknown, ...rest: unknown[]) {
    super.verbose(redact(message), ...rest.map(redact));
  }
  fatal(message: unknown, ...rest: unknown[]) {
    super.fatal(redact(message), ...rest.map(redact));
  }
}
