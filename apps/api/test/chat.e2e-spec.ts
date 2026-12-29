import { createClient } from '@supabase/supabase-js';
import { and, eq, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import {
  appointments,
  auditLog,
  chatMessages,
  chatThreads,
  clinicStaff,
  familyMembers,
  notificationLog,
  patientAssignments,
} from '../src/common/database/schema';
import {
  createClinicWithOwner,
  createPatient,
  createTestApp,
  createUser,
  type TestApp,
  type TestUser,
} from './support/app';

interface Thread {
  id: string;
  status: string;
  aboutName: string;
  familyMemberId: string | null;
  patientReadId: number;
  clinicReadId: number;
  messages: {
    id: number;
    kind: string;
    from: string;
    senderName: string;
    body: string | null;
    file: { name: string; mime: string; size: number } | null;
  }[];
}

const PDF = Buffer.from('%PDF-1.4\n% glucose diary: 160 after lunch\n%%EOF\n');

/**
 * Secure chat (0077): a patient writes to a clinic they've visited, about
 * themselves or a family member; the clinic's staff accept, reply and close.
 * Text and files are encrypted before they're stored.
 */
describe('Secure chat (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let clinicId: string;
  let patient: TestUser;
  let stranger: TestUser;
  let receptionist: TestUser;
  let junior: TestUser;
  let billing: TestUser;
  let motherId: string;
  let otherClinicId: string;

  const as = (who: TestUser) => ({
    get: (url: string) => t.http().get(url).auth(who.token, { type: 'bearer' }),
    post: (url: string, body?: object) =>
      t.http().post(url).auth(who.token, { type: 'bearer' }).send(body),
    upload: (url: string, file: Buffer, filename: string, body?: string) => {
      const req = t
        .http()
        .post(url)
        .auth(who.token, { type: 'bearer' })
        .attach('file', file, { filename, contentType: 'application/pdf' });
      return body ? req.field('body', body) : req;
    },
  });
  const C = () => `/clinics/${clinicId}/chats`;
  const visit = (patientId: string, clinic: string, doctor: string) => {
    // Long past, at a random minute: clear of anyone's schedule.
    const start = Date.UTC(2021, 0, 1) + randomInt(500_000) * 60_000;
    return t.db.insert(appointments).values({
      patientId,
      subjectType: 'self',
      practitionerId: doctor,
      clinicId: clinic,
      scheduledStart: new Date(start),
      scheduledEnd: new Date(start + 20 * 60_000),
      status: 'completed',
      visitType: 'in_clinic',
    });
  };
  const staffMember = async (
    role: 'receptionist' | 'junior_doctor' | 'billing',
    fullName: string,
  ) => {
    const user = await createUser();
    await t.db
      .insert(clinicStaff)
      .values({ clinicId, userId: user.id, role, status: 'active', fullName });
    return user;
  };
  const notices = (userId: string, eventType: string) =>
    t.db
      .select({ id: notificationLog.id })
      .from(notificationLog)
      .where(
        and(
          eq(notificationLog.recipientUserId, userId),
          eq(notificationLog.eventType, eventType),
          eq(notificationLog.channel, 'in_app'),
        ),
      );
  const audits = (resourceType: string, resourceId: string) =>
    t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, resourceType),
          eq(auditLog.resourceId, resourceId),
        ),
      );
  /** What Supabase Realtime's policy decides for this user and channel. */
  const mayWatch = (who: TestUser, topic: string) =>
    t.db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: who.id, role: 'authenticated' })}, true)`,
      );
      const rows = await tx.execute(
        sql`select public.can_watch_chat(${topic}) as ok`,
      );
      return (rows as unknown as { ok: boolean }[])[0]!.ok;
    });

  beforeAll(async () => {
    t = await createTestApp();
    ({ owner, clinicId } = await createClinicWithOwner(t));
    ({ clinicId: otherClinicId } = await createClinicWithOwner(t));
    patient = await createPatient(t, 'Rabia Noor');
    stranger = await createPatient(t, 'Not Theirs');
    receptionist = await staffMember('receptionist', 'Nadia Desk');
    junior = await staffMember('junior_doctor', 'Dr Junior Chat');
    billing = await staffMember('billing', 'Imran Bills');
    const [mother] = await t.db
      .insert(familyMembers)
      .values({
        patientId: patient.id,
        fullName: 'Ammi Noor',
        relationship: 'mother',
      })
      .returning({ id: familyMembers.id });
    motherId = mother!.id;
    await visit(patient.id, clinicId, owner.id);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('starts a conversation with a clinic they have visited, encrypted at rest', async () => {
    const contacts = (await as(patient).get('/chats/contacts').expect(200))
      .body as {
      people: { familyMemberId: string | null; name: string }[];
      clinics: { clinicId: string; doctors: { practitionerId: string }[] }[];
    };
    expect(contacts.people.map((p) => p.name)).toEqual([
      'Rabia Noor',
      'Ammi Noor',
    ]);
    expect(contacts.clinics).toEqual([
      expect.objectContaining({
        clinicId,
        doctors: [expect.objectContaining({ practitionerId: owner.id })],
      }),
    ]);

    // Not a clinic they've been to; not someone else's family member.
    await as(patient)
      .post('/chats', { clinicId: otherClinicId, body: 'Hello?' })
      .expect(404);
    await as(stranger).post('/chats', { clinicId, body: 'Hello?' }).expect(404);
    await as(patient)
      .post('/chats', {
        clinicId,
        familyMemberId: (await createPatient(t)).id,
        body: 'Hi',
      })
      .expect(404);

    const text =
      'Assalam-o-Alaikum. My sugar was 160 after lunch today. Should I change my dose?';
    const { id } = (
      await as(patient)
        .post('/chats', { clinicId, practitionerId: owner.id, body: text })
        .expect(201)
    ).body as { id: string };

    // A second "new conversation" with the same doctor goes to this one.
    const again = await as(patient)
      .post('/chats', { clinicId, practitionerId: owner.id, body: 'Me again' })
      .expect(409);
    expect(again.body).toMatchObject({
      code: 'chat_already_open',
      threadId: id,
    });

    const [stored] = await t.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.threadId, id));
    expect(stored!.bodyEnc).not.toContain('sugar');
    expect(stored!.bodyEnc!.split('.')).toHaveLength(4);

    const mine = (await as(patient).get('/chats').expect(200)).body as {
      id: string;
      status: string;
      last: { text: string };
    }[];
    expect(mine[0]).toMatchObject({
      id,
      status: 'requested',
      last: { text },
    });

    // The doctor it's addressed to hears of it, without what it says.
    expect(await notices(owner.id, 'chat.requested')).toHaveLength(1);
    expect((await as(owner).get(`${C()}/unread`).expect(200)).body).toEqual({
      count: 1,
    });
  });

  it('lets inbox staff accept, reply and close; the patient is told once per batch', async () => {
    const { id } = (
      await as(patient)
        .post('/chats', {
          clinicId,
          body: 'When will my blood report be ready?',
        })
        .expect(201)
    ).body as { id: string };

    await as(billing).get(C()).expect(403);
    const inbox = (
      await as(receptionist).get(`${C()}?filter=requests`).expect(200)
    ).body as { id: string }[];
    expect(inbox.map((r) => r.id)).toContain(id);

    // Opening it is on the audit trail with the patient; what's new isn't.
    const opened = (await as(receptionist).get(`${C()}/${id}`).expect(200))
      .body as Thread;
    expect(opened.messages.map((m) => m.body)).toEqual([
      'When will my blood report be ready?',
    ]);
    const [entry] = await audits('chat', id);
    expect(entry).toMatchObject({
      action: 'view',
      patientId: patient.id,
      actorRole: 'receptionist',
    });
    await as(receptionist).get(`${C()}/${id}/messages?after=0`).expect(200);
    expect(await audits('chat', id)).toHaveLength(1);

    await as(receptionist)
      .post(`${C()}/${id}/messages`, { body: 'Too early' })
      .expect(409);
    await as(receptionist).post(`${C()}/${id}/accept`).expect(200);
    await as(owner).post(`${C()}/${id}/accept`).expect(409);

    await as(receptionist)
      .post(`${C()}/${id}/messages`, { body: 'Tomorrow morning, after 10.' })
      .expect(201);
    await as(receptionist)
      .post(`${C()}/${id}/messages`, { body: 'We will message you.' })
      .expect(201);
    expect(await notices(patient.id, 'chat.reply')).toHaveLength(1);
    expect((await as(patient).get('/chats/unread').expect(200)).body).toEqual({
      count: 1,
    });

    const seen = (await as(patient).get(`/chats/${id}`).expect(200))
      .body as Thread;
    expect(seen.messages.map((m) => [m.kind, m.from, m.senderName])).toEqual([
      ['message', 'patient', 'Rabia Noor'],
      ['accepted', 'staff', 'Nadia Desk'],
      ['message', 'staff', 'Nadia Desk'],
      ['message', 'staff', 'Nadia Desk'],
    ]);
    const newest = seen.messages.at(-1)!.id;
    // Reading ahead, or backwards, does nothing.
    await as(patient)
      .post(`/chats/${id}/read`, { upTo: newest + 100 })
      .expect(200);
    expect((await as(patient).get('/chats/unread').expect(200)).body).toEqual({
      count: 1,
    });
    await as(patient).post(`/chats/${id}/read`, { upTo: newest }).expect(200);
    expect((await as(patient).get('/chats/unread').expect(200)).body).toEqual({
      count: 0,
    });
    await as(patient).post(`/chats/${id}/read`, { upTo: 1 }).expect(200);
    const [row] = await t.db
      .select()
      .from(chatThreads)
      .where(eq(chatThreads.id, id));
    expect(row!.patientReadId).toBe(newest);

    // A reply after they've read: told again.
    await as(owner)
      .post(`${C()}/${id}/messages`, { body: 'Report is ready.' })
      .expect(201);
    expect(await notices(patient.id, 'chat.reply')).toHaveLength(2);

    await as(owner).post(`${C()}/${id}/close`).expect(200);
    const closed = await as(patient)
      .post(`/chats/${id}/messages`, { body: 'Thanks!' })
      .expect(409);
    expect(closed.body).toMatchObject({ code: 'chat_closed' });
    await as(owner).post(`${C()}/${id}/messages`, { body: 'x' }).expect(409);
    await as(owner).post(`${C()}/${id}/reopen`).expect(200);
    await as(patient)
      .post(`/chats/${id}/messages`, { body: 'Thanks!' })
      .expect(201);
    expect(await audits('chat_message', id)).toHaveLength(3);
    expect((await audits('chat', id)).map((a) => a.action).sort()).toEqual([
      'update',
      'update',
      'update',
      'view',
    ]);
    await as(owner).post(`${C()}/${id}/close`).expect(200);
  });

  it('carries files encrypted, checks what they really are, and audits staff opening them', async () => {
    const { id } = (
      await as(patient)
        .post('/chats', {
          clinicId,
          familyMemberId: motherId,
          body: 'Ammi has swelling in her feet',
        })
        .expect(201)
    ).body as { id: string };

    // A text file named .pdf, and nothing at all, are refused.
    const fake = await as(patient)
      .upload(`/chats/${id}/messages`, Buffer.from('not a pdf'), 'diary.pdf')
      .expect(415);
    expect(fake.body).toMatchObject({ code: 'chat_file_type' });
    await as(patient).post(`/chats/${id}/messages`, {}).expect(400);

    await as(patient)
      .upload(
        `/chats/${id}/messages`,
        PDF,
        'Glucose_diary_Nov.pdf',
        'Attached is her diary.',
      )
      .expect(201);
    const thread = (await as(patient).get(`/chats/${id}`).expect(200))
      .body as Thread;
    const withFile = thread.messages.at(-1)!;
    expect(withFile).toMatchObject({
      body: 'Attached is her diary.',
      file: {
        name: 'Glucose_diary_Nov.pdf',
        mime: 'application/pdf',
        size: PDF.length,
      },
    });
    expect(thread).toMatchObject({
      aboutName: 'Ammi Noor',
      familyMemberId: motherId,
    });

    // In storage it's ciphertext, and the name isn't in the database.
    const [stored] = await t.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, withFile.id));
    expect(stored!.fileNameEnc).not.toContain('Glucose');
    const storage = createClient(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const { data } = await storage.storage
      .from('chat-files')
      .download(stored!.filePath!);
    const raw = Buffer.from(await data!.arrayBuffer());
    expect(raw.includes(Buffer.from('glucose'))).toBe(false);
    expect(raw.equals(PDF)).toBe(false);

    const mine = await as(patient)
      .get(`/chats/${id}/messages/${withFile.id}/file`)
      .expect(200);
    expect(Buffer.from(mine.body as Buffer).equals(PDF)).toBe(true);
    expect(mine.headers['content-type']).toBe('application/pdf');
    expect(mine.headers['content-disposition']).toContain(
      'Glucose_diary_Nov.pdf',
    );
    await as(stranger)
      .get(`/chats/${id}/messages/${withFile.id}/file`)
      .expect(404);

    await as(owner).post(`${C()}/${id}/accept`).expect(200);
    const theirs = await as(owner)
      .get(`${C()}/${id}/messages/${withFile.id}/file`)
      .expect(200);
    expect(Buffer.from(theirs.body as Buffer).equals(PDF)).toBe(true);
    const [opened] = await audits('chat_attachment', id);
    expect(opened).toMatchObject({
      action: 'view',
      patientId: patient.id,
      actorRole: 'owner',
    });
    expect(opened!.metadata).toMatchObject({
      messageId: withFile.id,
      familyMemberId: motherId,
    });

    // A caregiver's conversation: on the Caregivers tab, not on Patients.
    const caregivers = (
      await as(owner).get(`${C()}?filter=caregivers`).expect(200)
    ).body as { id: string; familyMemberName: string }[];
    expect(caregivers).toEqual([
      expect.objectContaining({ id, familyMemberName: 'Ammi Noor' }),
    ]);
    const patientsTab = (
      await as(owner).get(`${C()}?filter=patients`).expect(200)
    ).body as { id: string }[];
    expect(patientsTab.map((r) => r.id)).not.toContain(id);
    const found = (await as(owner).get(`${C()}?q=ammi`).expect(200)).body as {
      id: string;
    }[];
    expect(found.map((r) => r.id)).toEqual([id]);
  });

  it('keeps junior doctors to their assigned patients, and others out', async () => {
    const [thread] = await t.db
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(
        and(
          eq(chatThreads.patientId, patient.id),
          eq(chatThreads.familyMemberId, motherId),
        ),
      );
    const id = thread!.id;

    expect((await as(junior).get(C()).expect(200)).body).toEqual([]);
    await as(junior).get(`${C()}/${id}`).expect(404);
    expect(await mayWatch(junior, `chat:${id}`)).toBe(false);

    await t.db.insert(patientAssignments).values({
      clinicId,
      juniorDoctorUserId: junior.id,
      patientId: patient.id,
      subjectType: 'family_member',
      familyMemberId: motherId,
    });
    const list = (await as(junior).get(C()).expect(200)).body as {
      id: string;
    }[];
    expect(list.map((r) => r.id)).toEqual([id]);
    await as(junior).get(`${C()}/${id}`).expect(200);
    expect(await mayWatch(junior, `chat:${id}`)).toBe(true);

    await as(stranger).get(`/chats/${id}`).expect(404);
    await as(stranger)
      .post(`/chats/${id}/messages`, { body: 'hi' })
      .expect(404);
  });

  it('lets only the conversation’s people listen on its Realtime channels', async () => {
    const [thread] = await t.db
      .select({ id: chatThreads.id })
      .from(chatThreads)
      .where(eq(chatThreads.patientId, patient.id))
      .limit(1);
    const id = thread!.id;

    expect(await mayWatch(patient, `chats:${patient.id}`)).toBe(true);
    expect(await mayWatch(patient, `chat:${id}`)).toBe(true);
    expect(await mayWatch(stranger, `chats:${patient.id}`)).toBe(false);
    expect(await mayWatch(stranger, `chat:${id}`)).toBe(false);
    expect(await mayWatch(patient, `chat-inbox:${clinicId}`)).toBe(false);

    expect(await mayWatch(receptionist, `chat-inbox:${clinicId}`)).toBe(true);
    expect(await mayWatch(receptionist, `chat:${id}`)).toBe(true);
    expect(await mayWatch(receptionist, `chat-inbox:${otherClinicId}`)).toBe(
      false,
    );
    expect(await mayWatch(billing, `chat-inbox:${clinicId}`)).toBe(false);
    expect(await mayWatch(billing, `chat:${id}`)).toBe(false);
    expect(await mayWatch(receptionist, 'chat:not-a-uuid')).toBe(false);

    // Taking "message patients" away shuts them out, of the API as well.
    await t.db
      .update(clinicStaff)
      .set({ revokedPermissions: ['messagePatients'] })
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, receptionist.id),
        ),
      );
    expect(await mayWatch(receptionist, `chat-inbox:${clinicId}`)).toBe(false);
    await as(receptionist).get(C()).expect(403);
    await t.db
      .update(clinicStaff)
      .set({ revokedPermissions: [] })
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, receptionist.id),
        ),
      );
  });

  it('tells the patient when the clinic declines, and they can write again', async () => {
    const { id } = (
      await as(patient)
        .post('/chats', {
          clinicId,
          body: 'Doctor sahiba, can I take Brufen for back pain?',
        })
        .expect(201)
    ).body as { id: string };
    await as(owner).post(`${C()}/${id}/decline`).expect(200);
    expect(await notices(patient.id, 'chat.declined')).toHaveLength(1);
    await as(patient)
      .post(`/chats/${id}/messages`, { body: 'Please?' })
      .expect(409);
    await as(patient)
      .post('/chats', { clinicId, body: 'A new question' })
      .expect(201);
    const closedTab = (await as(owner).get(`${C()}?filter=closed`).expect(200))
      .body as { id: string; status: string }[];
    expect(closedTab).toContainEqual(
      expect.objectContaining({ id, status: 'declined' }),
    );
  });
});
