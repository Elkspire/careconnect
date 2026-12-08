import { and, eq, inArray } from 'drizzle-orm';
import {
  appointments,
  notificationLog,
  practitionerClinic,
} from '../src/common/database/schema';
import {
  createPatient,
  createTestApp,
  daysAhead,
  freeVisitWindow,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';

const CLINIC = `/clinics/${SEED.clinicId}`;

interface CheckedIn {
  id: string;
  token: string;
  tokenNumber: number;
  patientsAhead: number;
  estimatedWaitMinutes: number;
}
interface TodayRow {
  appointmentId: string;
  token: string | null;
  reason: string | null;
  triageFlags: string[];
  payer: string | null;
  collectPayment: string | null;
  patientMrn: string;
}

/**
 * Checking in at the front desk (0044_visit_tokens.sql): a daily token per
 * doctor ("A-012"), and what the check-in wizard confirms on the way.
 */
describe('Check-in and tokens (e2e)', () => {
  let t: TestApp;
  let first: TestUser;
  let second: TestUser;
  let made: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    first = await createPatient(t, 'Token First');
    second = await createPatient(t, 'Token Second');
  });
  afterEach(async () => {
    await releaseAppointments(t, [first.id, second.id]);
    if (made.length > 0) {
      await t.db.delete(appointments).where(inArray(appointments.id, made));
    }
    made = [];
  });
  afterAll(() => t.close());

  /** A booking for today at the seeded clinic, near `hourUtc`. */
  const book = async (patient: TestUser, hourUtc: number) => {
    const around = new Date(
      `${daysAhead(0)}T${String(hourUtc).padStart(2, '0')}:00:00Z`,
    );
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, around)),
        status: 'booked',
        reason: 'Booked reason',
      })
      .returning();
    made.push(row!.id);
    return row!.id;
  };
  const checkIn = (body: Record<string, unknown>) =>
    t
      .http()
      .post(`${CLINIC}/check-in`)
      .auth(tokens.receptionist(), { type: 'bearer' })
      .send(body);
  const today = async (id: string) => {
    const res = await t
      .http()
      .get(`${CLINIC}/today`)
      .auth(tokens.receptionist(), { type: 'bearer' })
      .expect(200);
    return (res.body as TodayRow[]).find((r) => r.appointmentId === id);
  };

  it("gives each patient the doctor's next token of the day", async () => {
    const [practice] = await t.db
      .select({ prefix: practitionerClinic.tokenPrefix })
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.practitionerId, SEED.doctorId),
          eq(practitionerClinic.clinicId, SEED.clinicId),
        ),
      );
    const a = await book(first, 12);
    const b = await book(second, 12);

    const one = (await checkIn({ appointmentId: a }).expect(201))
      .body as CheckedIn;
    const two = (await checkIn({ appointmentId: b }).expect(201))
      .body as CheckedIn;

    expect(one.token).toMatch(new RegExp(`^${practice!.prefix}-\\d{3}$`));
    expect(two.tokenNumber).toBe(one.tokenNumber + 1);
    expect(two.token).toBe(
      `${practice!.prefix}-${String(two.tokenNumber).padStart(3, '0')}`,
    );
    // The first patient is still waiting, ahead of the second.
    expect(two.patientsAhead).toBeGreaterThanOrEqual(1);
    expect(two.patientsAhead).toBeGreaterThan(one.patientsAhead);
    expect(two.estimatedWaitMinutes).toBeGreaterThan(0);
    expect((await today(b))?.token).toBe(two.token);
  });

  it('keeps what the wizard confirmed: reason, triage, consent, who pays', async () => {
    const id = await book(first, 13);
    await checkIn({
      appointmentId: id,
      reason: 'Fever since last night',
      triageFlags: ['high_fever_child', 'fainting', 'fainting'],
      consent: true,
      payer: 'sehat_card',
      collectPayment: 'advance',
    }).expect(201);

    expect(await today(id)).toMatchObject({
      reason: 'Fever since last night',
      triageFlags: ['high_fever_child', 'fainting'],
      payer: 'sehat_card',
      collectPayment: 'advance',
    });
    const [row] = await t.db
      .select({ consentedAt: appointments.consentedAt })
      .from(appointments)
      .where(eq(appointments.id, id));
    expect(row?.consentedAt).toBeInstanceOf(Date);
  });

  it('keeps the booked reason when the wizard leaves it alone', async () => {
    const id = await book(first, 14);
    await checkIn({ appointmentId: id }).expect(201);
    const row = await today(id);
    expect(row).toMatchObject({ reason: 'Booked reason', triageFlags: [] });
    expect(row?.patientMrn).toMatch(/^CC-/);
  });

  it('refuses an unknown triage flag or payer', async () => {
    const id = await book(first, 15);
    await checkIn({ appointmentId: id, triageFlags: ['headache'] }).expect(400);
    await checkIn({ appointmentId: id, payer: 'cash' }).expect(400);
    expect((await today(id))?.token).toBeNull();
  });

  it("puts the token in the doctor's check-in message", async () => {
    const id = await book(first, 17);
    const { token } = (await checkIn({ appointmentId: id }).expect(201))
      .body as CheckedIn;
    const sent = await t.db
      .select({ message: notificationLog.message })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.eventType, 'patient.checked_in'),
          eq(notificationLog.relatedAppointmentId, id),
        ),
      );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]!.message).toContain(`(${token})`);
  });

  it('puts an urgent patient ahead of everyone not urgent', async () => {
    const calm = await book(first, 12);
    const urgent = await book(second, 12);
    const one = (await checkIn({ appointmentId: calm }).expect(201))
      .body as CheckedIn;
    const two = (
      await checkIn({
        appointmentId: urgent,
        triageFlags: ['chest_pain'],
      }).expect(201)
    ).body as CheckedIn;
    // Later token, but nobody non-urgent counts as ahead of them.
    expect(two.tokenNumber).toBeGreaterThan(one.tokenNumber);
    expect(two.patientsAhead).toBeLessThanOrEqual(one.patientsAhead);

    // With the first patient gone, someone checking in after them has
    // whoever the first had ahead, plus the urgent patient.
    await releaseAppointments(t, [first.id]);
    const later = await book(first, 13);
    const three = (await checkIn({ appointmentId: later }).expect(201))
      .body as CheckedIn;
    expect(three.patientsAhead).toBe(one.patientsAhead + 1);
  });

  it('checks a patient in only once', async () => {
    const id = await book(first, 16);
    await checkIn({ appointmentId: id }).expect(201);
    await checkIn({ appointmentId: id }).expect(400);
  });
});
