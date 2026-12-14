import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import {
  appointments,
  authUsers,
  billableServices,
  clinicStaff,
  clinics,
  discountPresets,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createUser,
  createTestApp,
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

interface Totals {
  subtotal: number;
  cover: number;
  discount: number;
  total: number;
  paid: number;
  balance: number;
}
interface Invoice {
  id: string;
  number: number;
  payer: string;
  open: boolean;
  discountName: string | null;
  items: Array<{
    id: string;
    description: string;
    price: number;
    cover: number;
    isVisitFee: boolean;
  }>;
  payments: Array<{ id: string; number: number; amount: number }>;
  totals: Totals;
}
interface Desk {
  toCollect: Array<{ appointmentId: string; totals: Totals }>;
  paidToday: Array<{ paymentId: string; amount: number; method: string }>;
}

/**
 * Billing (0053_billing.sql): the owner's price list, discount presets and
 * payer cover; one invoice per visit with the payer's share and a discount
 * taken off; payments at the desk, in advance or once the doctor is done.
 */
describe('Billing (e2e)', () => {
  let t: TestApp;
  let patient: TestUser;
  let otherClinic: { owner: TestUser; clinicId: string };
  let organisationId: string;
  let savedRules: Array<{ payer: string; category: string; percent: number }>;
  const tag = randomUUID().slice(0, 6);

  const owner = () => tokens.doctor();
  const desk = () => tokens.receptionist();
  const call = (
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    token = desk(),
  ) => t.http()[method](`${CLINIC}${path}`).auth(token, { type: 'bearer' });

  beforeAll(async () => {
    t = await createTestApp();
    patient = await createPatient(t, 'Billing Patient');
    otherClinic = await createClinicWithOwner(t);
    const settings = await call('get', '/billing/settings').expect(200);
    savedRules = (settings.body as { coverRules: typeof savedRules })
      .coverRules;
    const [clinic] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, SEED.clinicId));
    organisationId = clinic!.organisationId;
  });
  afterEach(() => releaseAppointments(t, [patient.id]));
  afterAll(async () => {
    await call('put', '/billing/cover-rules', owner()).send({
      rules: savedRules,
    });
    await t.db
      .delete(appointments)
      .where(eq(appointments.patientId, patient.id));
    await t.db
      .delete(billableServices)
      .where(
        and(
          eq(billableServices.organisationId, organisationId),
          like(billableServices.name, `% ${tag}`),
        ),
      );
    await t.db
      .delete(discountPresets)
      .where(
        and(
          eq(discountPresets.organisationId, organisationId),
          like(discountPresets.name, `% ${tag}`),
        ),
      );
    await t.close();
  });

  /** A visit today at Rs 1,500, checked in with these choices. */
  async function checkedIn(
    checkIn: { payer?: string; collectPayment?: string } = {},
  ) {
    const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
    const [row] = await t.db
      .insert(appointments)
      .values({
        patientId: patient.id,
        practitionerId: SEED.doctorId,
        clinicId: SEED.clinicId,
        ...(await freeVisitWindow(t, noon)),
        status: 'booked',
        fee: '1500',
      })
      .returning();
    await call('post', '/check-in')
      .send({ appointmentId: row!.id, ...checkIn })
      .expect(201);
    return row!.id;
  }
  const open = async (appointmentId: string) =>
    (await call('post', `/appointments/${appointmentId}/invoice`).expect(200))
      .body as Invoice;
  const toBilling = (appointmentId: string) =>
    t.db
      .update(appointments)
      .set({ visitStage: 'billing' })
      .where(eq(appointments.id, appointmentId));
  const addService = async (name: string, price: number, category: string) =>
    (
      (
        await call('post', '/billing/services', owner())
          .send({ name: `${name} ${tag}`, price, category })
          .expect(201)
      ).body as { id: string }
    ).id;

  describe('the practice’s settings', () => {
    it('lets the owner keep a price list, with one of each name', async () => {
      const id = await addService('ECG', 800, 'procedure');
      await call('post', '/billing/services', owner())
        .send({ name: `ecg ${tag}`, price: 900, category: 'procedure' })
        .expect(409);
      await call('put', `/billing/services/${id}`, owner())
        .send({ name: `ECG ${tag}`, price: 850, category: 'procedure' })
        .expect(200);
      const body: unknown = (await call('get', '/billing/settings').expect(200))
        .body;
      expect(
        (body as { services: Array<{ id: string; price: number }> }).services,
      ).toContainEqual(expect.objectContaining({ id, price: 850 }));
      await call('delete', `/billing/services/${id}`, owner()).expect(204);
    });

    it('keeps prices, discounts and cover with the owner', async () => {
      await call('post', '/billing/services')
        .send({ name: `X ${tag}`, price: 1, category: 'other' })
        .expect(403);
      await call('post', '/billing/discounts')
        .send({ name: `X ${tag}`, percent: 10 })
        .expect(403);
      await call('put', '/billing/cover-rules').send({ rules: [] }).expect(403);
    });

    it('refuses a self-pay cover rule and a 0% discount', async () => {
      await call('put', '/billing/cover-rules', owner())
        .send({
          rules: [{ payer: 'self_pay', category: 'lab', percent: 50 }],
        })
        .expect(400);
      await call('post', '/billing/discounts', owner())
        .send({ name: `Zero ${tag}`, percent: 0 })
        .expect(400);
    });

    it('is the practice’s: another practice can’t reach it', () =>
      t
        .http()
        .get(`${CLINIC}/billing/settings`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(403));
  });

  describe('an invoice', () => {
    let nebulisation: string;
    let seniorCitizen: string;

    beforeAll(async () => {
      nebulisation = await addService('Nebulisation', 400, 'procedure');
      seniorCitizen = (
        (
          await call('post', '/billing/discounts', owner())
            .send({ name: `Senior ${tag}`, percent: 10 })
            .expect(201)
        ).body as { id: string }
      ).id;
      await call('put', '/billing/cover-rules', owner())
        .send({
          rules: [
            { payer: 'state_life', category: 'consultation', percent: 80 },
            { payer: 'sehat_card', category: 'consultation', percent: 100 },
          ],
        })
        .expect(200);
    });

    it('opens with the consultation at the payer’s cover, once', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      const invoice = await open(id);
      expect(invoice.payer).toBe('state_life');
      expect(invoice.items).toEqual([
        expect.objectContaining({ price: 1500, cover: 1200, isVisitFee: true }),
      ]);
      expect(invoice.totals).toMatchObject({ total: 300, balance: 300 });
      expect(invoice.open).toBe(true);
      // A second look is the same invoice.
      expect((await open(id)).id).toBe(invoice.id);
    });

    it('adds services, takes the discount after cover, and is paid at billing', async () => {
      const id = await checkedIn({ payer: 'state_life' });
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(201);
      const body: unknown = (
        await call('put', `/invoices/${invoice.id}`)
          .send({ payer: 'state_life', discountPresetId: seniorCitizen })
          .expect(200)
      ).body;
      // (1500 + 400 - 1200) less 10%.
      expect((body as Invoice).totals).toMatchObject({
        subtotal: 1900,
        cover: 1200,
        discount: 70,
        balance: 630,
      });
      expect((body as Invoice).discountName).toBe(`Senior ${tag}`);

      await toBilling(id);
      let row = (
        (await call('get', '/billing/desk').expect(200)).body as Desk
      ).toCollect.find((v) => v.appointmentId === id);
      expect(row?.totals.balance).toBe(630);

      // Not what the desk saw: nothing taken.
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 600, method: 'cash' })
        .expect(409);
      // Less cash handed over than due.
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 630, method: 'cash', cashReceived: 500 })
        .expect(400);
      const paid = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 630, method: 'cash', cashReceived: 1000 })
        .expect(200);
      const result = paid.body as {
        paymentId: string;
        completed: boolean;
        invoice: Invoice;
      };
      expect(result.completed).toBe(true);
      expect(result.invoice.open).toBe(false);
      expect(result.invoice.payments).toEqual([
        expect.objectContaining({ amount: 630 }),
      ]);

      const [visit] = await t.db
        .select({ status: appointments.status })
        .from(appointments)
        .where(eq(appointments.id, id));
      expect(visit?.status).toBe('completed');

      const today = (await call('get', '/billing/desk').expect(200))
        .body as Desk;
      row = today.toCollect.find((v) => v.appointmentId === id);
      expect(row).toBeUndefined();
      expect(today.paidToday).toContainEqual(
        expect.objectContaining({
          paymentId: result.paymentId,
          amount: 630,
          method: 'cash',
        }),
      );

      // Finished: the invoice can be read, not changed.
      await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(409);
      await call('get', `/invoices/${invoice.id}`).expect(200);
    });

    it('takes an advance at check-in, then only what was added', async () => {
      const id = await checkedIn({ collectPayment: 'advance' });
      // Still waiting for the doctor, but on the list to pay.
      let list = ((await call('get', '/billing/desk').expect(200)).body as Desk)
        .toCollect;
      expect(list.find((v) => v.appointmentId === id)?.totals.balance).toBe(
        1500,
      );

      const invoice = await open(id);
      const advance = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500, method: 'jazzcash' })
        .expect(200);
      expect((advance.body as { completed: boolean }).completed).toBe(false);
      list = ((await call('get', '/billing/desk').expect(200)).body as Desk)
        .toCollect;
      expect(list.find((v) => v.appointmentId === id)).toBeUndefined();

      // The consultation can't come off; paying more than the bill can't happen.
      const fee = invoice.items[0]!;
      await call('delete', `/invoices/${invoice.id}/items/${fee.id}`).expect(
        404,
      );
      await call('put', `/invoices/${invoice.id}`)
        .send({ payer: 'sehat_card', discountPresetId: null })
        .expect(409);

      const added = await call('post', `/invoices/${invoice.id}/items`)
        .send({ serviceId: nebulisation })
        .expect(201);
      expect((added.body as Invoice).totals).toMatchObject({
        total: 1900,
        paid: 1500,
        balance: 400,
      });
      await toBilling(id);
      const rest = await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 400, method: 'card' })
        .expect(200);
      const { invoice: settled } = rest.body as { invoice: Invoice };
      expect(settled.payments.map((p) => p.amount)).toEqual([1500, 400]);
      // Receipts are numbered in order.
      expect(settled.payments[1]!.number).toBe(settled.payments[0]!.number + 1);
    });

    it('closes a fully covered visit with nothing to pay', async () => {
      const id = await checkedIn({ payer: 'sehat_card' });
      const invoice = await open(id);
      expect(invoice.totals.balance).toBe(0);
      await toBilling(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 0 })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({ paymentId: null, completed: true }),
        );
    });

    it('needs a method when there is something to pay', async () => {
      const id = await checkedIn();
      const invoice = await open(id);
      await call('post', `/invoices/${invoice.id}/settle`)
        .send({ amount: 1500 })
        .expect(400);
    });

    it('is only for the desk at the visit’s branch', async () => {
      const id = await checkedIn();
      const invoice = await open(id);
      await t
        .http()
        .get(`/clinics/${otherClinic.clinicId}/invoices/${invoice.id}`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(404);
      await t
        .http()
        .post(`/clinics/${otherClinic.clinicId}/appointments/${id}/invoice`)
        .auth(otherClinic.owner.token, { type: 'bearer' })
        .expect(404);
      await t
        .http()
        .get(`${CLINIC}/invoices/${invoice.id}`)
        .auth(tokens.patient(), { type: 'bearer' })
        .expect(403);
    });

    it('isn’t opened before check-in', async () => {
      const noon = clinicDateTime(toClinicDateString(new Date()), '12:00');
      const [row] = await t.db
        .insert(appointments)
        .values({
          patientId: patient.id,
          practitionerId: SEED.doctorId,
          clinicId: SEED.clinicId,
          ...(await freeVisitWindow(t, noon)),
          status: 'booked',
        })
        .returning();
      await call('post', `/appointments/${row!.id}/invoice`).expect(409);
    });
  });

  describe('billing staff', () => {
    let billing: TestUser;
    beforeAll(async () => {
      billing = await createUser();
      await t.db.insert(clinicStaff).values({
        clinicId: SEED.clinicId,
        userId: billing.id,
        role: 'billing',
        status: 'active',
      });
    });
    afterAll(() =>
      t.db.delete(clinicStaff).where(eq(clinicStaff.userId, billing.id)),
    );

    it('take payments, but don’t set prices', async () => {
      await call('get', '/billing/desk', billing.token).expect(200);
      await call('get', '/billing/settings', billing.token).expect(200);
      await call('post', '/billing/services', billing.token)
        .send({ name: `X ${tag}`, price: 1, category: 'other' })
        .expect(403);
      await call('get', '/today', billing.token).expect(403);
    });

    it('sign in with the clinic staff card, and still the others', async () => {
      const [user] = await t.db
        .select({ email: authUsers.email })
        .from(authUsers)
        .where(eq(authUsers.id, billing.id));
      for (const role of ['staff', 'practitioner']) {
        await t
          .http()
          .get('/auth/check-role')
          .query({ email: user!.email, role })
          .expect(200)
          .expect(({ body }) => expect(body).toEqual({ ok: true }));
      }
    });
  });
});
