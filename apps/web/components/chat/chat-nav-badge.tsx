"use client";

import { useState } from "react";
import { NavBadge } from "@/components/shell/shell-nav";
import { clinicUnreadChatsAction, myUnreadChatsAction } from "@/app/[locale]/chat-actions";
import { useChatChannel } from "./use-chat-channel";

/**
 * Messages' count in the nav, kept up to date. The layout renders once and
 * stays put while someone moves between pages, so the count it was given
 * would go stale; this listens on the same channel as the list (a patient's
 * conversations, or the clinic's inbox) and asks again when it changes.
 */
export function ChatNavBadge({
  initial,
  ...who
}: { initial: number } & ({ userId: string; clinicId?: undefined } | { clinicId: string; userId?: undefined })) {
  const [count, setCount] = useState(initial);
  const topic = who.clinicId ? `chat-inbox:${who.clinicId}` : `chats:${who.userId}`;
  useChatChannel(topic, () => {
    void (who.clinicId ? clinicUnreadChatsAction(who.clinicId) : myUnreadChatsAction()).then((n) => {
      if (n !== null) setCount(n);
    });
  });
  return <NavBadge count={count} />;
}
