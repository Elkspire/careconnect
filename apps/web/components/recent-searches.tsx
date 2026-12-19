"use client";

import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { Link } from "@/i18n/navigation";

export interface RecentSearch {
  /** The search's address query, keys sorted: also what tells two apart. */
  query: string;
  label: string;
}

const KEEP = 5;

function read(storageKey: string): RecentSearch[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(stored)
      ? stored.filter(
          (s): s is RecentSearch =>
            typeof s === "object" && s !== null && typeof s.query === "string" && typeof s.label === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * The last few searches on the Patients page, in this browser only (one
 * list per branch). The page passes the search showing now, if it's worth
 * remembering; it goes first, once.
 */
export function RecentSearches({
  storageKey,
  base,
  current,
  heading,
}: {
  storageKey: string;
  base: string;
  current: RecentSearch | null;
  heading: string;
}) {
  const [recent, setRecent] = useState<RecentSearch[]>([]);
  const currentQuery = current?.query;
  const currentLabel = current?.label;

  useEffect(() => {
    let list = read(storageKey);
    if (currentQuery && currentLabel) {
      list = [{ query: currentQuery, label: currentLabel }, ...list.filter((s) => s.query !== currentQuery)].slice(0, KEEP);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(list));
      } catch {
        // Storage blocked: nothing remembered, nothing shown.
      }
    }
    // Read after the page has rendered: there's no storage on the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecent(list);
  }, [storageKey, currentQuery, currentLabel]);

  const others = recent.filter((s) => s.query !== currentQuery);
  if (others.length === 0) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
      <span className="me-1 inline-flex items-center gap-1.5 text-sm text-text-muted">
        <History aria-hidden className="size-4" />
        {heading}
      </span>
      {others.map((s) => (
        <Link
          key={s.query}
          href={`${base}?${s.query}`}
          className="tap-target inline-flex items-center rounded-full border border-border px-3.5 py-1 text-sm font-semibold text-text no-underline hover:border-primary-500 hover:underline"
        >
          {s.label}
        </Link>
      ))}
    </div>
  );
}
