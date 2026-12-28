"use client";

import { useEffect, useRef } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

/** A safety net if Realtime can't be reached: look again this often while the tab is in view. */
const SAFETY_POLL_MS = 30_000;
/**
 * How long a channel nobody listens to stays open. Moving between pages
 * unmounts one listener just before the next mounts; reusing the open
 * channel beats rejoining one the client is still leaving.
 */
const LINGER_MS = 2_000;

interface Subscription {
  listeners: Set<() => void>;
  channel?: RealtimeChannel;
  stopped: boolean;
  closing?: ReturnType<typeof setTimeout>;
}

/**
 * One channel per topic, shared by everything on the page that listens to
 * it (the nav badge and the inbox both watch the same topic). The Supabase
 * client hands back the same channel for the same topic, so without this
 * a second listener couldn't subscribe, and the first one leaving would
 * take the channel away from the other.
 */
const subscriptions = new Map<string, Subscription>();

function listen(topic: string, listener: () => void): () => void {
  let sub = subscriptions.get(topic);
  if (!sub) {
    const created: Subscription = { listeners: new Set(), stopped: false };
    subscriptions.set(topic, created);
    const supabase = createClient();
    let joinedBefore = false;
    const tell = () => created.listeners.forEach((l) => l());
    void (async () => {
      await supabase.realtime.setAuth(); // private channel: the signed-in user's token
      if (created.stopped) return;
      created.channel = supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "changed" }, tell)
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            // Back after a dropped connection: anything may have changed.
            if (joinedBefore) tell();
            joinedBefore = true;
          }
        });
    })();
    sub = created;
  }
  const current = sub;
  clearTimeout(current.closing);
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    current.closing = setTimeout(() => {
      if (current.listeners.size > 0) return;
      current.stopped = true;
      subscriptions.delete(topic);
      if (current.channel) void createClient().removeChannel(current.channel);
    }, LINGER_MS);
  };
}

/**
 * Calls `onChange` when the API signals a change on this private chat
 * channel (0077). The signal carries nothing; `onChange` asks the API for
 * what's new. Also after a dropped connection comes back, when the tab
 * comes back into view, and every 30 seconds while it's in view. Bursts
 * (a message and its read receipt) make one call.
 */
export function useChatChannel(topic: string, onChange: () => void) {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => latest.current(), 250);
    };
    const stop = listen(topic, soon);

    const onVisible = () => {
      if (document.visibilityState === "visible") soon();
    };
    document.addEventListener("visibilitychange", onVisible);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") soon();
    }, SAFETY_POLL_MS);

    return () => {
      stop();
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [topic]);
}
