import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { createClient } from '@supabase/supabase-js';
import { ZodValidationPipe } from 'nestjs-zod';
import { and, asc, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import {
  DRIZZLE,
  type Database,
} from '../../src/common/database/database.module';
import { appointments } from '../../src/common/database/schema';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { AuditLogService } from '../../src/modules/audit/audit.service';
import {
  clinicDateTime,
  toClinicDateString,
} from '../../src/modules/booking/availability';

/** Fixed ids from supabase/seed/seed.sql. */
export const SEED = {
  doctorId: '11111111-1111-1111-1111-111111111111',
  patientId: '22222222-2222-2222-2222-222222222222',
  receptionistId: '33333333-3333-3333-3333-333333333333',
  clinicId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  specialtyId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
};

/** Access tokens for the seeded users, from global-setup.ts. */
export const tokens = {
  doctor: () => process.env.E2E_DOCTOR_TOKEN!,
  patient: () => process.env.E2E_PATIENT_TOKEN!,
  receptionist: () => process.env.E2E_RECEPTIONIST_TOKEN!,
};

type TestDb = Database & { $client: { end: () => Promise<void> } };

export interface TestApp {
  audit: AuditLogService;
  db: TestDb;
  http: () => ReturnType<typeof request>;
  /** A provider from the running app, for what HTTP can't reach. */
  get: <T>(
    token: string | symbol | (abstract new (...args: never[]) => T),
  ) => T;
  close: () => Promise<void>;
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost'];

export async function createTestApp(): Promise<TestApp> {
  const module = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  // Last line of defence before anything opens a connection.
  const config = module.get(ConfigService);
  for (const key of ['DATABASE_URL', 'SUPABASE_URL']) {
    const { hostname } = new URL(config.getOrThrow<string>(key));
    if (!LOCAL_HOSTS.includes(hostname)) {
      throw new Error(`Refusing to run e2e tests: ${key} is ${hostname}`);
    }
  }

  const app = module.createNestApplication<INestApplication<App>>({
    rawBody: true,
  });
  // Same as main.ts.
  app.useGlobalPipes(new ZodValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.init();
  const db = app.get<TestDb>(DRIZZLE);

  return {
    audit: app.get(AuditLogService),
    db,
    http: () => request(app.getHttpServer()),
    get: (token) => app.get(token, { strict: false }),
    close: async () => {
      await app.close();
      await db.$client.end();
    },
  };
}

const supabase = (key: string) =>
  createClient(process.env.SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

export interface TestUser {
  id: string;
  token: string;
}

/** A throwaway signed-in account, so tests don't share data. */
export async function createUser(): Promise<TestUser> {
  const credentials = {
    email: `e2e-${randomUUID()}@example.com`,
    password: randomUUID(),
  };
  const created = await supabase(
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  ).auth.admin.createUser({ ...credentials, email_confirm: true });
  if (created.error) throw created.error;

  const { data, error } = await supabase(
    process.env.E2E_ANON_KEY!,
  ).auth.signInWithPassword(credentials);
  if (error) throw error;
  return { id: data.user.id, token: data.session.access_token };
}

export async function createPatient(
  t: TestApp,
  fullName = 'E2E Patient',
): Promise<TestUser> {
  const user = await createUser();
  await t
    .http()
    .put('/patients/me')
    .auth(user.token, { type: 'bearer' })
    .send({ fullName, preferredLanguage: 'en' })
    .expect(200);
  return user;
}

/** A throwaway practitioner, not yet verified or attached to any clinic. */
export async function createPractitioner(
  t: TestApp,
  fullName = 'Dr E2E',
): Promise<TestUser> {
  const user = await createUser();
  await t
    .http()
    .post('/practitioners/me')
    .auth(user.token, { type: 'bearer' })
    .send({
      fullName,
      gender: 'female',
      practitionerType: 'doctor',
      councilRegistrationNo: `E2E-${randomUUID().slice(0, 8)}`,
      languages: ['en'],
      specialtyIds: [SEED.specialtyId],
    })
    .expect(201);
  return user;
}

/** A practitioner who owns a brand new clinic of their own. */
export async function createClinicWithOwner(
  t: TestApp,
): Promise<{ owner: TestUser; clinicId: string }> {
  const owner = await createPractitioner(t, 'Dr Other Clinic');
  const res = await t
    .http()
    .post('/clinics')
    .auth(owner.token, { type: 'bearer' })
    .send({
      name: `E2E Clinic ${randomUUID().slice(0, 8)}`,
      city: 'Lahore',
      area: 'DHA',
      address: '1 Test Road',
    })
    .expect(201);
  return { owner, clinicId: (res.body as { id: string }).id };
}

/**
 * Frees the slots held by these patients' appointments.
 */
export async function releaseAppointments(
  t: TestApp,
  patientIds: string[],
): Promise<void> {
  await t.db
    .update(appointments)
    .set({ status: 'cancelled', paymentDueAt: null })
    .where(
      and(
        inArray(appointments.patientId, patientIds),
        inArray(appointments.status, [
          'awaiting_payment',
          'requested',
          'booked',
          'checked_in',
        ]),
      ),
    );
}

/**
 * A visit window for the seeded doctor at the seeded clinic, as near
 * `around` as possible but clear of every active appointment: the database
 * refuses double bookings (0040_no_double_booking.sql), and other suites
 * and earlier runs leave theirs. It moves away from now (earlier for a
 * past visit, later for a future one), so a past visit stays past.
 */
export async function freeVisitWindow(
  t: TestApp,
  around: Date,
  minutes = 20,
): Promise<{ scheduledStart: Date; scheduledEnd: Date }> {
  const later = around.getTime() >= Date.now();
  let start = around;
  for (let i = 0; i < 500; i++) {
    const end = new Date(start.getTime() + minutes * 60_000);
    const [clash] = await t.db
      .select({
        start: appointments.scheduledStart,
        end: appointments.scheduledEnd,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.practitionerId, SEED.doctorId),
          eq(appointments.clinicId, SEED.clinicId),
          inArray(appointments.status, ['booked', 'checked_in']),
          lt(appointments.scheduledStart, end),
          gt(appointments.scheduledEnd, start),
        ),
      )
      .orderBy(
        later
          ? desc(appointments.scheduledEnd)
          : asc(appointments.scheduledStart),
      )
      .limit(1);
    if (!clash) return { scheduledStart: start, scheduledEnd: end };
    start = later
      ? clash.end
      : new Date(clash.start.getTime() - minutes * 60_000);
  }
  throw new Error('No free visit window near ' + around.toISOString());
}

/** A date far enough ahead to clear any clinic's cancellation window. */
/**
 * The clinic's date (Karachi) `days` from now. Not the UTC date: from 19:00
 * UTC Karachi is already on the next day, and "today" there is what the
 * Today page and the slots go by.
 */
export function daysAhead(days: number): string {
  return toClinicDateString(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
}

/** Open slot start times for the seeded doctor at the seeded clinic. */
export async function openSlots(t: TestApp, date: string): Promise<string[]> {
  const res = await t
    .http()
    .get('/booking/availability')
    .query({
      practitionerId: SEED.doctorId,
      clinicId: SEED.clinicId,
      fromDate: date,
      toDate: date,
    })
    .expect(200);
  const days = res.body as Array<{ slots: Array<{ start: string }> }>;
  return days[0]!.slots.map((s) => s.start);
}

/** Books the first open slot on `date` for `user`, at the seeded clinic. */
export async function bookFirstSlot(
  t: TestApp,
  user: TestUser,
  date: string,
): Promise<{ appointmentId: string; slot: string }> {
  const slot = (await openSlots(t, date))[0]!;
  const res = await t
    .http()
    .post('/booking/appointments')
    .auth(user.token, { type: 'bearer' })
    .send({
      subjectType: 'self',
      practitionerId: SEED.doctorId,
      clinicId: SEED.clinicId,
      scheduledStart: slot,
    })
    .expect(201);
  return { appointmentId: (res.body as { id: string }).id, slot };
}

/** Base32 (RFC 4648), as authenticator apps receive a TOTP secret. */
function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of input.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

/** The 6-digit code an authenticator app would show now (RFC 6238, SHA-1, 30s). */
export function totpCode(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac('sha1', base32Decode(secret))
    .update(counter)
    .digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const value = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, '0');
}

/**
 * Sets up an authenticator for this user through the API, as the web app
 * does: returns its secret (to make codes with) and the device token the
 * first code earned.
 */
export async function setUpAuthenticator(
  t: TestApp,
  user: TestUser,
): Promise<{ secret: string; deviceToken: string }> {
  const setup = await t
    .http()
    .post('/me/authenticator')
    .auth(user.token, { type: 'bearer' })
    .expect(201);
  const { secret } = setup.body as { secret: string };
  const verified = await t
    .http()
    .post('/me/authenticator/verify')
    .auth(user.token, { type: 'bearer' })
    .send({ code: totpCode(secret) })
    .expect(201);
  return { secret, deviceToken: (verified.body as { token: string }).token };
}

/** A booked visit today (the clinic's day) for the seeded doctor, near `hourPkt`: for checking in. */
export async function bookToday(
  t: TestApp,
  user: TestUser,
  hourPkt = 12,
): Promise<{ appointmentId: string }> {
  const around = clinicDateTime(
    toClinicDateString(new Date()),
    `${String(hourPkt).padStart(2, '0')}:00`,
  );
  const [row] = await t.db
    .insert(appointments)
    .values({
      patientId: user.id,
      practitionerId: SEED.doctorId,
      clinicId: SEED.clinicId,
      ...(await freeVisitWindow(t, around)),
      status: 'booked',
    })
    .returning({ id: appointments.id });
  return { appointmentId: row!.id };
}
