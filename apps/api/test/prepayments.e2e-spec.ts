import { and, eq } from 'drizzle-orm';
import {
  appointments,
  auditLog,
  invoicePayments,
  invoiceRefunds,
  invoices,
  notificationLog,
  onlinePayments,
  practitionerClinic,
} from '../src/common/database/schema';
import { NoShowService } from '../src/modules/booking/no-show.service';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  daysAhead,
  releaseAppointments,
  type TestApp,
  type TestUser,
} from './support/app';

const DATE = daysAhead(10);
const at = (hhmm: string, date = DATE) =>
  new Date(`${date}T${hhmm}:00+05:00`).toISOString();
const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

interface Booked {
  id: string;
  status: string;
  paymentDueAt: string | null;
}
interface PaymentState {
  id: string;
  status: string;
  amount: number;
  sandboxRef: string | null;
  appointmentId: string | null;
  refundStatus: string | null;
}
interface Prepayment {
  status: string;
  fee: number;
  paymentDueAt: string | null;
  payment: PaymentState | null;
}

/**
 * Video visits paid when they're booked (0073): the doctor's choice per
 * visit type. The visit holds its slot while the patient pays, is booked
 * once the money comes, and gives it back through the provider when it's
 * cancelled.
 */
describe('Paid at booking (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let clinicId: string;
  let patient: TestUser;
  let other: TestUser;

  const config = (prepayVideo: boolean) => ({
    clinicId,
    visitTypes: [
      { visitType: 'in_clinic', fee: 2000 },
      { visitType: 'video', fee: 1500, prepay: prepayVideo },
    ],
    slotLengthMinutes: 30,
    timings: Object.fromEntries(
      EVERY_DAY.map((d) => [d, [{ start: '09:00', end: '17:00' }]]),
    ),
    cancellationWindowHours: 1,
  });
  const saveConfig = (body: object) =>
    t
      .http()
      .put(`/clinics/${clinicId}/practitioner-config`)
      .auth(owner.token, { type: 'bearer' })
      .send(body);
  const book = (
    scheduledStart: string,
    who: TestUser = patient,
    visitType = 'video',
  ) =>
    t
      .http()
      .post('/booking/appointments')
      .auth(who.token, { type: 'bearer' })
      .send({
        subjectType: 'self',
        practitionerId: owner.id,
        clinicId,
        scheduledStart,
        visitType,
      });
  const prepayment = (id: string, who: TestUser = patient) =>
    t
      .http()
      .get(`/patients/me/appointments/${id}/prepayment`)
      .auth(who.token, { type: 'bearer' });
  const prepay = (id: string, body: object = {}) =>
    t
      .http()
      .post(`/patients/me/appointments/${id}/prepayment`)
      .auth(patient.token, { type: 'bearer' })
      .send({ method: 'jazzcash', mobile: '03001234567', ...body });
  const approve = (ref: string) =>
    t
      .http()
      .post(`/payments/sandbox/${ref}/approve`)
      .send({ mpin: '1234' })
      .expect(200);
  const cancel = (id: string, token = patient.token) =>
    t
      .http()
      .post('/booking/appointments/cancel')
      .auth(token, { type: 'bearer' })
      .send({ appointmentId: id });
  const visit = async (id: string) =>
    (await t.db.select().from(appointments).where(eq(appointments.id, id)))[0]!;
  const onlineFor = async (id: string) =>
    t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.appointmentId, id));
  /** Books a video visit and pays for it: booked. */
  const bookPaid = async (time: string) => {
    const booked = (await book(at(time)).expect(201)).body as Booked;
    const started = (await prepay(booked.id).expect(201)).body as PaymentState;
    await approve(started.sandboxRef!);
    return { id: booked.id, paymentId: started.id };
  };

  beforeAll(async () => {
    t = await createTestApp();
    ({ owner, clinicId } = await createClinicWithOwner(t));
    patient = await createPatient(t, 'Prepay Patient');
    other = await createPatient(t, 'Prepay Other');
    await saveConfig(config(true)).expect(200);
  });
  afterEach(() => releaseAppointments(t, [patient.id, other.id]));
  afterAll(async () => {
    await t?.close();
  });

  it('is the doctor’s choice per visit type, and kept when not said', async () => {
    const res = await t
      .http()
      .get(`/clinics/${clinicId}/practitioner-config`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    expect(
      (
        res.body as {
          visitTypes: Array<{ visitType: string; prepay: boolean }>;
        }
      ).visitTypes,
    ).toEqual([
      expect.objectContaining({ visitType: 'in_clinic', prepay: false }),
      expect.objectContaining({ visitType: 'video', prepay: true }),
    ]);
    // Saved by something that doesn't know about it: it stays on.
    const { visitTypes, ...rest } = config(true);
    await saveConfig({
      ...rest,
      visitTypes: visitTypes.map((v) => ({
        visitType: v.visitType,
        fee: v.fee,
      })),
    }).expect(200);
    const again = await t
      .http()
      .get(`/clinics/${clinicId}/practitioner-config`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    expect(
      (again.body as { visitTypes: Array<{ prepay: boolean }> }).visitTypes[1],
    ).toMatchObject({ prepay: true });
  });

  it('holds the slot while the patient pays, then books it', async () => {
    const booked = (await book(at('09:00')).expect(201)).body as Booked;
    expect(booked.status).toBe('awaiting_payment');
    const due = Date.parse(booked.paymentDueAt!);
    expect(due - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(due - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    // Held: nobody else gets it meanwhile.
    await book(at('09:00'), other).expect(409);
    // In-clinic visits aren't paid first.
    expect(
      ((await book(at('10:00'), other, 'in_clinic').expect(201)).body as Booked)
        .status,
    ).toBe('booked');

    expect(
      (await prepayment(booked.id).expect(200)).body as Prepayment,
    ).toMatchObject({ status: 'awaiting_payment', fee: 1500, payment: null });
    await prepayment(booked.id, other).expect(404);

    const started = (await prepay(booked.id).expect(201)).body as PaymentState;
    expect(started).toMatchObject({
      status: 'pending',
      amount: 1500,
      appointmentId: booked.id,
    });
    // One payment at a time.
    await prepay(booked.id)
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'payment_pending' }),
      );
    // Nobody's told about it until it's paid.
    expect(
      await t.db
        .select()
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.recipientUserId, patient.id),
            eq(notificationLog.eventType, 'appointment.booked'),
          ),
        ),
    ).toHaveLength(0);

    await approve(started.sandboxRef!);
    const row = await visit(booked.id);
    expect(row).toMatchObject({ status: 'booked', paymentDueAt: null });
    // Its bill is open and paid, ready for the desk at check-in.
    const [bill] = await t.db
      .select({ id: invoices.id, payer: invoices.payer })
      .from(invoices)
      .where(eq(invoices.appointmentId, booked.id));
    expect(bill).toMatchObject({ payer: 'self_pay' });
    const paid = await t.db
      .select()
      .from(invoicePayments)
      .where(eq(invoicePayments.invoiceId, bill!.id));
    expect(paid).toEqual([
      expect.objectContaining({
        amount: 1500,
        method: 'jazzcash',
        onlinePaymentId: started.id,
      }),
    ]);
    const desk = await t
      .http()
      .get(`/clinics/${clinicId}/invoices/${bill!.id}`)
      .auth(owner.token, { type: 'bearer' })
      .expect(200);
    expect((desk.body as { totals: { balance: number } }).totals.balance).toBe(
      0,
    );
    // Now they're told it's booked.
    expect(
      await t.db
        .select()
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.recipientUserId, patient.id),
            eq(notificationLog.eventType, 'appointment.booked'),
            eq(notificationLog.relatedAppointmentId, booked.id),
          ),
        ),
    ).not.toHaveLength(0);
    // The patient's list says what was paid.
    const mine = (
      await t
        .http()
        .get('/booking/appointments')
        .auth(patient.token, { type: 'bearer' })
        .expect(200)
    ).body as Array<{ id: string; prepaidAmount: number | null }>;
    expect(mine.find((a) => a.id === booked.id)).toMatchObject({
      prepaidAmount: 1500,
    });
  });

  it('gives the slot back when the payment doesn’t come in time', async () => {
    const booked = (await book(at('11:00')).expect(201)).body as Booked;
    await t.db
      .update(appointments)
      .set({ paymentDueAt: new Date(Date.now() - 1000) })
      .where(eq(appointments.id, booked.id));
    // Free again, for whoever books next.
    const theirs = (await book(at('11:00'), other).expect(201)).body as Booked;
    expect(theirs.status).toBe('awaiting_payment');
    expect(await visit(booked.id)).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'Not paid in time',
    });
    await prepay(booked.id)
      .expect(409)
      .expect((res) =>
        expect(res.body).toMatchObject({ code: 'not_awaiting_payment' }),
      );
  });

  it('refunds an approval that comes after the visit was let go', async () => {
    const booked = (await book(at('11:30')).expect(201)).body as Booked;
    const started = (await prepay(booked.id).expect(201)).body as PaymentState;
    // The patient gives up and cancels the hold; then the phone says yes.
    await cancel(booked.id).expect(201);
    await approve(started.sandboxRef!);
    const [payment] = await onlineFor(booked.id);
    expect(payment).toMatchObject({ refundStatus: 'refunded' });
    expect(payment!.refundRef).toMatch(/^RF-/);
    expect(await visit(booked.id)).toMatchObject({ status: 'cancelled' });
    expect(
      await t.db
        .select()
        .from(invoices)
        .where(eq(invoices.appointmentId, booked.id)),
    ).toHaveLength(0);
  });

  it('sends the money back when the patient cancels outside the window', async () => {
    const { id, paymentId } = await bookPaid('12:00');
    await cancel(id).expect(201);
    const [payment] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, paymentId));
    expect(payment).toMatchObject({ refundStatus: 'refunded' });
    const [refund] = await t.db
      .select()
      .from(invoiceRefunds)
      .innerJoin(invoices, eq(invoices.id, invoiceRefunds.invoiceId))
      .where(eq(invoices.appointmentId, id));
    expect(refund!.invoice_refunds).toMatchObject({
      amount: 1500,
      method: 'jazzcash',
      viaGateway: true,
      automatic: true,
      refundedBy: patient.id,
    });
    // On the audit trail, as the patient's doing.
    const [entry] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'refund'),
          eq(auditLog.resourceId, refund!.invoice_refunds.id),
        ),
      );
    expect(entry).toMatchObject({
      actorUserId: patient.id,
      actorRole: 'patient',
      clinicId,
      patientId: patient.id,
    });
    expect(entry!.metadata).toMatchObject({
      automatic: true,
      viaGateway: true,
    });
    const told = await t.db
      .select()
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, patient.id),
          eq(notificationLog.eventType, 'billing.payment_refunded'),
        ),
      );
    expect(told.length).toBeGreaterThan(0);
  });

  it('keeps it inside the window, where only staff can cancel (and that refunds)', async () => {
    const { id, paymentId } = await bookPaid('12:30');
    // Moved to 30 minutes from now: inside the 1-hour window.
    const soon = new Date(Date.now() + 30 * 60_000);
    await t.db
      .update(appointments)
      .set({
        scheduledStart: soon,
        scheduledEnd: new Date(soon.getTime() + 30 * 60_000),
      })
      .where(eq(appointments.id, id));
    await cancel(id).expect(403);
    let [payment] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, paymentId));
    expect(payment!.refundStatus).toBeNull();
    // The clinic cancels: it goes back.
    await cancel(id, owner.token).expect(201);
    [payment] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, paymentId));
    expect(payment).toMatchObject({ refundStatus: 'refunded' });
  });

  it('asks the clinic first when the doctor accepts bookings first, and refunds a decline', async () => {
    await t.db
      .update(practitionerClinic)
      .set({ requiresApproval: true })
      .where(eq(practitionerClinic.clinicId, clinicId));
    try {
      const { id, paymentId } = await bookPaid('13:00');
      expect(await visit(id)).toMatchObject({ status: 'requested' });
      await t
        .http()
        .post(`/clinics/${clinicId}/appointment-requests/${id}/decline`)
        .auth(owner.token, { type: 'bearer' })
        .send({})
        .expect(201);
      const [payment] = await t.db
        .select()
        .from(onlinePayments)
        .where(eq(onlinePayments.id, paymentId));
      expect(payment).toMatchObject({ refundStatus: 'refunded' });
    } finally {
      await t.db
        .update(practitionerClinic)
        .set({ requiresApproval: false })
        .where(eq(practitionerClinic.clinicId, clinicId));
    }
  });

  it('catches a cancelled visit whose money didn’t go back, on the 5-minute sweep', async () => {
    const { id, paymentId } = await bookPaid('14:00');
    // Cancelled some way that didn't refund it (straight in the database).
    await t.db
      .update(appointments)
      .set({ status: 'cancelled' })
      .where(eq(appointments.id, id));
    await t.get(NoShowService).markNoShows();
    const [payment] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, paymentId));
    expect(payment).toMatchObject({ refundStatus: 'refunded' });
    const [entry] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'refund'),
          eq(auditLog.patientId, patient.id),
          eq(auditLog.actorRole, 'system'),
        ),
      );
    expect(entry).toMatchObject({ actorUserId: null });
  });

  it('turned off, books as before', async () => {
    await saveConfig(config(false)).expect(200);
    try {
      const booked = (await book(at('15:00')).expect(201)).body as Booked;
      expect(booked.status).toBe('booked');
    } finally {
      await saveConfig(config(true)).expect(200);
    }
  });
});
