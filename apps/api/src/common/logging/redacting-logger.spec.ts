import { ConsoleLogger, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { RedactingLogger, redactForLog } from './redacting-logger';

describe('redactForLog', () => {
  it('takes the values out of a failed query', () => {
    const drizzle =
      'Failed query: update "clinical_notes" set "notes" = $1 where "id" = $2\nparams: Chest pain since Monday, Bilal Ahmed,3f1c\n    at Object.run';
    expect(redactForLog(drizzle)).toBe(
      'Failed query: update "clinical_notes" set "notes" = $1 where "id" = $2\nparams: [redacted]\n    at Object.run',
    );
  });

  it('takes the values out of what Postgres quotes back', () => {
    expect(
      redactForLog(
        'duplicate key value violates unique constraint "patients_cnic_key"\nKey (cnic)=(35202-1234567-1) already exists.',
      ),
    ).toBe(
      'duplicate key value violates unique constraint "patients_cnic_key"\nKey (cnic)=([redacted]) already exists.',
    );
    expect(
      redactForLog(
        'Failing row contains (5d1, Bilal Ahmed, null, (a, b), 2026-12-30).',
      ),
    ).toBe('Failing row contains ([redacted]).');
    expect(
      redactForLog(
        'invalid input value for enum preferred_language: "Bilal says hello"',
      ),
    ).toBe('invalid input value for enum preferred_language: "[redacted]"');
  });

  it('takes out email addresses, phone numbers and CNICs anywhere', () => {
    expect(
      redactForLog(
        'Email to bilal.ahmed@example.com failed; SMS to +92 300 1234567 and 0300-1234567; CNIC 3520212345671',
      ),
    ).toBe(
      'Email to [email] failed; SMS to [number] and [number]; CNIC [number]',
    );
  });

  it('leaves the rest alone', () => {
    const line =
      'POST /clinics/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/appointments/3f1c/soap-draft -> 502: Released 12 held notification(s) in 2500 ms';
    expect(redactForLog(line)).toBe(line);
  });
});

describe('RedactingLogger', () => {
  afterEach(() => jest.restoreAllMocks());

  it('writes every message and stack redacted', () => {
    const error = jest
      .spyOn(ConsoleLogger.prototype, 'error')
      .mockImplementation(() => undefined);
    const warn = jest
      .spyOn(ConsoleLogger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const logger = new RedactingLogger();
    const err = new Error('Key (phone)=(03001234567) already exists');
    logger.error('Email to a@b.pk failed', err, 'Context');
    logger.warn(err);
    expect(error).toHaveBeenCalledWith(
      'Email to [email] failed',
      expect.stringContaining('Key (phone)=([redacted]) already exists'),
      'Context',
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Key (phone)=([redacted])'),
    );
  });
});

describe('AllExceptionsFilter', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs the path without its query', () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const json = jest.fn();
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: () => ({ json }) }),
        getRequest: () => ({
          method: 'GET',
          url: '/clinics/c1/patients?search=Bilal%20Ahmed',
        }),
      }),
    } as unknown as ArgumentsHost;
    new AllExceptionsFilter().catch(new Error('boom'), host);
    expect(logged).toHaveBeenCalledWith(
      expect.stringMatching(/^GET \/clinics\/c1\/patients -> 500: Error: boom/),
    );
    expect(String(logged.mock.calls[0]![0])).not.toContain('Bilal');
    expect(json).toHaveBeenCalledWith({
      message: 'Internal server error',
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    });
  });
});
