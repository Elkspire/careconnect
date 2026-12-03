"use client";

import { useState, useSyncExternalStore } from "react";
import { AlertTriangle, X } from "lucide-react";
import { Link } from "@/i18n/navigation";

function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

/**
 * The plan's "Data check" banner above the patients list. Dismissing it
 * hides it in this browser until the numbers change (a new duplicate, a
 * CNIC still missing...), so it isn't nagging about issues already seen.
 */
export function DataQualityBanner({
  storageKey,
  signature,
  message,
  reviewHref,
  reviewLabel,
  dismissLabel,
}: {
  storageKey: string;
  /** Changes whenever the counts do. */
  signature: string;
  message: string;
  reviewHref: string;
  reviewLabel: string;
  dismissLabel: string;
}) {
  // What this browser dismissed (nothing on the server, or if storage is blocked).
  const stored = useSyncExternalStore(
    subscribeToStorage,
    () => {
      try {
        return window.localStorage.getItem(storageKey);
      } catch {
        return null;
      }
    },
    () => null,
  );
  const [dismissed, setDismissed] = useState(false);
  if (dismissed || stored === signature) return null;

  return (
    <div
      role="status"
      className="mb-5 flex flex-wrap items-center gap-3 rounded-lg border border-warning-fg/30 bg-warning-bg px-4 py-3 text-sm text-warning-fg"
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 font-medium">{message}</p>
      <Link
        href={reviewHref}
        className="tap-target rounded-md border border-warning-fg/40 bg-surface px-3 py-1.5 text-sm font-semibold text-text no-underline hover:border-warning-fg"
      >
        {reviewLabel}
      </Link>
      <button
        type="button"
        aria-label={dismissLabel}
        onClick={() => {
          setDismissed(true);
          try {
            window.localStorage.setItem(storageKey, signature);
          } catch {
            // Hidden for now, back on the next visit.
          }
        }}
        className="tap-target inline-flex items-center justify-center rounded-md p-1.5 hover:bg-surface/60"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}
