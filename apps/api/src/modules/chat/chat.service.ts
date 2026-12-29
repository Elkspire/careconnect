import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CHAT_ACTIVE_STATUSES,
  CHAT_FILE_MAX_BYTES,
  type ChatFileMime,
  type ChatMessageKind,
  type ChatThreadStatus,
} from '@careconnect/shared-types';
import type { ChatInboxQuery, StartChatInput } from '@careconnect/validation';
import {
  and,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  chatMessages,
  chatThreads,
  clinicStaff,
  clinics,
  familyMembers,
  patients,
  practitioners,
} from '../../common/database/schema';
import { SUPABASE_STORAGE } from '../../common/storage/storage.module';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';
import { CHAT_CRYPTO, type ChatCrypto } from './chat-crypto';

const BUCKET = 'chat-files';
/** Messages per page: the newest first, then earlier on request. */
const PAGE = 50;
/** Conversations in the clinic's inbox at once. */
const INBOX_LIMIT = 100;
/** Longest preview of the last message in a list. */
const PREVIEW = 120;

export interface ChatUpload {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface ChatMessageView {
  id: number;
  kind: ChatMessageKind;
  from: 'patient' | 'staff';
  senderName: string;
  /** Null for an event, a file on its own, or text that can't be opened. */
  body: string | null;
  file: { name: string; mime: ChatFileMime; size: number } | null;
  /** The text or file name couldn't be decrypted (a key no longer listed). */
  unreadable: boolean;
  createdAt: Date;
}

/** One conversation, as either side sees it. */
export interface ChatThreadView {
  id: string;
  status: ChatThreadStatus;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  practitionerName: string | null;
  /** The account holder, who writes on the patient's side. */
  patientId: string;
  accountHolderName: string;
  /** Who it's about: the account holder, or a family member. */
  familyMemberId: string | null;
  aboutName: string;
  relationship: string | null;
  patientReadId: number;
  clinicReadId: number;
  messages: ChatMessageView[];
  hasEarlier: boolean;
}

/** What's new since the page's newest message. */
export interface ChatUpdate {
  status: ChatThreadStatus;
  patientReadId: number;
  clinicReadId: number;
  messages: ChatMessageView[];
}

type Side =
  | { as: 'patient'; userId: string }
  | { as: 'staff'; clinicId: string; userId: string };

type ThreadRow = {
  id: string;
  status: ChatThreadStatus;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  practitionerId: string | null;
  practitionerName: string | null;
  patientId: string;
  accountHolderName: string;
  patientEmail: string | null;
  patientPhone: string | null;
  patientLanguage: string;
  familyMemberId: string | null;
  familyMemberName: string | null;
  relationship: string | null;
  patientReadId: number;
  clinicReadId: number;
};

/** PDF and the photo formats browsers show, by their first bytes, not their name. */
function sniff(buffer: Buffer): ChatFileMime | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => buffer[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return 'image/png';
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * A file's name as typed: browsers send UTF-8 that the upload parser reads
 * as Latin-1 (so an Urdu name arrives garbled). Folders, control characters
 * and runs of spaces go; it's cut to 120 characters, keeping the extension.
 */
export function cleanFileName(raw: string): string {
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  const name = (decoded.includes('\uFFFD') ? raw : decoded)
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) return 'file';
  if (name.length <= 120) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
  return name.slice(0, 120 - ext.length) + ext;
}

const preview = (text: string) =>
  text.length > PREVIEW ? `${text.slice(0, PREVIEW - 1)}…` : text;

/**
 * Secure chat between a patient (the account holder, for themselves or a
 * family member they look after) and a clinic. Everything people write is
 * encrypted here before it's saved, and decrypted here for whoever may read
 * it: the database and the storage bucket only hold ciphertext.
 *
 * Patients may write to clinics where they've had a visit. The clinic's
 * inbox is shared by its staff with "message patients"; a junior doctor
 * sees only patients assigned to them, as everywhere else.
 */
@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SUPABASE_STORAGE) private readonly storage: SupabaseClient,
    @Inject(CHAT_CRYPTO) private readonly cryptoOrNull: ChatCrypto | null,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  private assertSetUp(): void {
    if (!this.cryptoOrNull) void this.crypto;
  }

  private get crypto(): ChatCrypto {
    if (!this.cryptoOrNull) {
      throw new ServiceUnavailableException({
        code: 'chat_not_set_up',
        message: 'Secure chat is not set up here yet',
      });
    }
    return this.cryptoOrNull;
  }

  // ---- encryption ----

  private bodyAad = (threadId: string) => `chat:${threadId}`;
  private nameAad = (threadId: string, path: string) =>
    `chat:${threadId}:name:${path}`;
  private fileAad = (threadId: string, path: string) =>
    `chat:${threadId}:file:${path}`;

  private toView(
    threadId: string,
    row: typeof chatMessages.$inferSelect,
  ): ChatMessageView {
    let unreadable = false;
    const open = (envelope: string | null, aad: string) => {
      if (!envelope) return null;
      try {
        return this.crypto.open(envelope, aad);
      } catch (err) {
        unreadable = true;
        this.logger.error(
          `Chat message ${row.id} could not be decrypted: ${(err as Error).message}`,
        );
        return null;
      }
    };
    const body = open(row.bodyEnc, this.bodyAad(threadId));
    const name = row.filePath
      ? open(row.fileNameEnc, this.nameAad(threadId, row.filePath))
      : null;
    return {
      id: row.id,
      kind: row.kind,
      from: row.senderRole,
      senderName: row.senderName,
      body,
      file:
        row.filePath && row.fileMime && row.fileSize
          ? {
              name: name ?? 'file',
              mime: row.fileMime as ChatFileMime,
              size: row.fileSize,
            }
          : null,
      unreadable,
      createdAt: row.createdAt,
    };
  }

  /** A checked, encrypted attachment, stored; its columns for the message. */
  private async storeFile(threadId: string, file: ChatUpload) {
    if (
      file.size > CHAT_FILE_MAX_BYTES ||
      file.buffer.length > CHAT_FILE_MAX_BYTES
    ) {
      throw new PayloadTooLargeException({
        code: 'chat_file_too_big',
        message: 'Files can be up to 4 MB',
      });
    }
    const mime = sniff(file.buffer);
    if (!mime) {
      throw new UnsupportedMediaTypeException({
        code: 'chat_file_type',
        message: 'Attach a PDF or a photo (JPEG, PNG or WebP)',
      });
    }
    const path = `${threadId}/${randomUUID()}`;
    const { data, meta } = this.crypto.sealFile(
      file.buffer,
      this.fileAad(threadId, path),
    );
    const { error } = await this.storage.storage
      .from(BUCKET)
      .upload(path, data, { contentType: 'application/octet-stream' });
    if (error) {
      throw new ServiceUnavailableException({
        code: 'chat_file_not_saved',
        message: `The file could not be saved: ${error.message}`,
      });
    }
    return {
      filePath: path,
      fileEnc: meta,
      fileNameEnc: this.crypto.seal(
        cleanFileName(file.originalname),
        this.nameAad(threadId, path),
      ),
      fileMime: mime,
      fileSize: file.buffer.length,
    };
  }

  // ---- loading a conversation ----

  private threadQuery() {
    return this.db
      .select({
        id: chatThreads.id,
        status: chatThreads.status,
        clinicId: chatThreads.clinicId,
        clinicName: clinics.name,
        clinicSlug: clinics.slug,
        practitionerId: chatThreads.practitionerId,
        practitionerName: practitioners.fullName,
        patientId: chatThreads.patientId,
        accountHolderName: patients.fullName,
        patientEmail: patients.email,
        patientPhone: patients.phone,
        patientLanguage: patients.preferredLanguage,
        familyMemberId: chatThreads.familyMemberId,
        familyMemberName: familyMembers.fullName,
        relationship: familyMembers.relationship,
        patientReadId: chatThreads.patientReadId,
        clinicReadId: chatThreads.clinicReadId,
      })
      .from(chatThreads)
      .innerJoin(clinics, eq(clinics.id, chatThreads.clinicId))
      .innerJoin(patients, eq(patients.id, chatThreads.patientId))
      .leftJoin(practitioners, eq(practitioners.id, chatThreads.practitionerId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, chatThreads.familyMemberId),
      );
  }

  /** A junior doctor sees only patients assigned to them; anyone else, all. */
  private async juniorScope(
    clinicId: string,
    callerId: string,
  ): Promise<SQL | undefined> {
    const [junior] = await this.db
      .select({ id: clinicStaff.id })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.role, 'junior_doctor'),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (!junior) return undefined;
    return sql`exists (
      select 1 from patient_assignments a
      where a.branch_id = ${chatThreads.clinicId}
        and a.junior_doctor_user_id = ${callerId}
        and a.patient_id = ${chatThreads.patientId}
        and a.family_member_id is not distinct from ${chatThreads.familyMemberId}
    )`;
  }

  /** The conversation if this side may see it; 404 otherwise, as if there were none. */
  private async thread(side: Side, threadId: string): Promise<ThreadRow> {
    const [row] = await this.threadQuery()
      .where(
        and(
          eq(chatThreads.id, threadId),
          side.as === 'patient'
            ? eq(chatThreads.patientId, side.userId)
            : and(
                eq(chatThreads.clinicId, side.clinicId),
                await this.juniorScope(side.clinicId, side.userId),
              ),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('No such conversation');
    return row;
  }

  private async messages(
    threadId: string,
    where: SQL | undefined,
    newestFirst: boolean,
    limit?: number,
  ) {
    const query = this.db
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, threadId), where))
      .orderBy(newestFirst ? desc(chatMessages.id) : chatMessages.id);
    const rows = await (limit ? query.limit(limit) : query);
    return rows.map((r) => this.toView(threadId, r));
  }

  private async view(row: ThreadRow, before?: number): Promise<ChatThreadView> {
    const page = await this.messages(
      row.id,
      before ? lt(chatMessages.id, before) : undefined,
      true,
      PAGE + 1,
    );
    return {
      id: row.id,
      status: row.status,
      clinicId: row.clinicId,
      clinicName: row.clinicName,
      clinicSlug: row.clinicSlug,
      practitionerName: row.practitionerName,
      patientId: row.patientId,
      accountHolderName: row.accountHolderName,
      familyMemberId: row.familyMemberId,
      aboutName: row.familyMemberName ?? row.accountHolderName,
      relationship: row.relationship,
      patientReadId: row.patientReadId,
      clinicReadId: row.clinicReadId,
      messages: page.slice(0, PAGE).reverse(),
      hasEarlier: page.length > PAGE,
    };
  }

  private async update(row: ThreadRow, after: number): Promise<ChatUpdate> {
    return {
      status: row.status,
      patientReadId: row.patientReadId,
      clinicReadId: row.clinicReadId,
      messages: await this.messages(
        row.id,
        gt(chatMessages.id, after),
        false,
        PAGE * 4,
      ),
    };
  }

  // ---- writing ----

  /**
   * Adds a line to the conversation and moves its "last message" on, in one
   * transaction; the writer has read everything up to it.
   */
  private async append(
    thread: { id: string },
    line: {
      kind: ChatMessageKind;
      senderRole: 'patient' | 'staff';
      senderUserId: string;
      senderName: string;
      body?: string;
      file?: Awaited<ReturnType<ChatService['storeFile']>>;
      status?: ChatThreadStatus;
    },
  ): Promise<number> {
    try {
      return await this.db.transaction(async (tx) => {
        const [message] = await tx
          .insert(chatMessages)
          .values({
            threadId: thread.id,
            kind: line.kind,
            senderRole: line.senderRole,
            senderUserId: line.senderUserId,
            senderName: line.senderName,
            bodyEnc: line.body
              ? this.crypto.seal(line.body, this.bodyAad(thread.id))
              : null,
            ...line.file,
          })
          .returning({
            id: chatMessages.id,
            createdAt: chatMessages.createdAt,
          });
        await tx
          .update(chatThreads)
          .set({
            lastMessageId: message!.id,
            lastMessageAt: message!.createdAt,
            ...(line.senderRole === 'patient'
              ? { patientReadId: message!.id }
              : { clinicReadId: message!.id }),
            ...(line.status && { status: line.status }),
          })
          .where(eq(chatThreads.id, thread.id));
        return message!.id;
      });
    } catch (err) {
      // A stored file nobody can reach is removed again.
      if (line.file) {
        await this.storage.storage
          .from(BUCKET)
          .remove([line.file.filePath])
          .catch(() => undefined);
      }
      throw err;
    }
  }

  /** A message: text, a file, or both. */
  private async content(
    threadId: string,
    body: string | undefined,
    file: ChatUpload | undefined,
  ) {
    const text = body?.trim() || undefined;
    if (!text && !file) {
      throw new BadRequestException({
        code: 'chat_empty',
        message: 'Write a message or attach a file',
      });
    }
    return {
      body: text,
      file: file ? await this.storeFile(threadId, file) : undefined,
    };
  }

  private async decryptedFile(row: ThreadRow, messageId: number) {
    const [message] = await this.db
      .select()
      .from(chatMessages)
      .where(
        and(eq(chatMessages.id, messageId), eq(chatMessages.threadId, row.id)),
      )
      .limit(1);
    if (!message?.filePath || !message.fileEnc)
      throw new NotFoundException('No such file');
    const { data, error } = await this.storage.storage
      .from(BUCKET)
      .download(message.filePath);
    if (error || !data) {
      throw new ServiceUnavailableException({
        code: 'chat_file_missing',
        message: 'The file could not be fetched',
      });
    }
    const view = this.toView(row.id, message);
    return {
      name: view.file!.name,
      mime: view.file!.mime,
      data: this.crypto.openFile(
        Buffer.from(await data.arrayBuffer()),
        message.fileEnc,
        this.fileAad(row.id, message.filePath),
      ),
    };
  }

  private markRead(
    threadId: string,
    column: 'patientReadId' | 'clinicReadId',
    upTo: number,
  ) {
    // Only forward, and never past the last message: a stale page can't
    // un-read anything, and nothing reads ahead. Unchanged, nothing is
    // written, so no signal goes out and two open pages can't ping-pong.
    return this.db
      .update(chatThreads)
      .set({ [column]: upTo })
      .where(
        and(
          eq(chatThreads.id, threadId),
          lt(chatThreads[column], upTo),
          sql`${upTo} <= coalesce(${chatThreads.lastMessageId}, 0)`,
        ),
      );
  }

  // ---- the patient's side ----

  /** Who they can write about, and the clinics (and doctors) they've had visits with. */
  async contacts(userId: string) {
    const [me] = await this.db
      .select({ name: patients.fullName })
      .from(patients)
      .where(and(eq(patients.id, userId), isNull(patients.deletedAt)))
      .limit(1);
    if (!me) return { people: [], clinics: [] };
    const [family, seen] = await Promise.all([
      this.db
        .select({
          id: familyMembers.id,
          name: familyMembers.fullName,
          relationship: familyMembers.relationship,
        })
        .from(familyMembers)
        .where(eq(familyMembers.patientId, userId))
        .orderBy(familyMembers.fullName),
      this.db
        .selectDistinct({
          clinicId: clinics.id,
          clinicName: clinics.name,
          area: clinics.area,
          practitionerId: practitioners.id,
          practitionerName: practitioners.fullName,
        })
        .from(appointments)
        .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
        .innerJoin(
          practitioners,
          eq(practitioners.id, appointments.practitionerId),
        )
        .where(eq(appointments.patientId, userId))
        .orderBy(clinics.name, practitioners.fullName),
    ]);
    const byClinic = new Map<
      string,
      {
        clinicId: string;
        clinicName: string;
        area: string;
        doctors: { practitionerId: string; name: string }[];
      }
    >();
    for (const s of seen) {
      const clinic =
        byClinic.get(s.clinicId) ??
        byClinic
          .set(s.clinicId, {
            clinicId: s.clinicId,
            clinicName: s.clinicName,
            area: s.area,
            doctors: [],
          })
          .get(s.clinicId)!;
      clinic.doctors.push({
        practitionerId: s.practitionerId,
        name: s.practitionerName,
      });
    }
    return {
      people: [
        { familyMemberId: null, name: me.name, relationship: null },
        ...family.map((f) => ({
          familyMemberId: f.id,
          name: f.name,
          relationship: f.relationship,
        })),
      ],
      clinics: [...byClinic.values()],
    };
  }

  async start(userId: string, input: StartChatInput): Promise<{ id: string }> {
    this.assertSetUp(); // 503 before anything is written
    const [me] = await this.db
      .select({ name: patients.fullName })
      .from(patients)
      .where(and(eq(patients.id, userId), isNull(patients.deletedAt)))
      .limit(1);
    if (!me) {
      throw new ForbiddenException({
        code: 'no_patient_profile',
        message: 'Add your details before writing to a clinic',
      });
    }
    if (input.familyMemberId) {
      const [member] = await this.db
        .select({ id: familyMembers.id })
        .from(familyMembers)
        .where(
          and(
            eq(familyMembers.id, input.familyMemberId),
            eq(familyMembers.patientId, userId),
          ),
        )
        .limit(1);
      if (!member) throw new NotFoundException('No such family member');
    }
    // Only clinics (and doctors there) they've had a visit with.
    const [visited] = await this.db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.patientId, userId),
          eq(appointments.clinicId, input.clinicId),
          input.practitionerId
            ? eq(appointments.practitionerId, input.practitionerId)
            : undefined,
        ),
      )
      .limit(1);
    if (!visited) {
      throw new NotFoundException({
        code: 'not_your_clinic',
        message:
          'You can write to clinics and doctors you have had a visit with',
      });
    }
    const same = and(
      eq(chatThreads.clinicId, input.clinicId),
      eq(chatThreads.patientId, userId),
      input.familyMemberId
        ? eq(chatThreads.familyMemberId, input.familyMemberId)
        : isNull(chatThreads.familyMemberId),
      input.practitionerId
        ? eq(chatThreads.practitionerId, input.practitionerId)
        : isNull(chatThreads.practitionerId),
      inArray(chatThreads.status, [...CHAT_ACTIVE_STATUSES]),
    );
    const alreadyOpen = async () => {
      const [open] = await this.db
        .select({ id: chatThreads.id })
        .from(chatThreads)
        .where(same)
        .limit(1);
      return open
        ? new ConflictException({
            code: 'chat_already_open',
            message: 'You already have a conversation about this with them',
            threadId: open.id,
          })
        : null;
    };
    const existing = await alreadyOpen();
    if (existing) throw existing;

    let threadId: string;
    try {
      const [thread] = await this.db
        .insert(chatThreads)
        .values({
          clinicId: input.clinicId,
          patientId: userId,
          familyMemberId: input.familyMemberId ?? null,
          practitionerId: input.practitionerId ?? null,
        })
        .returning({ id: chatThreads.id });
      threadId = thread!.id;
    } catch (err) {
      // Two tabs at once: the unique index let one through.
      if ((err as { code?: string }).code === '23505')
        throw (await alreadyOpen()) ?? err;
      throw err;
    }
    try {
      await this.append(
        { id: threadId },
        {
          kind: 'message',
          senderRole: 'patient',
          senderUserId: userId,
          senderName: me.name,
          body: input.body,
        },
      );
    } catch (err) {
      await this.db.delete(chatThreads).where(eq(chatThreads.id, threadId));
      throw err;
    }
    await this.notifyClinicOfRequest(threadId);
    return { id: threadId };
  }

  async listMine(userId: string) {
    const rows = await this.db
      .select({
        id: chatThreads.id,
        status: chatThreads.status,
        clinicName: clinics.name,
        practitionerName: practitioners.fullName,
        familyMemberId: chatThreads.familyMemberId,
        familyMemberName: familyMembers.fullName,
        lastMessageAt: chatThreads.lastMessageAt,
        lastMessageId: chatThreads.lastMessageId,
        unread: sql<number>`(select count(*)::int from chat_messages m
          where m.thread_id = ${chatThreads.id} and m.sender_role = 'staff'
            and m.id > ${chatThreads.patientReadId})`,
      })
      .from(chatThreads)
      .innerJoin(clinics, eq(clinics.id, chatThreads.clinicId))
      .leftJoin(practitioners, eq(practitioners.id, chatThreads.practitionerId))
      .leftJoin(familyMembers, eq(familyMembers.id, chatThreads.familyMemberId))
      .where(eq(chatThreads.patientId, userId))
      .orderBy(desc(chatThreads.lastMessageAt))
      .limit(INBOX_LIMIT);
    const last = await this.lastMessages(rows.map((r) => r.lastMessageId));
    return rows.map(({ lastMessageId, ...r }) => ({
      ...r,
      last: lastMessageId ? (last.get(lastMessageId) ?? null) : null,
    }));
  }

  /** Conversations with a clinic reply they haven't read: the nav's count. */
  async unreadMine(userId: string): Promise<{ count: number }> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(chatThreads)
      .where(
        and(
          eq(chatThreads.patientId, userId),
          sql`exists (select 1 from chat_messages m where m.thread_id = ${chatThreads.id}
            and m.sender_role = 'staff' and m.id > ${chatThreads.patientReadId})`,
        ),
      );
    return { count: row?.count ?? 0 };
  }

  async threadForPatient(userId: string, threadId: string, before?: number) {
    return this.view(
      await this.thread({ as: 'patient', userId }, threadId),
      before,
    );
  }

  async newForPatient(userId: string, threadId: string, after: number) {
    return this.update(
      await this.thread({ as: 'patient', userId }, threadId),
      after,
    );
  }

  async sendAsPatient(
    userId: string,
    threadId: string,
    body: string | undefined,
    file?: ChatUpload,
  ) {
    const row = await this.thread({ as: 'patient', userId }, threadId);
    if (!(CHAT_ACTIVE_STATUSES as readonly string[]).includes(row.status)) {
      throw new ConflictException({
        code: 'chat_closed',
        message: 'This conversation is closed; start a new one',
      });
    }
    const content = await this.content(row.id, body, file);
    const id = await this.append(row, {
      kind: 'message',
      senderRole: 'patient',
      senderUserId: userId,
      senderName: row.accountHolderName,
      ...content,
    });
    return { id };
  }

  async readAsPatient(userId: string, threadId: string, upTo: number) {
    const row = await this.thread({ as: 'patient', userId }, threadId);
    await this.markRead(row.id, 'patientReadId', upTo);
    return { ok: true };
  }

  async fileForPatient(userId: string, threadId: string, messageId: number) {
    return this.decryptedFile(
      await this.thread({ as: 'patient', userId }, threadId),
      messageId,
    );
  }

  // ---- the clinic's side ----

  async inbox(clinicId: string, callerId: string, query: ChatInboxQuery) {
    const filters: Record<ChatInboxQuery['filter'], SQL | undefined> = {
      all: inArray(chatThreads.status, ['requested', 'open']),
      requests: eq(chatThreads.status, 'requested'),
      patients: and(
        inArray(chatThreads.status, ['requested', 'open']),
        isNull(chatThreads.familyMemberId),
      ),
      caregivers: and(
        inArray(chatThreads.status, ['requested', 'open']),
        sql`${chatThreads.familyMemberId} is not null`,
      ),
      closed: inArray(chatThreads.status, ['closed', 'declined']),
    };
    const q = query.q?.replace(/[%_\\]/g, (c) => `\\${c}`);
    const rows = await this.db
      .select({
        id: chatThreads.id,
        status: chatThreads.status,
        patientId: chatThreads.patientId,
        accountHolderName: patients.fullName,
        familyMemberId: chatThreads.familyMemberId,
        familyMemberName: familyMembers.fullName,
        relationship: familyMembers.relationship,
        practitionerName: practitioners.fullName,
        lastMessageAt: chatThreads.lastMessageAt,
        lastMessageId: chatThreads.lastMessageId,
        unread: sql<number>`(select count(*)::int from chat_messages m
          where m.thread_id = ${chatThreads.id} and m.sender_role = 'patient'
            and m.id > ${chatThreads.clinicReadId})`,
      })
      .from(chatThreads)
      .innerJoin(patients, eq(patients.id, chatThreads.patientId))
      .leftJoin(practitioners, eq(practitioners.id, chatThreads.practitionerId))
      .leftJoin(familyMembers, eq(familyMembers.id, chatThreads.familyMemberId))
      .where(
        and(
          eq(chatThreads.clinicId, clinicId),
          filters[query.filter],
          q
            ? or(
                ilike(patients.fullName, `%${q}%`),
                ilike(familyMembers.fullName, `%${q}%`),
              )
            : undefined,
          await this.juniorScope(clinicId, callerId),
        ),
      )
      .orderBy(desc(chatThreads.lastMessageAt))
      .limit(INBOX_LIMIT);
    const last = await this.lastMessages(rows.map((r) => r.lastMessageId));
    return rows.map(({ lastMessageId, ...r }) => ({
      ...r,
      last: lastMessageId ? (last.get(lastMessageId) ?? null) : null,
    }));
  }

  /** Requests, and conversations with a patient message nobody's read: the nav's count. */
  async unreadClinic(
    clinicId: string,
    callerId: string,
  ): Promise<{ count: number }> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(chatThreads)
      .where(
        and(
          eq(chatThreads.clinicId, clinicId),
          or(
            eq(chatThreads.status, 'requested'),
            and(
              eq(chatThreads.status, 'open'),
              sql`exists (select 1 from chat_messages m where m.thread_id = ${chatThreads.id}
                and m.sender_role = 'patient' and m.id > ${chatThreads.clinicReadId})`,
            ),
          ),
          await this.juniorScope(clinicId, callerId),
        ),
      );
    return { count: row?.count ?? 0 };
  }

  async threadForClinic(
    clinicId: string,
    callerId: string,
    threadId: string,
    before?: number,
  ) {
    const row = await this.thread(
      { as: 'staff', clinicId, userId: callerId },
      threadId,
    );
    const [person] = row.familyMemberId
      ? await this.db
          .select({
            dob: familyMembers.dob,
            gender: familyMembers.gender,
            mrn: familyMembers.mrn,
          })
          .from(familyMembers)
          .where(eq(familyMembers.id, row.familyMemberId))
      : await this.db
          .select({
            dob: patients.dob,
            gender: patients.gender,
            mrn: patients.mrn,
          })
          .from(patients)
          .where(eq(patients.id, row.patientId));
    return { ...(await this.view(row, before)), person: person ?? null };
  }

  async newForClinic(
    clinicId: string,
    callerId: string,
    threadId: string,
    after: number,
  ) {
    return this.update(
      await this.thread({ as: 'staff', clinicId, userId: callerId }, threadId),
      after,
    );
  }

  private async staffName(clinicId: string, userId: string): Promise<string> {
    const [row] = await this.db
      .select({
        name: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .where(
        and(eq(clinicStaff.clinicId, clinicId), eq(clinicStaff.userId, userId)),
      )
      .limit(1);
    return row?.name ?? 'Clinic staff';
  }

  /** Accept or decline a request; close an open conversation, or reopen a closed one. */
  async decide(
    clinicId: string,
    callerId: string,
    threadId: string,
    action: 'accepted' | 'declined' | 'closed' | 'reopened',
  ) {
    const row = await this.thread(
      { as: 'staff', clinicId, userId: callerId },
      threadId,
    );
    const from: Record<typeof action, ChatThreadStatus> = {
      accepted: 'requested',
      declined: 'requested',
      closed: 'open',
      reopened: 'closed',
    };
    const to: Record<typeof action, ChatThreadStatus> = {
      accepted: 'open',
      declined: 'declined',
      closed: 'closed',
      reopened: 'open',
    };
    if (row.status !== from[action]) {
      throw new ConflictException({
        code: 'chat_status_changed',
        message: 'Someone else already changed this conversation; reload it',
        status: row.status,
      });
    }
    try {
      await this.append(row, {
        kind: action,
        senderRole: 'staff',
        senderUserId: callerId,
        senderName: await this.staffName(clinicId, callerId),
        status: to[action],
      });
    } catch (err) {
      // Reopening while the patient has started another about the same.
      if ((err as { code?: string }).code === '23505') {
        throw new ConflictException({
          code: 'chat_already_open',
          message: 'The patient has another conversation open about this',
        });
      }
      throw err;
    }
    if (action === 'declined') await this.notifyPatient(row, 'chat_declined');
    return {
      status: to[action],
      patientId: row.patientId,
      familyMemberId: row.familyMemberId,
    };
  }

  async sendAsStaff(
    clinicId: string,
    callerId: string,
    threadId: string,
    body: string | undefined,
    file?: ChatUpload,
  ) {
    const row = await this.thread(
      { as: 'staff', clinicId, userId: callerId },
      threadId,
    );
    if (row.status !== 'open') {
      throw new ConflictException(
        row.status === 'requested'
          ? {
              code: 'chat_not_accepted',
              message: 'Accept the request before replying',
            }
          : {
              code: 'chat_closed',
              message: 'This conversation is closed; reopen it to reply',
            },
      );
    }
    // One notification per batch of replies: only when they had nothing unread.
    const [unreadBefore] = await this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.threadId, row.id),
          eq(chatMessages.senderRole, 'staff'),
          eq(chatMessages.kind, 'message'),
          gt(chatMessages.id, row.patientReadId),
        ),
      )
      .limit(1);
    const content = await this.content(row.id, body, file);
    const id = await this.append(row, {
      kind: 'message',
      senderRole: 'staff',
      senderUserId: callerId,
      senderName: await this.staffName(clinicId, callerId),
      ...content,
    });
    if (!unreadBefore) await this.notifyPatient(row, 'chat_reply');
    // The ids are for the audit trail: who wrote to whom.
    return { id, patientId: row.patientId, familyMemberId: row.familyMemberId };
  }

  async readAsStaff(
    clinicId: string,
    callerId: string,
    threadId: string,
    upTo: number,
  ) {
    const row = await this.thread(
      { as: 'staff', clinicId, userId: callerId },
      threadId,
    );
    await this.markRead(row.id, 'clinicReadId', upTo);
    return { ok: true };
  }

  async fileForClinic(
    clinicId: string,
    callerId: string,
    threadId: string,
    messageId: number,
  ) {
    const row = await this.thread(
      { as: 'staff', clinicId, userId: callerId },
      threadId,
    );
    return {
      ...(await this.decryptedFile(row, messageId)),
      patientId: row.patientId,
      familyMemberId: row.familyMemberId,
    };
  }

  // ---- lists' previews ----

  private async lastMessages(ids: (number | null)[]) {
    const wanted = ids.filter((id): id is number => id !== null);
    const map = new Map<
      number,
      {
        from: 'patient' | 'staff';
        kind: ChatMessageKind;
        text: string | null;
        file: boolean;
      }
    >();
    if (!wanted.length) return map;
    const rows = await this.db
      .select()
      .from(chatMessages)
      .where(inArray(chatMessages.id, wanted));
    for (const r of rows) {
      const v = this.toView(r.threadId, r);
      map.set(r.id, {
        from: v.from,
        kind: v.kind,
        text: v.body ? preview(v.body) : (v.file?.name ?? null),
        file: !!v.file,
      });
    }
    return map;
  }

  // ---- notifications: who and where, never what ----

  private async notifyPatient(
    row: ThreadRow,
    templateKey: 'chat_reply' | 'chat_declined',
  ) {
    const origin = this.config.get<string>('WEB_ORIGIN');
    const locale = toNotificationLocale(row.patientLanguage);
    try {
      await this.notifications.dispatch({
        eventType:
          templateKey === 'chat_reply' ? 'chat.reply' : 'chat.declined',
        templateKey,
        recipient: {
          userId: row.patientId,
          ...(row.patientPhone && { phone: row.patientPhone }),
          ...(row.patientEmail && { email: row.patientEmail }),
        },
        payload: {
          clinicName: row.clinicName,
          url: origin ? `${origin}/${locale}/patient/messages/${row.id}` : '',
        },
        locale,
        clinicId: row.clinicId,
        // Email, in-app and push only; no SMS or WhatsApp for chat.
        channels: ['email', 'in_app', 'push'],
      });
    } catch (err) {
      // The message is saved and shows in the app; a notice that didn't go is logged.
      this.logger.error(
        `Chat notification not sent: ${(err as Error).message}`,
      );
    }
  }

  /** A new request: the doctor it's addressed to, or else the clinic's owner, in the app. */
  private async notifyClinicOfRequest(threadId: string) {
    try {
      const [row] = await this.db
        .select({
          clinicId: chatThreads.clinicId,
          clinicName: clinics.name,
          practitionerId: chatThreads.practitionerId,
        })
        .from(chatThreads)
        .innerJoin(clinics, eq(clinics.id, chatThreads.clinicId))
        .where(eq(chatThreads.id, threadId));
      if (!row) return;
      const staff = await this.db
        .select({
          userId: clinicStaff.userId,
          role: clinicStaff.role,
          revoked: clinicStaff.revokedPermissions,
        })
        .from(clinicStaff)
        .where(
          and(
            eq(clinicStaff.clinicId, row.clinicId),
            eq(clinicStaff.status, 'active'),
          ),
        );
      const canMessage = (s: (typeof staff)[number]) =>
        ['owner', 'doctor', 'junior_doctor', 'nurse', 'receptionist'].includes(
          s.role,
        ) && !s.revoked.includes('messagePatients');
      const addressed = staff.find(
        (s) => s.userId === row.practitionerId && canMessage(s),
      );
      const recipients = addressed
        ? [addressed]
        : staff.filter((s) => s.role === 'owner');
      await Promise.all(
        recipients.map((s) =>
          this.notifications.dispatch({
            eventType: 'chat.requested',
            templateKey: 'chat_request',
            recipient: { userId: s.userId },
            payload: { clinicName: row.clinicName },
            locale: 'en',
            clinicId: row.clinicId,
            channels: ['in_app', 'push'],
          }),
        ),
      );
    } catch (err) {
      this.logger.error(
        `Chat request notification not sent: ${(err as Error).message}`,
      );
    }
  }
}
