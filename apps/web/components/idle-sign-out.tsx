"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { lockScreenAction } from "@/app/[locale]/lock/actions";

const IDLE_MS = 10 * 60 * 1000;
const CHECK_MS = 15 * 1000;
/** Shared between tabs, so working in one tab keeps the others signed in. */
const STORAGE_KEY = "careconnect.lastActivity";
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "scroll", "touchstart"] as const;

function readShared(): number {
  try {
    return Number(window.localStorage.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeShared(at: number) {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(at));
  } catch {
    // Private window or storage blocked: this tab's own timer still works.
  }
}

/**
 * The owner's "Auto lock after 10 min idle" (Security settings): for shared
 * front-desk computers, after 10 minutes with no typing, clicking or
 * scrolling. Staff with a lock-screen PIN get the lock screen (the API
 * refuses the session until the PIN is entered, so it isn't just a cover
 * over the page); anyone without one is signed out and lands on the
 * sign-in page saying why.
 */
export function IdleSignOut({ lockWithPin = false }: { lockWithPin?: boolean }) {
  useEffect(() => {
    let last = Date.now();
    let lastWrite = 0;
    let signingOut = false;
    writeShared(last);

    const onActivity = () => {
      last = Date.now();
      // pointermove fires constantly; the shared value only needs to be roughly current.
      if (last - lastWrite > 5000) {
        lastWrite = last;
        writeShared(last);
      }
    };

    const check = async () => {
      const idleSince = Math.max(last, readShared());
      if (signingOut || Date.now() - idleSince < IDLE_MS) return;
      signingOut = true;
      if (lockWithPin) {
        const locked = await lockScreenAction().then(
          () => true,
          () => false,
        );
        if (locked) {
          const here = `${window.location.pathname}${window.location.search}`;
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/lock?next=${encodeURIComponent(here)}`);
          return;
        }
      }
      await createClient()
        .auth.signOut()
        .catch(() => undefined);
      // A full page load, not a client navigation: nothing from the
      // signed-in pages stays in memory for the next person at the screen.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login?reason=idle");
    };

    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, onActivity, { passive: true });
    }
    // A laptop waking from sleep should check straight away.
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, CHECK_MS);
    return () => {
      for (const event of ACTIVITY_EVENTS) {
        window.removeEventListener(event, onActivity);
      }
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, [lockWithPin]);

  return null;
}
