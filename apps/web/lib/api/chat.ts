import type { ChatFileMime, ChatMessageKind, ChatThreadStatus } from "@careconnect/shared-types";
import type { ChatInboxQuery, StartChatInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** A line in a conversation, decrypted by the API for whoever may read it. */
export interface ChatMessage {
  id: number;
  kind: ChatMessageKind;
  from: "patient" | "staff";
  senderName: string;
  body: string | null;
  file: { name: string; mime: ChatFileMime; size: number } | null;
  /** Saved under a key the API no longer has. */
  unreadable: boolean;
  createdAt: string;
}

export interface ChatThread {
  id: string;
  status: ChatThreadStatus;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  practitionerName: string | null;
  patientId: string;
  accountHolderName: string;
  familyMemberId: string | null;
  aboutName: string;
  relationship: string | null;
  patientReadId: number;
  clinicReadId: number;
  messages: ChatMessage[];
  hasEarlier: boolean;
}

/** The clinic's view adds who the patient is, for the side panel. */
export interface ClinicChatThread extends ChatThread {
  person: { dob: string | null; gender: string | null; mrn: string } | null;
}

/** What's new since the newest message on the page. */
export interface ChatUpdate {
  status: ChatThreadStatus;
  patientReadId: number;
  clinicReadId: number;
  messages: ChatMessage[];
}

export interface ChatPreview {
  from: "patient" | "staff";
  kind: ChatMessageKind;
  /** The text (shortened), or a file's name. */
  text: string | null;
  file: boolean;
}

export interface MyChat {
  id: string;
  status: ChatThreadStatus;
  clinicName: string;
  practitionerName: string | null;
  familyMemberId: string | null;
  familyMemberName: string | null;
  lastMessageAt: string;
  unread: number;
  last: ChatPreview | null;
}

export interface InboxChat {
  id: string;
  status: ChatThreadStatus;
  patientId: string;
  accountHolderName: string;
  familyMemberId: string | null;
  familyMemberName: string | null;
  relationship: string | null;
  practitionerName: string | null;
  lastMessageAt: string;
  unread: number;
  last: ChatPreview | null;
}

export interface ChatContacts {
  people: { familyMemberId: string | null; name: string; relationship: string | null }[];
  clinics: { clinicId: string; clinicName: string; area: string; doctors: { practitionerId: string; name: string }[] }[];
}

// ---- the patient's side ----

export async function listMyChats(): Promise<MyChat[]> {
  return parseJsonOrThrow(await authedFetch("/chats"), "List chats");
}

export async function myUnreadChats(): Promise<number> {
  return (await parseJsonOrThrow<{ count: number }>(await authedFetch("/chats/unread"), "Unread chats")).count;
}

export async function getChatContacts(): Promise<ChatContacts> {
  return parseJsonOrThrow(await authedFetch("/chats/contacts"), "Chat contacts");
}

export async function startChat(input: StartChatInput): Promise<{ id: string }> {
  const res = await authedFetch("/chats", { method: "POST", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Start chat");
}

export async function getMyChat(id: string, before?: number): Promise<ChatThread> {
  const q = before ? `?before=${before}` : "";
  return parseJsonOrThrow(await authedFetch(`/chats/${encodeURIComponent(id)}${q}`), "Chat");
}

export async function getMyChatUpdate(id: string, after: number): Promise<ChatUpdate> {
  return parseJsonOrThrow(await authedFetch(`/chats/${encodeURIComponent(id)}/messages?after=${after}`), "Chat update");
}

export async function sendMyChatMessage(id: string, form: FormData): Promise<{ id: number }> {
  const res = await authedFetch(`/chats/${encodeURIComponent(id)}/messages`, { method: "POST", body: form });
  return parseJsonOrThrow(res, "Send chat message");
}

export async function readMyChat(id: string, upTo: number): Promise<void> {
  const res = await authedFetch(`/chats/${encodeURIComponent(id)}/read`, { method: "POST", body: JSON.stringify({ upTo }) });
  await parseJsonOrThrow(res, "Read chat");
}

/** The decrypted file, as the API sends it (streamed on by a route handler). */
export async function fetchMyChatFile(id: string, messageId: number): Promise<Response> {
  return authedFetch(`/chats/${encodeURIComponent(id)}/messages/${messageId}/file`);
}

// ---- the clinic's side ----

const base = (clinicId: string) => `/clinics/${encodeURIComponent(clinicId)}/chats`;

export async function listClinicChats(clinicId: string, query: ChatInboxQuery): Promise<InboxChat[]> {
  const params = new URLSearchParams({ filter: query.filter, ...(query.q && { q: query.q }) });
  return parseJsonOrThrow(await authedFetch(`${base(clinicId)}?${params}`), "List clinic chats");
}

export async function clinicUnreadChats(clinicId: string): Promise<number> {
  return (await parseJsonOrThrow<{ count: number }>(await authedFetch(`${base(clinicId)}/unread`), "Unread clinic chats")).count;
}

export async function getClinicChat(clinicId: string, id: string, before?: number): Promise<ClinicChatThread> {
  const q = before ? `?before=${before}` : "";
  return parseJsonOrThrow(await authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}${q}`), "Clinic chat");
}

export async function getClinicChatUpdate(clinicId: string, id: string, after: number): Promise<ChatUpdate> {
  return parseJsonOrThrow(
    await authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}/messages?after=${after}`),
    "Clinic chat update",
  );
}

export async function sendClinicChatMessage(clinicId: string, id: string, form: FormData): Promise<{ id: number }> {
  const res = await authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}/messages`, { method: "POST", body: form });
  return parseJsonOrThrow(res, "Send clinic chat message");
}

export async function decideClinicChat(
  clinicId: string,
  id: string,
  action: "accept" | "decline" | "close" | "reopen",
): Promise<{ status: ChatThreadStatus }> {
  const res = await authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}/${action}`, { method: "POST" });
  return parseJsonOrThrow(res, "Decide clinic chat");
}

export async function readClinicChat(clinicId: string, id: string, upTo: number): Promise<void> {
  const res = await authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}/read`, {
    method: "POST",
    body: JSON.stringify({ upTo }),
  });
  await parseJsonOrThrow(res, "Read clinic chat");
}

export async function fetchClinicChatFile(clinicId: string, id: string, messageId: number): Promise<Response> {
  return authedFetch(`${base(clinicId)}/${encodeURIComponent(id)}/messages/${messageId}/file`);
}
