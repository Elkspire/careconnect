import type { NextRequest } from "next/server";
import { fetchClinicChatFile } from "@/lib/api/chat";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { chatFileResponse } from "@/lib/chat-file-response";
import { can } from "@/lib/staff-access";

/**
 * A file from a conversation in the clinic's inbox, decrypted by the API,
 * which puts the opening on the audit trail before it sends a byte.
 */
export async function GET(
  _request: NextRequest,
  ctx: RouteContext<"/[locale]/clinic/[clinicSlug]/messages/[threadId]/files/[messageId]">,
) {
  const { clinicSlug, threadId, messageId } = await ctx.params;
  const staff = await resolveClinicStaffBySlug(clinicSlug);
  if (!staff || !can(staff, "messagePatients")) return new Response("Not allowed", { status: 403 });
  if (!/^\d+$/.test(messageId)) return new Response("Not found", { status: 404 });
  return chatFileResponse(await fetchClinicChatFile(staff.clinicId, threadId, Number(messageId)));
}
