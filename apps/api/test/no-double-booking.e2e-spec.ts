import { eq, inArray } from 'drizzle-orm';
import { appointments } from '../src/common/database/schema';
import {
  NO_DOUBLE_BOOKING,
  violatesConstraint,
} from '../src/common/database/db-errors';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  daysAhead,
  SEED,
  type TestApp,
  type TestUser,
} from './support/app';

// Far enough ahead that no other suite books it.
const DATE = daysAhead(45);
const at = (hhmm: string) => new Date(`${DATE}T${hhmm}:00+05:00`);

/**
 * Written straight to the table, past the booking code and its checks:
 * the database alone has to refuse a double booking.
 */
describe('No double booking, enforced by the database (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  const made: string[] = [];

  const insert = async (
    start: string,
    end: string,
    over: Partial<typeof appointments.$inferInsert> = {},
  ) => {
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        scheduledStart: at(start),
        scheduledEnd: at(end),
        status: 'booked',
        ...over,
      })
      .returning({ id: appointments.id });
    made.push(row!.id);
    return row!.id;
  };
  const refused = async (write: Promise<unknown>, constraint: string) => {
    const err: unknown = await write.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(violatesConstraint(err, constraint)).toBe(true);
  };

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Double Booking Patient');
  });
  afterEach(async () => {
    if (made.length) {
      await t.db.delete(appointments).where(inArray(appointments.id, made));
      made.length = 0;
    }
  });
  afterAll(() => t.close());

  it('refuses a second active appointment at the same time', async () => {
    await insert('10:00', '10:20');
    await refused(insert('10:00', '10:20'), NO_DOUBLE_BOOKING);
  });

  it('refuses one that only partly overlaps', async () => {
    await insert('10:00', '10:20');
    await refused(insert('10:10', '10:30'), NO_DOUBLE_BOOKING);
    await refused(insert('09:50', '10:05'), NO_DOUBLE_BOOKING);
  });

  it('a checked-in patient holds the slot too', async () => {
    await insert('10:00', '10:20', { status: 'checked_in' });
    await refused(insert('10:00', '10:20'), NO_DOUBLE_BOOKING);
  });

  it('back-to-back appointments are fine: one ends as the next starts', async () => {
    await insert('10:00', '10:20');
    await insert('10:20', '10:40');
    await insert('09:40', '10:00');
  });

  it('cancelled, completed and no-show appointments free their time', async () => {
    for (const status of ['cancelled', 'completed', 'no_show'] as const) {
      await insert('11:00', '11:20', { status });
    }
    await insert('11:00', '11:20');
  });

  it('bringing a cancelled appointment back into a taken slot is refused', async () => {
    const cancelled = await insert('12:00', '12:20', { status: 'cancelled' });
    await insert('12:00', '12:20');
    await refused(
      t.db
        .update(appointments)
        .set({ status: 'booked' })
        .where(eq(appointments.id, cancelled)),
      NO_DOUBLE_BOOKING,
    );
  });

  it('moving an appointment onto a taken slot is refused', async () => {
    await insert('13:00', '13:20');
    const other = await insert('14:00', '14:20');
    await refused(
      t.db
        .update(appointments)
        .set({ scheduledStart: at('13:00'), scheduledEnd: at('13:20') })
        .where(eq(appointments.id, other)),
      NO_DOUBLE_BOOKING,
    );
  });

  it('another doctor, at another clinic, can be booked at the same time', async () => {
    const { owner, clinicId } = await createClinicWithOwner(t);
    await insert('15:00', '15:20');
    await insert('15:00', '15:20', { practitionerId: owner.id, clinicId });
  });

  it('an appointment must end after it starts', async () => {
    const err: unknown = await insert('16:20', '16:00').then(
      () => null,
      (e: unknown) => e,
    );
    // A check constraint from 0001_init.sql (check_violation).
    expect((err as { cause?: { code?: string } } | null)?.cause?.code).toBe(
      '23514',
    );
  });

  it('the API answers a slot taken behind its back with 409, not a 500', async () => {
    await insert('17:00', '17:20');
    const res = await t
      .http()
      .post('/booking/appointments')
      .auth(patient.token, { type: 'bearer' })
      .send({
        subjectType: 'self',
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        scheduledStart: at('17:00').toISOString(),
      });
    expect(res.status).toBe(409);
  });
});
