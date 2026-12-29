import { CHAT_MAX_BODY } from "@careconnect/shared-types";
import { z } from "zod";

const body = z.string().trim().min(1).max(CHAT_MAX_BODY);

/**
 * A patient starting a conversation with a clinic where they've had a
 * visit: about themselves, or a family member on their account; to the
 * clinic, or one of its doctors they've seen.
 */
export const startChatSchema = z.object({
  clinicId: z.string().uuid(),
  practitionerId: z.string().uuid().optional(),
  familyMemberId: z.string().uuid().optional(),
  body,
});
export type StartChatInput = z.infer<typeof startChatSchema>;

/** A message's text. With a file attached it may be left empty. */
export const chatMessageSchema = z.object({
  body: z.string().trim().max(CHAT_MAX_BODY).optional(),
});
export type ChatMessageInput = z.infer<typeof chatMessageSchema>;

/** Messages after this one (the newest the page has), for the live view. */
export const chatAfterSchema = z.object({
  after: z.coerce.number().int().min(0).default(0),
});
export type ChatAfterInput = z.infer<typeof chatAfterSchema>;

/** Earlier messages, before the oldest the page has. */
export const chatBeforeSchema = z.object({
  before: z.coerce.number().int().min(1).optional(),
});
export type ChatBeforeInput = z.infer<typeof chatBeforeSchema>;

/** Read up to and including this message. */
export const chatReadSchema = z.object({
  upTo: z.number().int().min(1),
});
export type ChatReadInput = z.infer<typeof chatReadSchema>;

/** The clinic's inbox: which conversations, and a name to look for. */
export const CHAT_INBOX_FILTER = ["all", "requests", "patients", "caregivers", "closed"] as const;
export type ChatInboxFilter = (typeof CHAT_INBOX_FILTER)[number];
export const chatInboxQuerySchema = z.object({
  filter: z.enum(CHAT_INBOX_FILTER).default("all"),
  q: z.string().trim().max(80).optional(),
});
export type ChatInboxQuery = z.infer<typeof chatInboxQuerySchema>;
