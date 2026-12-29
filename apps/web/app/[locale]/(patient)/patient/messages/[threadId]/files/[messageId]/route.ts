import type { NextRequest } from "next/server";
import { fetchMyChatFile } from "@/lib/api/chat";
import { chatFileResponse } from "@/lib/chat-file-response";

/** A file from the patient's own conversation, decrypted by the API. */
export async function GET(
  _request: NextRequest,
  ctx: RouteContext<"/[locale]/patient/messages/[threadId]/files/[messageId]">,
) {
  const { threadId, messageId } = await ctx.params;
  if (!/^\d+$/.test(messageId)) return new Response("Not found", { status: 404 });
  return chatFileResponse(await fetchMyChatFile(threadId, Number(messageId)));
}
