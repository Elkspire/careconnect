import { eq, inArray } from 'drizzle-orm';
import { DASHBOARD_WIDGET } from '@careconnect/validation';
import {
  appointments,
  clinics,
  clinicStaff,
  invoicePayments,
  invoices,
  patientAssignments,
  practicePatients,
  staffDashboards,
} from '../src/common/database/schema';
import type { DashboardPatients } from '../src/modules/clinic/dashboard.service';
import {
  createClinicWithOwner,
  createPatient,
  createPractitioner,
  createTestApp,
  createUser,
  type TestApp,
  type TestUser,
} from './support/app';

const DAY = 24 * 60 * 60 * 1000;

interface Dashboard {
  widgets: Array<{ widget: string; visible: boolean }>;
  patients: DashboardPatients | null;
  collected: { today: number; month: number | null } | null;
}

/** Each person's own widgets, and the counts on them (0064). */
describe('Dashboard (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let junior: TestUser;
  let receptionist: TestUser;
  let clinicId: string;
  let organisationId: string;
  const people: TestUser[] = [];
  const visits: string[] = [];

  const get = async (who: TestUser) =>
    (
      await t
        .http()
        .get(`/clinics/${clinicId}/dashboard`)
        .auth(who.token, { type: 'bearer' })
        .expect(200)
    ).body as Dashboard;
  const save = (who: TestUser, widgets: unknown) =>
    t
      .http()
      .put(`/clinics/${clinicId}/dashboard/widgets`)
      .auth(who.token, { type: 'bearer' })
      .send({ widgets });

  beforeAll(async () => {
    t = await createTestApp();
    const clinic = await createClinicWithOwner(t);
    owner = clinic.owner;
    clinicId = clinic.clinicId;
    const [branch] = await t.db
      .select({ organisationId: clinics.organisationId })
      .from(clinics)
      .where(eq(clinics.id, clinicId));
    organisationId = branch!.organisationId;
    junior = await createPractitioner(t);
    receptionist = await createUser();
    await t.db.insert(clinicStaff).values([
      { clinicId, userId: junior.id, role: 'junior_doctor', status: 'active' },
      {
        clinicId,
        userId: receptionist.id,
        role: 'receptionist',
        status: 'active',
      },
    ]);

    // Two patients: one first seen two months ago, one a minute ago.
    for (const [i, start] of [
      new Date(Date.now() - 62 * DAY),
      new Date(Date.now() - 60_000),
    ].entries()) {
      const person = await createPatient(t);
      people.push(person);
      const [visit] = await t.db
        .insert(appointments)
        .values({
          patientId: person.id,
          practitionerId: owner.id,
          clinicId,
          scheduledStart: start,
          scheduledEnd: new Date(start.getTime() + 15 * 60_000),
          status: 'completed',
          bookedByUserId: owner.id,
        })
        .returning();
      visits.push(visit!.id);
      if (i === 0) {
        await t.db.insert(practicePatients).values({
          organisationId,
          patientId: person.id,
          acuity: 'high',
        });
      }
    }
    await t.db.insert(patientAssignments).values({
      clinicId,
      juniorDoctorUserId: junior.id,
      patientId: people[0]!.id,
    });
    const [invoice] = await t.db
      .insert(invoices)
      .values({
        organisationId,
        clinicId,
        appointmentId: visits[1]!,
        payer: 'self_pay',
        createdBy: owner.id,
      })
      .returning();
    await t.db.insert(invoicePayments).values({
      organisationId,
      invoiceId: invoice!.id,
      amount: 1500,
      method: 'cash',
      cashReceived: 1500,
      receivedBy: owner.id,
    });
  });

  afterAll(async () => {
    await t.db
      .delete(appointments)
      .where(inArray(appointments.id, visits))
      .catch(() => undefined);
    await t.close();
  });

  it('starts with every widget, in the usual order', async () => {
    const { widgets } = await get(owner);
    expect(widgets).toEqual(
      DASHBOARD_WIDGET.map((widget) => ({ widget, visible: true })),
    );
  });

  it('counts active and new patients, and how closely they are watched', async () => {
    const { patients } = await get(owner);
    expect(patients).toEqual({
      active: 2,
      newThisMonth: 1,
      risk: { high: 1, medium: 0, low: 0, none: 1 },
    });
  });

  it('counts only a junior doctor’s assigned patients, and no money', async () => {
    const { patients, collected } = await get(junior);
    expect(patients).toMatchObject({ active: 1, newThisMonth: 0 });
    expect(collected).toBeNull();
  });

  it('shows takings to whoever takes payments, and the month to the owner', async () => {
    expect((await get(owner)).collected).toEqual({ today: 1500, month: 1500 });
    expect((await get(receptionist)).collected).toEqual({
      today: 1500,
      month: null,
    });
  });

  it('saves each person’s own widgets and order', async () => {
    const mine = [
      { widget: 'queue', visible: true },
      { widget: 'kpis', visible: false },
      { widget: 'risk', visible: false },
      { widget: 'alerts', visible: true },
      { widget: 'requests', visible: true },
      { widget: 'tasks', visible: false },
    ];
    await save(owner, mine).expect(200);
    const dashboard = await get(owner);
    expect(dashboard.widgets).toEqual(mine);
    // Nothing on screen needs them, so they aren't worked out.
    expect(dashboard.patients).toBeNull();
    expect(dashboard.collected).toBeNull();
    // Nobody else's changed.
    expect((await get(receptionist)).widgets[0]).toEqual({
      widget: 'kpis',
      visible: true,
    });
  });

  it('adds widgets newer than the saved list, and drops ones that are gone', async () => {
    await t.db
      .update(staffDashboards)
      .set({
        widgets: [
          { widget: 'old' as 'risk', visible: true },
          { widget: 'risk', visible: false },
        ],
      })
      .where(eq(staffDashboards.userId, owner.id));
    expect((await get(owner)).widgets).toEqual([
      { widget: 'risk', visible: false },
      { widget: 'kpis', visible: true },
      { widget: 'alerts', visible: true },
      { widget: 'requests', visible: true },
      { widget: 'queue', visible: true },
      { widget: 'tasks', visible: true },
    ]);
  });

  it('refuses unknown and repeated widgets, and people from elsewhere', async () => {
    await save(owner, [{ widget: 'nope', visible: true }]).expect(400);
    await save(owner, [
      { widget: 'risk', visible: true },
      { widget: 'risk', visible: false },
    ]).expect(400);
    const stranger = await createUser();
    await save(stranger, []).expect(403);
    await t
      .http()
      .get(`/clinics/${clinicId}/dashboard`)
      .auth(stranger.token, { type: 'bearer' })
      .expect(403);
  });
});
