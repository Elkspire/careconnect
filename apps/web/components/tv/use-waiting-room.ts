"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { getWaitingRoom, type WaitingRoom } from "@/lib/api/waiting-room";
import { createClient } from "@/lib/supabase/client";

/** Live changes arrive by signal; this catches any the TV missed. */
const POLL_MS = 15_000;

/**
 * The queue, kept current: refetched on the branch's "changed" signal (which
 * carries no data) and every POLL_MS. If the network drops, the last numbers
 * stay up, marked `offline`.
 */
export function useWaitingRoom(tvKey: string, initial: WaitingRoom | "gone" | null) {
  const first = initial === "gone" ? null : initial;
  const [room, setRoom] = useState(first);
  const [gone, setGone] = useState(initial === "gone");
  const [offline, setOffline] = useState(false);
  // The server's time, ticking on from its last answer.
  const [now, setNow] = useState(first ? Date.parse(first.now) : 0);
  /** When each newly called token was first seen with a doctor. */
  const [calledAt, setCalledAt] = useState<Record<string, number>>({});
  const seen = useRef(first);

  useEffect(() => {
    if (gone) return;
    const supabase = createClient();
    let channel: RealtimeChannel | undefined;
    let soon: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let latest = 0;
    let clock = { server: seen.current ? Date.parse(seen.current.now) : 0, at: performance.now() };

    const load = async () => {
      const request = ++latest;
      try {
        const answer = await getWaitingRoom(tvKey);
        // A slower, older answer mustn't replace a newer one.
        if (stopped || request !== latest) return;
        setOffline(false);
        if (answer === "gone") {
          setGone(true);
          return;
        }
        const server = Date.parse(answer.now);
        clock = { server, at: performance.now() };
        const before = seen.current;
        seen.current = answer;
        if (before) {
          const was = new Set(before.doctors.flatMap((d) => d.nowSeeing));
          const called = answer.doctors.flatMap((d) => d.nowSeeing).filter((token) => !was.has(token));
          if (called.length > 0) {
            setCalledAt((all) => ({ ...all, ...Object.fromEntries(called.map((token) => [token, server])) }));
          }
        }
        setRoom(answer);
        setNow(server);
      } catch {
        if (!stopped && request === latest) setOffline(true);
      }
    };
    // One load for a burst of changes.
    const loadSoon = () => {
      clearTimeout(soon);
      soon = setTimeout(load, 300);
    };

    (async () => {
      await supabase.realtime.setAuth(); // private channel; knowing the key is what lets the TV in
      if (stopped) return;
      channel = supabase
        .channel(`tv:${tvKey}`, { config: { private: true } })
        .on("broadcast", { event: "changed" }, loadSoon)
        .subscribe((status) => {
          // Also catches up after a dropped connection.
          if (status === "SUBSCRIBED") loadSoon();
        });
    })().catch(() => {}); // no live signal: polling still keeps it current

    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => {
      if (clock.server) setNow(clock.server + performance.now() - clock.at);
    }, 1000);
    window.addEventListener("online", loadSoon);
    return () => {
      stopped = true;
      clearTimeout(soon);
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener("online", loadSoon);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [tvKey, gone]);

  return { room, gone, offline, now, calledAt };
}

/** Asks the device not to sleep, where the browser can. */
export function useScreenStaysOn() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let stopped = false;
    // The browser drops the lock whenever the page is hidden.
    const keepOn = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        lock = await navigator.wakeLock?.request("screen");
        if (stopped) void lock?.release();
      } catch {
        // Refused (e.g. low battery): the TV's own settings decide.
      }
    };
    void keepOn();
    document.addEventListener("visibilitychange", keepOn);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", keepOn);
      void lock?.release();
    };
  }, []);
}
