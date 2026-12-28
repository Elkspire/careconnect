"use server";

import { CHAT_FILE_MAX_BYTES, CHAT_FILE_MIME, CHAT_MAX_BODY } from "@careconnect/shared-types";
import { chatInboxQuerySchema, startChatSchema, type ChatInboxQuery } from "@careconnect/validation";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  clinicUnreadChats,
  decideClinicChat,
  getClinicChat,
  getClinicChatUpdate,
  getMyChat,
  getMyChatUpdate,
  listClinicChats,
  listMyChats,
  myUnreadChats,
  readClinicChat,
  readMyChat,
  sendClinicChatMessage,
  sendMyChatMessage,
  startChat,
  type ChatMessage,
  type ChatUpdate,
  type InboxChat,
  type MyChat,
} from "@/lib/api/chat";

/** Why a message didn't go, as the composer says it. */
export type SendRefusal = "empty" | "too_long" | "file_type" | "file_size" | "closed" | "not_accepted" | "generic";
export type SendResult = { status: "ok"; id: number } | { status: "error"; reason: SendRefusal };

/** Earlier messages, for "Show earlier". */
export type EarlierResult = { messages: ChatMessage[]; hasEarlier: boolean } | null;

const refusal = (err: unknown): SendRefusal => {
  if (!(err instanceof ApiError)) throw err;
  switch (err.code) {
    case "chat_empty":
      return "empty";
    case "chat_file_type":
      return "file_type";
    case "chat_file_too_big":
      return "file_size";
    case "chat_closed":
      return "closed";
    case "chat_not_accepted":
      return "not_accepted";
    default:
      return err.status === 413 ? "file_size" : "generic";
  }
};

/**
 * The message as the API takes it: its text, and at most one file. Checked
 * here first so a wrong file isn't sent all the way to be refused.
 */
function messageForm(form: FormData): FormData | SendRefusal {
  const body = String(form.get("body") ?? "").trim();
  const file = form.get("file");
  const hasFile = file instanceof File && file.size > 0;
  if (!body && !hasFile) return "empty";
  if (body.length > CHAT_MAX_BODY) return "too_long";
  const out = new FormData();
  if (body) out.set("body", body);
  if (hasFile) {
    if (file.size > CHAT_FILE_MAX_BYTES) return "file_size";
    if (!(CHAT_FILE_MIME as readonly string[]).includes(file.type)) return "file_type";
    out.set("file", file, file.name);
  }
  return out;
}

// ---- the patient's side ----

export type StartChatState = { error?: "body" | "clinic" | "generic" } | undefined;

/** A new conversation; opens it. One already open about the same opens instead. */
export async function startChatAction(_prev: StartChatState, form: FormData): Promise<StartChatState> {
  const [clinicId, practitionerId] = String(form.get("to") ?? "").split(":");
  const familyMemberId = String(form.get("about") ?? "");
  const parsed = startChatSchema.safeParse({
    clinicId,
    practitionerId: practitionerId || undefined,
    familyMemberId: familyMemberId || undefined,
    body: form.get("body"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues.some((i) => i.path[0] === "body") ? "body" : "clinic" };
  }
  let id: string;
  try {
    ({ id } = await startChat(parsed.data));
  } catch (err) {
    if (err instanceof ApiError && err.code === "chat_already_open" && typeof err.body.threadId === "string") {
      redirect(`/patient/messages/${err.body.threadId}?existing=1`);
    }
    if (err instanceof ApiError) return { error: err.status === 404 ? "clinic" : "generic" };
    throw err;
  }
  redirect(`/patient/messages/${id}`);
}

/** The nav badge's count; null when it couldn't be fetched (keep showing the last one). */
export async function myUnreadChatsAction(): Promise<number | null> {
  try {
    return await myUnreadChats();
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function myChatsAction(): Promise<MyChat[] | null> {
  try {
    return await listMyChats();
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function myChatUpdateAction(threadId: string, after: number): Promise<ChatUpdate | null> {
  try {
    return await getMyChatUpdate(threadId, after);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function myChatEarlierAction(threadId: string, before: number): Promise<EarlierResult> {
  try {
    const { messages, hasEarlier } = await getMyChat(threadId, before);
    return { messages, hasEarlier };
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function sendMyChatAction(threadId: string, form: FormData): Promise<SendResult> {
  const message = messageForm(form);
  if (typeof message === "string") return { status: "error", reason: message };
  try {
    return { status: "ok", ...(await sendMyChatMessage(threadId, message)) };
  } catch (err) {
    return { status: "error", reason: refusal(err) };
  }
}

export async function readMyChatAction(threadId: string, upTo: number): Promise<void> {
  await readMyChat(threadId, upTo).catch((err: unknown) => {
    if (!(err instanceof ApiError)) throw err;
  });
}

// ---- the clinic's side ----

export async function clinicUnreadChatsAction(clinicId: string): Promise<number | null> {
  try {
    return await clinicUnreadChats(clinicId);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function clinicInboxAction(clinicId: string, query: ChatInboxQuery): Promise<InboxChat[] | null> {
  const parsed = chatInboxQuerySchema.safeParse(query);
  if (!parsed.success) return null;
  try {
    return await listClinicChats(clinicId, parsed.data);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function clinicChatUpdateAction(clinicId: string, threadId: string, after: number): Promise<ChatUpdate | null> {
  try {
    return await getClinicChatUpdate(clinicId, threadId, after);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

/** Earlier messages: another look at the conversation, so on the audit trail again. */
export async function clinicChatEarlierAction(clinicId: string, threadId: string, before: number): Promise<EarlierResult> {
  try {
    const { messages, hasEarlier } = await getClinicChat(clinicId, threadId, before);
    return { messages, hasEarlier };
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export async function sendClinicChatAction(clinicId: string, threadId: string, form: FormData): Promise<SendResult> {
  const message = messageForm(form);
  if (typeof message === "string") return { status: "error", reason: message };
  try {
    return { status: "ok", ...(await sendClinicChatMessage(clinicId, threadId, message)) };
  } catch (err) {
    return { status: "error", reason: refusal(err) };
  }
}

export async function decideClinicChatAction(
  clinicId: string,
  threadId: string,
  action: "accept" | "decline" | "close" | "reopen",
): Promise<{ ok: true } | { ok: false; reason: "changed" | "already_open" | "generic" }> {
  try {
    await decideClinicChat(clinicId, threadId, action);
    return { ok: true };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return {
      ok: false,
      reason: err.code === "chat_status_changed" ? "changed" : err.code === "chat_already_open" ? "already_open" : "generic",
    };
  }
}

export async function readClinicChatAction(clinicId: string, threadId: string, upTo: number): Promise<void> {
  await readClinicChat(clinicId, threadId, upTo).catch((err: unknown) => {
    if (!(err instanceof ApiError)) throw err;
  });
}
