import { and, eq } from 'drizzle-orm';
import type { TaskPriority } from '@careconnect/validation';
import {
  appointments,
  auditLog,
  clinicStaff,
  notificationLog,
  patientAssignments,
  tasks,
} from '../src/common/database/schema';
import { toClinicDateString } from '../src/modules/booking/availability';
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
const day = (offset: number) =>
  toClinicDateString(new Date(Date.now() + offset * DAY));

interface Task {
  id: string;
  title: string;
  details: string | null;
  priority: TaskPriority;
  dueOn: string;
  patientId: string | null;
  patientName: string | null;
  assignedTo: string | null;
  assigneeIssue: string | null;
  createdBy: string | null;
  doneAt: string | null;
  canEdit: boolean;
  canComplete: boolean;
}

/** Tasks between a branch's staff (0065). */
describe('Tasks (e2e)', () => {
  let t: TestApp;
  let clinicId: string;
  let owner: TestUser;
  let doctor: TestUser;
  let junior: TestUser;
  let nurse: TestUser;
  let receptionist: TestUser;
  let billing: TestUser;
  /** Assigned to the junior doctor. */
  let mine: TestUser;
  let other: TestUser;
  const visits: string[] = [];

  const as = (who: TestUser, method: 'get' | 'post' | 'put' | 'delete') => ({
    to: (path: string) =>
      t
        .http()
        [method](`/clinics/${clinicId}${path}`)
        .auth(who.token, { type: 'bearer' }),
  });
  const list = async (who: TestUser, scope = 'mine') =>
    (await as(who, 'get').to(`/tasks?scope=${scope}`).expect(200))
      .body as Task[];
  const titles = async (who: TestUser, scope?: string) =>
    (await list(who, scope)).map((x) => x.title);
  const body = (to: TestUser, over: Record<string, unknown> = {}) => ({
    title: 'Call back',
    priority: 'medium',
    dueOn: day(0),
    assignedTo: to.id,
    ...over,
  });
  const about = (p: TestUser) => ({
    patient: { patientId: p.id, familyMemberId: null },
  });
  const give = async (
    from: TestUser,
    to: TestUser,
    over?: Record<string, unknown>,
  ) =>
    (
      (await as(from, 'post').to('/tasks').send(body(to, over)).expect(201))
        .body as { id: string }
    ).id;

  beforeAll(async () => {
    t = await createTestApp();
    const clinic = await createClinicWithOwner(t);
    owner = clinic.owner;
    clinicId = clinic.clinicId;
    doctor = await createPractitioner(t);
    junior = await createPractitioner(t);
    [nurse, receptionist, billing] = [
      await createUser(),
      await createUser(),
      await createUser(),
    ];
    await t.db.insert(clinicStaff).values(
      (
        [
          [doctor, 'doctor'],
          [junior, 'junior_doctor'],
          [nurse, 'nurse'],
          [receptionist, 'receptionist'],
          [billing, 'billing'],
        ] as const
      ).map(([who, role]) => ({
        clinicId,
        userId: who.id,
        role,
        status: 'active' as const,
        fullName: role,
        revokedPermissions: role === 'receptionist' ? ['viewRecords'] : [],
      })),
    );
    mine = await createPatient(t);
    other = await createPatient(t);
    for (const person of [mine, other]) {
      const start = new Date(Date.now() - DAY);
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
    }
    await t.db.insert(patientAssignments).values({
      clinicId,
      juniorDoctorUserId: junior.id,
      patientId: mine.id,
    });
  });

  afterEach(async () => {
    await t.db.delete(tasks).where(eq(tasks.branchId, clinicId));
  });

  afterAll(async () => {
    for (const id of visits) {
      await t.db.delete(appointments).where(eq(appointments.id, id));
    }
    await t.close();
  });

  it('is seen by whoever has it, whoever gave it and the owner', async () => {
    await give(doctor, nurse, {
      details: 'Ask about the rash',
      ...about(mine),
    });
    const [task] = await list(nurse);
    expect(task).toMatchObject({
      title: 'Call back',
      details: 'Ask about the rash',
      priority: 'medium',
      dueOn: day(0),
      patientId: mine.id,
      assignedTo: nurse.id,
      createdBy: doctor.id,
      assigneeIssue: null,
      doneAt: null,
      canEdit: false,
      canComplete: true,
    });
    expect(task!.patientName).toBeTruthy();
    expect(await titles(doctor)).toEqual([]);
    expect(await titles(doctor, 'given')).toEqual(['Call back']);
    expect(await titles(owner, 'all')).toEqual(['Call back']);
    expect(await titles(receptionist)).toEqual([]);
    for (const who of [doctor, nurse, billing]) {
      await as(who, 'get').to('/tasks?scope=all').expect(403);
    }
  });

  it('lists the soonest first, then the most urgent, with done ones last', async () => {
    const make = (title: string, priority: string, due: number) =>
      give(nurse, nurse, { title, priority, dueOn: day(due) });
    await make('tomorrow', 'high', 1);
    await make('low', 'low', 0);
    await make('high', 'high', 0);
    const done = await make('done', 'high', 0);
    await as(nurse, 'post').to(`/tasks/${done}/done`).send({ done: true });
    expect(await titles(nurse)).toEqual(['high', 'low', 'tomorrow', 'done']);
  });

  it('is ticked off by its assignee and can be reopened; others get nowhere', async () => {
    const id = await give(doctor, nurse);
    await as(receptionist, 'post')
      .to(`/tasks/${id}/done`)
      .send({ done: true })
      .expect(404);
    await as(nurse, 'post').to(`/tasks/${id}/done`).send({ done: true });
    const [done] = await list(doctor, 'given');
    expect(done!.doneAt).not.toBeNull();
    // A second tick keeps the first one's time.
    await as(owner, 'post').to(`/tasks/${id}/done`).send({ done: true });
    expect((await list(doctor, 'given'))[0]!.doneAt).toBe(done!.doneAt);
    await as(doctor, 'put').to(`/tasks/${id}`).send(body(nurse)).expect(404);
    await as(nurse, 'post').to(`/tasks/${id}/done`).send({ done: false });
    expect((await list(nurse))[0]!.doneAt).toBeNull();
  });

  it('drops off the lists a month after it was done', async () => {
    const id = await give(nurse, nurse);
    await t.db
      .update(tasks)
      .set({ doneAt: new Date(Date.now() - 31 * DAY) })
      .where(eq(tasks.id, id));
    expect(await titles(nurse)).toEqual([]);
  });

  it('is changed and deleted by whoever gave it, or the owner', async () => {
    const id = await give(doctor, nurse);
    await as(nurse, 'put').to(`/tasks/${id}`).send(body(nurse)).expect(403);
    await as(nurse, 'delete').to(`/tasks/${id}`).expect(403);
    await as(doctor, 'put')
      .to(`/tasks/${id}`)
      .send(body(receptionist, { title: 'Ring them', priority: 'high' }))
      .expect(200);
    expect(await titles(nurse)).toEqual([]);
    expect((await list(receptionist))[0]).toMatchObject({
      title: 'Ring them',
      priority: 'high',
    });
    await as(owner, 'delete').to(`/tasks/${id}`).expect(200);
    expect(await titles(receptionist)).toEqual([]);
  });

  it('refuses a past due date, unless it was already that', async () => {
    const res = await as(nurse, 'post')
      .to('/tasks')
      .send(body(nurse, { dueOn: day(-1) }))
      .expect(400);
    expect(res.body).toMatchObject({ code: 'due_in_past' });
    const id = await give(nurse, nurse);
    await t.db
      .update(tasks)
      .set({ dueOn: day(-2) })
      .where(eq(tasks.id, id));
    const edit = (due: number) =>
      as(nurse, 'put')
        .to(`/tasks/${id}`)
        .send(body(nurse, { dueOn: day(due) }));
    await edit(-2).expect(200);
    await edit(-1).expect(400);
    for (const bad of [
      { dueOn: '2026-02-31' },
      { title: '  ' },
      { priority: 'urgent' },
    ]) {
      await as(nurse, 'post').to('/tasks').send(body(nurse, bad)).expect(400);
    }
  });

  it('never shows a junior doctor a patient they aren’t assigned', async () => {
    const refused = await as(owner, 'post')
      .to('/tasks')
      .send(body(junior, about(other)))
      .expect(400);
    expect(refused.body).toMatchObject({ code: 'assignee_not_assigned' });
    await as(junior, 'post')
      .to('/tasks')
      .send(body(nurse, about(other)))
      .expect(404);

    const id = await give(owner, junior, about(mine));
    expect(await titles(junior)).toEqual(['Call back']);
    await t.db
      .delete(patientAssignments)
      .where(eq(patientAssignments.juniorDoctorUserId, junior.id));
    expect(await titles(junior)).toEqual([]);
    await as(junior, 'post')
      .to(`/tasks/${id}/done`)
      .send({ done: true })
      .expect(404);
    // The owner sees it needs someone else.
    expect((await list(owner, 'given'))[0]!.assigneeIssue).toBe(
      'cannot_see_patient',
    );
    await t.db.insert(patientAssignments).values({
      clinicId,
      juniorDoctorUserId: junior.id,
      patientId: mine.id,
    });
  });

  it('says when whoever has it has left the team', async () => {
    const temp = await createUser();
    await t.db.insert(clinicStaff).values({
      clinicId,
      userId: temp.id,
      role: 'nurse',
      status: 'active',
    });
    await give(doctor, temp);
    await t.db
      .update(clinicStaff)
      .set({ status: 'revoked' })
      .where(eq(clinicStaff.userId, temp.id));
    expect((await list(doctor, 'given'))[0]!.assigneeIssue).toBe('left');
    await as(temp, 'get').to('/tasks').expect(403);
    const res = await as(doctor, 'post')
      .to('/tasks')
      .send(body(temp))
      .expect(400);
    expect(res.body).toMatchObject({ code: 'assignee_gone' });
  });

  it('shows on the patient’s record, to staff who read records', async () => {
    await give(doctor, nurse, about(mine));
    await give(doctor, nurse, { title: 'About nobody' });
    const onRecord = async (who: TestUser, p: TestUser) =>
      (await as(who, 'get').to(`/patients/${p.id}/tasks`).expect(200))
        .body as Task[];
    const [task, ...rest] = await onRecord(junior, mine);
    expect(rest).toEqual([]);
    expect(task).toMatchObject({ canComplete: false, canEdit: false });
    expect(await onRecord(doctor, other)).toEqual([]);
    await as(junior, 'get').to(`/patients/${other.id}/tasks`).expect(404);
    await as(receptionist, 'get').to(`/patients/${mine.id}/tasks`).expect(403);
  });

  it('works for billing staff, who can’t look patients up', async () => {
    await give(owner, billing, { title: 'Chase the claim' });
    expect(await titles(billing)).toEqual(['Chase the claim']);
    await give(billing, billing);
    await as(billing, 'post')
      .to('/tasks')
      .send(body(owner, about(mine)))
      .expect(403);
    const assignees = await as(billing, 'get')
      .to('/tasks/assignees')
      .expect(200);
    expect(
      (assignees.body as Array<{ userId: string }>).map((s) => s.userId),
    ).toEqual(expect.arrayContaining([owner.id, nurse.id, billing.id]));
  });

  it('keeps branches apart', async () => {
    const id = await give(owner, nurse);
    const elsewhere = await createClinicWithOwner(t);
    await as(elsewhere.owner, 'get').to('/tasks').expect(403);
    await t
      .http()
      .delete(`/clinics/${elsewhere.clinicId}/tasks/${id}`)
      .auth(elsewhere.owner.token, { type: 'bearer' })
      .expect(404);
    expect(await titles(nurse)).toEqual(['Call back']);
  });

  it('tells the assignee, without saying what or who it’s about', async () => {
    const told = () =>
      t.db
        .select({ message: notificationLog.message })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.recipientUserId, doctor.id),
            eq(notificationLog.eventType, 'task.assigned'),
            eq(notificationLog.channel, 'in_app'),
          ),
        );
    await give(doctor, doctor);
    expect(await told()).toEqual([]);
    const id = await give(owner, doctor, {
      title: 'Review HbA1c',
      priority: 'high',
      ...about(mine),
    });
    const [message, ...rest] = await told();
    expect(rest).toEqual([]);
    expect(message!.message).not.toContain('HbA1c');
    // In the app and by email; never by SMS or WhatsApp.
    const channels = await t.db
      .select({ channel: notificationLog.channel })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, doctor.id),
          eq(notificationLog.eventType, 'task.assigned'),
        ),
      );
    const used = channels.map((c) => c.channel);
    expect(used).toEqual(expect.arrayContaining(['in_app', 'email']));
    expect(used).not.toContain('sms');
    expect(used).not.toContain('whatsapp');
    // Changing anything but who has it says nothing new.
    await as(owner, 'put').to(`/tasks/${id}`).send(body(doctor)).expect(200);
    expect(await told()).toHaveLength(1);
  });

  it('is on the audit trail, with the patient', async () => {
    const id = await give(doctor, nurse, about(mine));
    await as(nurse, 'post').to(`/tasks/${id}/done`).send({ done: true });
    const entries = await t.db
      .select({
        action: auditLog.action,
        resourceType: auditLog.resourceType,
        patientId: auditLog.patientId,
      })
      .from(auditLog)
      .where(eq(auditLog.resourceId, id));
    expect(entries).toEqual(
      expect.arrayContaining([
        { action: 'create', resourceType: 'task', patientId: mine.id },
        { action: 'update', resourceType: 'task_done', patientId: mine.id },
      ]),
    );
  });
});
