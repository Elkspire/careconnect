import type { NotificationPreferences } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface NotificationLogEntry {
  id: string;
  eventType: string;
  channel: string;
  status: string;
  message: string | null;
  createdAt: string;
}

export async function listMyNotifications(): Promise<NotificationLogEntry[]> {
  const res = await authedFetch("/notifications/mine");
  return parseJsonOrThrow(res, "List notifications");
}

export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  const res = await authedFetch("/notifications/preferences");
  return parseJsonOrThrow(res, "Get notification preferences");
}

export async function saveNotificationPreferences(input: NotificationPreferences): Promise<NotificationPreferences> {
  const res = await authedFetch("/notifications/preferences", { method: "PUT", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Save notification preferences");
}

// Push subscribe/unsubscribe are called from components/push-notifications.tsx,
// a Client Component — it talks to the API directly rather than through
// authedFetch (server-only: reads the session via next/headers, which
// breaks the build if pulled into a client bundle).
