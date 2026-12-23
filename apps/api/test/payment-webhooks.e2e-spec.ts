import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  appointments,
  invoicePayments,
  ledgerLines,
  ledgerTransactions,
  notificationLog,
  onlinePayments,
  paymentRequests,
  paymentWebhookEvents,
  platformAdmins,
} from '../src/common/database/schema';
import {
  sandboxWebhookSecrets,
  SIGNATURE_HEADER,
  signPayload,
} from '../src/modules/billing/payment-webhooks';
import { PaymentWebhooksService } from '../src/modules/billing/payment-webhooks.service';
import {
  createPatient,
  createTestApp,
  createUser,
  freeVisitWindow,
  releaseAppointments,
  SEED,
  type TestApp,
  type TestUser,
  tokens,
} from './support/app';
import {
  clinicDateTime,
  toClinicDateString,
} from '../src/modules/booking/availability';

const CLINIC = `/clinics/${SEED.clinicId}`;

interface PaymentState {
  id: string;
  status: string;
  amount: number;
  sandboxRef: string | null;
}
interface Delivered {
  received: boolean;
  duplicate: boolean;
  status: string;
}
interface Overview {
  attention: Array<{ id: string; status: string }>;
  refundsToCheck: Array<{ id: string; refundStatus: string }>;
  recent: Array<{ id: string }>;
}

/**
 * Payment gateways' signed webhooks (0071_payment_webhooks.sql): checked,
 * kept once per event, matched by our reference or the gateway's
 * transaction ID (even one we learn later), late approvals applied or
 * refunded, and what's left over for a CareConnect admin.
 */
describe('Payment webhooks (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let admin: TestUser;
  let secret: string;

  const desk = (method: 'get' | 'post', path: string) =>
    t
      .http()
      [method](`${CLINIC}${path}`)
      .auth(tokens.receptionist(), { type: 'bearer' });
  const me = (method: 'get' | 'post', path: string) =>
    t
      .http()
      [method](`/patients/me/bills${path}`)
      .auth(patient.token, { type: 'bearer' });
  const asAdmin = (method: 'get' | 'post', path: string) =>
    t
      .http()
      [method](`/admin/payments${path}`)
      .auth(admin.token, { type: 'bearer' });

  /** What the sandbox gateway would send, signed (or not) as asked. */
  function deliver(
    event: Record<string, unknown>,
    {
      provider = 'sandbox',
      key = secret,
      at = Math.floor(Date.now() / 1000),
      signed = true,
      body,
    }: {
      provider?: string;
      key?: string;
      at?: number;
      signed?: boolean;
      body?: string;
    } = {},
  ) {
    const raw = JSON.stringify(event);
    const req = t
      .http()
      .post(`/payments/webhooks/${provider}`)
      .set('content-type', 'application/json');
    if (signed) req.set(SIGNATURE_HEADER, signPayload(key, raw, at));
    return req.send(body ?? raw);
  }
  const approval = (fields: Record<string, unknown>) => ({
    id: `evt_${randomUUID()}`,
    type: 'payment.approved',
    ...fields,
  });

  /** A visit today at this fee, checked in, at Billing. */
  async function checkedIn(fee: number) {
    const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, noon)),
        status: 'booked',
        fee: String(fee),
      })
      .returning();
    await desk('post', '/check-in')
      .send({ appointmentId: row!.id, payer: 'self_pay' })
      .expect(201);
    await t.db
      .update(appointments)
      .set({ visitStage: 'billing' })
      .where(eq(appointments.id, row!.id));
    return row!.id;
  }
  /** The patient starts paying one visit in the app by JazzCash. */
  async function paying(appointmentId: string, amount: number) {
    const state = (
      await me('post', '/payments')
        .send({
          method: 'jazzcash',
          mobile: '0300 1234567',
          bills: [{ appointmentId, amount }],
        })
        .expect(201)
    ).body as PaymentState;
    const [row] = await t.db
      .select()
      .from(onlinePayments)
      .where(eq(onlinePayments.id, state.id));
    return row!;
  }
  const paymentsOn = (paymentId: string) =>
    t.db
      .select({ amount: invoicePayments.amount })
      .from(invoicePayments)
      .where(eq(invoicePayments.onlinePaymentId, paymentId));
  const online = async (id: string) =>
    (
      await t.db.select().from(onlinePayments).where(eq(onlinePayments.id, id))
    )[0]!;
  const eventRow = async (eventId: string) =>
    (
      await t.db
        .select()
        .from(paymentWebhookEvents)
        .where(eq(paymentWebhookEvents.eventId, eventId))
    )[0];

  beforeAll(async () => {
    t = await createTestApp();
    secret = sandboxWebhookSecrets(t.get(ConfigService))[0]!;
    patient = await createPatient(t, 'Webhook Patient');
    admin = await createUser();
    await t.db.insert(platformAdmins).values({ id: admin.id });
  });
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    await t.db.delete(platformAdmins).where(eq(platformAdmins.id, admin.id));
    await t.db
      .delete(appointments)
      .where(inArray(appointments.patientId, [patient.id]));
    await t.close();
  });

  it('refuses what the gateway didn’t sign, or signed long ago, keeping none of it', async () => {
    const id = `evt_${randomUUID()}`;
    const event = {
      id,
      type: 'payment.approved',
      reference: 'OP-0000000000000000',
    };
    await deliver(event, { signed: false }).expect(401);
    await deliver(event, { key: 'not-the-secret' }).expect(401);
    await deliver(event, {
      body: JSON.stringify({ ...event, amount: 1 }),
    }).expect(401);
    await deliver(event, { at: Math.floor(Date.now() / 1000) - 6 * 60 }).expect(
      401,
    );
    await deliver(event, { provider: 'jazzcash' }).expect(404);
    // Signed, but not an event.
    const raw = JSON.stringify({ id, type: 'payment.refused' });
    await t
      .http()
      .post('/payments/webhooks/sandbox')
      .set('content-type', 'application/json')
      .set(SIGNATURE_HEADER, signPayload(secret, raw))
      .send(raw)
      .expect(400);
    expect(await eventRow(id)).toBeUndefined();
  });

  it('applies an approval once, however often or however fast it comes', async () => {
    const visit = await checkedIn(1500);
    const payment = await paying(visit, 1500);
    expect(payment.gatewayTxnId).toMatch(/^SBX-/);
    const event = approval({
      reference: payment.providerRef,
      transactionId: payment.gatewayTxnId,
      amount: 1500,
    });

    // Three deliveries of the same event at once: one applies it.
    const answers = (
      await Promise.all([deliver(event), deliver(event), deliver(event)])
    ).map((res) => {
      expect(res.status).toBe(200);
      return res.body as Delivered;
    });
    expect(answers.filter((a) => !a.duplicate)).toEqual([
      { received: true, duplicate: false, status: 'applied' },
    ]);
    expect(answers.filter((a) => a.duplicate)).toHaveLength(2);
    // And again later: the same answer, nothing new.
    expect((await deliver(event).expect(200)).body).toEqual({
      received: true,
      duplicate: true,
      status: 'applied',
    });
    // The same approval under another event id changes nothing either.
    expect(
      (await deliver({ ...event, id: `evt_${randomUUID()}` }).expect(200)).body,
    ).toMatchObject({ duplicate: false, status: 'ignored' });

    expect((await online(payment.id)).status).toBe('approved');
    expect(await paymentsOn(payment.id)).toEqual([{ amount: 1500 }]);
    const [after] = await t.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, visit));
    expect(after!.status).toBe('completed');
    expect(await eventRow(event.id)).toMatchObject({
      status: 'applied',
      onlinePaymentId: payment.id,
    });
  });

  it('matches a desk request by the gateway’s transaction ID alone', async () => {
    const visit = await checkedIn(1200);
    const invoice = (
      await desk('post', `/appointments/${visit}/invoice`).expect(200)
    ).body as { id: string };
    await desk('post', `/invoices/${invoice.id}/payment-requests`)
      .send({ method: 'easypaisa', mobile: '0300 1234567', amount: 1200 })
      .expect(201);
    const [request] = await t.db
      .select()
      .from(paymentRequests)
      .where(eq(paymentRequests.invoiceId, invoice.id));
    expect(request!.gatewayTxnId).toMatch(/^SBX-/);

    const event = approval({ transactionId: request!.gatewayTxnId });
    expect((await deliver(event).expect(200)).body).toMatchObject({
      status: 'applied',
    });
    const [paid] = await t.db
      .select()
      .from(paymentRequests)
      .where(eq(paymentRequests.id, request!.id));
    expect(paid!.status).toBe('approved');
    expect(await eventRow(event.id)).toMatchObject({
      paymentRequestId: request!.id,
    });
  });

  it('keeps one for a transaction ID it doesn’t know yet, and applies it once it does', async () => {
    const visit = await checkedIn(900);
    const payment = await paying(visit, 900);
    // As if the gateway hadn't told us its ID when the payment started.
    await t.db
      .update(onlinePayments)
      .set({ gatewayTxnId: null })
      .where(eq(onlinePayments.id, payment.id));
    const txn = `SBX-${randomUUID().slice(0, 12).toUpperCase()}`;
    const event = approval({ transactionId: txn, amount: 900 });
    expect((await deliver(event).expect(200)).body).toMatchObject({
      status: 'unmatched',
    });
    expect((await online(payment.id)).status).toBe('pending');

    await t
      .get(PaymentWebhooksService)
      .recordTransactionId('online', payment.providerRef, 'sandbox', txn);
    expect(await eventRow(event.id)).toMatchObject({
      status: 'applied',
      onlinePaymentId: payment.id,
    });
    expect(await online(payment.id)).toMatchObject({
      status: 'approved',
      gatewayTxnId: txn,
    });
    expect(await paymentsOn(payment.id)).toEqual([{ amount: 900 }]);
  });

  it('takes an approval that comes after the payment expired, while the bill still owes it', async () => {
    const visit = await checkedIn(700);
    const payment = await paying(visit, 700);
    await t.db
      .update(onlinePayments)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(onlinePayments.id, payment.id));
    expect(
      (
        (await me('get', `/payments/${payment.id}`).expect(200))
          .body as PaymentState
      ).status,
    ).toBe('expired');

    const event = approval({ reference: payment.providerRef, amount: 700 });
    expect((await deliver(event).expect(200)).body).toMatchObject({
      status: 'late',
    });
    const after = await online(payment.id);
    expect(after.status).toBe('approved');
    expect(after.lateAt).not.toBeNull();
    expect(after.refundStatus).toBeNull();
    expect(await paymentsOn(payment.id)).toEqual([{ amount: 700 }]);
  });

  it('matches an approval six minutes late once, and the books balance', async () => {
    const visit = await checkedIn(800);
    const payment = await paying(visit, 800);
    // Started six minutes ago: the 5-minute wallet window has closed.
    const started = new Date(Date.now() - 6 * 60_000);
    await t.db
      .update(onlinePayments)
      .set({
        createdAt: started,
        expiresAt: new Date(started.getTime() + 5 * 60_000),
      })
      .where(eq(onlinePayments.id, payment.id));

    const event = approval({
      reference: payment.providerRef,
      transactionId: payment.gatewayTxnId,
      amount: 800,
    });
    // Delivered twice at once, then again under a new event id.
    const answers = (await Promise.all([deliver(event), deliver(event)])).map(
      (res) => res.body as Delivered,
    );
    expect(answers.filter((a) => !a.duplicate)).toEqual([
      { received: true, duplicate: false, status: 'late' },
    ]);
    expect(
      (await deliver({ ...event, id: `evt_${randomUUID()}` }).expect(200)).body,
    ).toMatchObject({ status: 'ignored' });

    // On the bill once.
    const paid = await t.db
      .select({ id: invoicePayments.id, amount: invoicePayments.amount })
      .from(invoicePayments)
      .where(eq(invoicePayments.onlinePaymentId, payment.id));
    expect(paid).toEqual([{ id: expect.any(String) as string, amount: 800 }]);

    // Posted once in the practice's books and once in CareConnect's, each balanced.
    const posted = await t.db
      .select({
        id: ledgerTransactions.id,
        total: sql<number>`sum(${ledgerLines.amount})`.mapWith(Number),
      })
      .from(ledgerTransactions)
      .innerJoin(
        ledgerLines,
        eq(ledgerLines.transactionId, ledgerTransactions.id),
      )
      .where(
        and(
          eq(ledgerTransactions.kind, 'online_payment'),
          eq(ledgerTransactions.sourceId, paid[0]!.id),
        ),
      )
      .groupBy(ledgerTransactions.id);
    expect(posted).toHaveLength(2);
    expect(posted.map((p) => p.total)).toEqual([0, 0]);

    // And debits equal credits across the whole ledger.
    const unbalanced = await t.db
      .select({ id: ledgerLines.transactionId })
      .from(ledgerLines)
      .groupBy(ledgerLines.transactionId)
      .having(sql`sum(${ledgerLines.amount}) <> 0`);
    expect(unbalanced).toEqual([]);
  });

  it('refunds a late approval the bill no longer owes, and tells the patient', async () => {
    const visit = await checkedIn(1100);
    const payment = await paying(visit, 1100);
    // The patient gives up and pays cash at the desk.
    await me('post', `/payments/${payment.id}/cancel`).expect(200);
    const invoice = (
      await desk('post', `/appointments/${visit}/invoice`).expect(200)
    ).body as { id: string };
    await desk('post', `/invoices/${invoice.id}/settle`)
      .send({ amount: 1100, method: 'cash', cashReceived: 1100 })
      .expect(200);

    // Then JazzCash says the money did come.
    const event = approval({ reference: payment.providerRef, amount: 1100 });
    expect((await deliver(event).expect(200)).body).toMatchObject({
      status: 'late',
    });
    const after = await online(payment.id);
    expect(after).toMatchObject({
      status: 'cancelled',
      refundStatus: 'refunded',
    });
    expect(after.refundRef).toMatch(/^RF-/);
    expect(after.lateAt).not.toBeNull();
    // Only the cash is on the bill.
    expect(await paymentsOn(payment.id)).toEqual([]);
    const told = await t.db
      .select({ message: notificationLog.message })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, patient.id),
          eq(notificationLog.eventType, 'billing.payment_refunded'),
        ),
      );
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]!.message).toContain('Rs 1,100');
    // A decline after it closed changes nothing.
    expect(
      (
        await deliver({
          id: `evt_${randomUUID()}`,
          type: 'payment.declined',
          reference: payment.providerRef,
        }).expect(200)
      ).body,
    ).toMatchObject({ status: 'ignored' });
  });

  it('holds back an approval whose amount or transaction ID disagrees', async () => {
    const visit = await checkedIn(1500);
    const payment = await paying(visit, 1500);
    const wrongAmount = approval({
      reference: payment.providerRef,
      amount: 1499,
    });
    expect((await deliver(wrongAmount).expect(200)).body).toMatchObject({
      status: 'mismatch',
    });
    const wrongTxn = approval({
      reference: payment.providerRef,
      transactionId: 'SBX-NOTTHISONE',
    });
    expect((await deliver(wrongTxn).expect(200)).body).toMatchObject({
      status: 'mismatch',
    });
    expect((await online(payment.id)).status).toBe('pending');
    expect(await eventRow(wrongAmount.id)).toMatchObject({
      onlinePaymentId: payment.id,
      note: 'The gateway says Rs 1499; the payment is for Rs 1500',
    });
    await me('post', `/payments/${payment.id}/cancel`).expect(200);
    // Looked at: nothing to do.
    for (const event of [wrongAmount, wrongTxn]) {
      await asAdmin(
        'post',
        `/webhooks/${(await eventRow(event.id))!.id}/dismiss`,
      ).expect(200);
    }
  });

  it('lets a CareConnect admin match, dismiss and retry, and nobody else', async () => {
    await t
      .http()
      .get('/admin/payments')
      .auth(patient.token, { type: 'bearer' })
      .expect(403);

    // One the gateway sent with a reference we don't have (a typo on its side).
    const visit = await checkedIn(800);
    const payment = await paying(visit, 800);
    const stray = approval({
      reference: 'OP-FFFFFFFFFFFFFFFF',
      transactionId: `SBX-${randomUUID().slice(0, 12)}`,
      amount: 800,
    });
    expect((await deliver(stray).expect(200)).body).toMatchObject({
      status: 'unmatched',
    });
    const strayRow = (await eventRow(stray.id))!;
    let overview = (await asAdmin('get', '').expect(200)).body as Overview;
    expect(overview.attention.map((e) => e.id)).toContain(strayRow.id);
    expect(overview.recent.map((e) => e.id)).toContain(strayRow.id);

    await asAdmin('post', `/webhooks/${strayRow.id}/match`)
      .send({ reference: 'OP-0000000000000000' })
      .expect(404);
    await asAdmin('post', `/webhooks/${strayRow.id}/match`)
      .send({ reference: 'nonsense' })
      .expect(400);
    // Its transaction ID differs from the one the sandbox gave the payment.
    await t.db
      .update(onlinePayments)
      .set({ gatewayTxnId: null })
      .where(eq(onlinePayments.id, payment.id));
    const matched = await asAdmin('post', `/webhooks/${strayRow.id}/match`)
      .send({ reference: payment.providerRef.toLowerCase() })
      .expect(200);
    expect(matched.body).toMatchObject({
      status: 'applied',
      onlinePaymentId: payment.id,
    });
    expect((await online(payment.id)).status).toBe('approved');
    await asAdmin('post', `/webhooks/${strayRow.id}/match`)
      .send({ reference: payment.providerRef })
      .expect(409);

    // One nobody can place: dismissed.
    const lost = approval({
      transactionId: `SBX-${randomUUID().slice(0, 12)}`,
    });
    await deliver(lost).expect(200);
    const lostRow = (await eventRow(lost.id))!;
    await asAdmin('post', `/webhooks/${lostRow.id}/dismiss`).expect(200);
    await asAdmin('post', `/webhooks/${lostRow.id}/dismiss`).expect(409);
    overview = (await asAdmin('get', '').expect(200)).body as Overview;
    expect(overview.attention.map((e) => e.id)).not.toContain(lostRow.id);
    expect(overview.attention.map((e) => e.id)).not.toContain(strayRow.id);

    // A refund the gateway refused: listed, and sent again.
    const second = await paying(await checkedIn(600), 600);
    await me('post', `/payments/${second.id}/cancel`).expect(200);
    await t.db
      .update(onlinePayments)
      .set({ refundStatus: 'failed', refundError: 'Gateway timed out' })
      .where(eq(onlinePayments.id, second.id));
    overview = (await asAdmin('get', '').expect(200)).body as Overview;
    expect(overview.refundsToCheck).toContainEqual(
      expect.objectContaining({ id: second.id, refundStatus: 'failed' }),
    );
    const retried = await asAdmin(
      'post',
      `/refunds/online/${second.id}/retry`,
    ).expect(200);
    expect(retried.body).toMatchObject({ refundStatus: 'refunded' });
    await asAdmin('post', `/refunds/elsewhere/${second.id}/retry`).expect(404);

    // A refund the gateway finishes later is confirmed by its webhook.
    await t.db
      .update(onlinePayments)
      .set({ refundStatus: 'pending', refundedAt: null })
      .where(eq(onlinePayments.id, second.id));
    expect(
      (
        await deliver({
          id: `evt_${randomUUID()}`,
          type: 'refund.succeeded',
          reference: second.providerRef,
        }).expect(200)
      ).body,
    ).toMatchObject({ status: 'applied' });
    expect((await online(second.id)).refundStatus).toBe('refunded');
  });
});
