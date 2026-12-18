"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, FileText, LoaderCircle, Search, UserRound } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { recordPath } from "@/lib/record-path";
import { globalSearchAction, type GlobalSearchHit } from "@/app/[locale]/(clinic)/search-actions";

export interface GlobalSearchPage {
  href: string;
  label: string;
}

type Option =
  | { kind: "patient"; id: string; href: string; hit: GlobalSearchHit }
  | { kind: "page"; id: string; href: string; label: string }
  | { kind: "all"; id: string; href: string };

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * The top bar's search: patients (name, MRN, CNIC, phone or email) and this
 * workspace's pages. "/" or Ctrl+K focuses it; Enter opens the highlighted
 * result, or every matching patient on the Patients page.
 */
export function GlobalSearch({
  clinicId,
  clinicSlug,
  patientsHref,
  pages,
}: {
  clinicId: string;
  clinicSlug: string;
  /** The Patients page in this workspace (clinic or front desk). */
  patientsHref: string;
  pages: GlobalSearchPage[];
}) {
  const t = useTranslations("clinic.globalSearch");
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<{ q: string; rows: GlobalSearchHit[] } | null>(null);
  const q = query.trim();
  const searching = q.length >= 2 && hits?.q !== q;

  // Patients: after a short pause in typing; an older answer never replaces a newer one.
  useEffect(() => {
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      globalSearchAction(clinicId, q)
        .then((rows) => current && setHits({ q, rows }))
        .catch(() => current && setHits({ q, rows: [] }));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [clinicId, q]);

  // "/" (when not typing elsewhere) or Ctrl/Cmd+K, from anywhere on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !isTyping(e.target))) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const options = useMemo<Option[]>(() => {
    if (q.length < 2) return [];
    const words = q.toLocaleLowerCase().split(/\s+/);
    const patients: Option[] =
      hits?.q === q
        ? hits.rows.map((hit) => ({
            kind: "patient",
            id: `${hit.patientId}:${hit.familyMemberId ?? ""}`,
            href: recordPath(clinicSlug, hit),
            hit,
          }))
        : [];
    const matchingPages: Option[] = pages
      .filter((p) => words.every((w) => p.label.toLocaleLowerCase().includes(w)))
      .slice(0, 4)
      .map((p) => ({ kind: "page", id: `page:${p.href}`, href: p.href, label: p.label }));
    const all: Option = {
      kind: "all",
      id: "all",
      href: `${patientsHref}?${new URLSearchParams({ q })}`,
    };
    return [...patients, ...matchingPages, all];
  }, [q, hits, pages, clinicSlug, patientsHref]);

  const highlighted = options[Math.min(active, options.length - 1)];
  const expanded = open && options.length > 0;

  const go = (option: Option | undefined) => {
    if (!option) return;
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
    router.push(option.href);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (options.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (Math.min(i, options.length - 1) + step + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(highlighted);
    } else if (e.key === "Escape") {
      if (open && q) setOpen(false);
      else {
        setQuery("");
        inputRef.current?.blur();
      }
    }
  };

  const patientRows = options.filter((o) => o.kind === "patient");
  const pageRows = options.filter((o) => o.kind === "page");
  const optionClasses = (o: Option) =>
    `flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-start text-sm ${o.kind === "all" ? "mt-1 border-t border-border" : ""} ${
      highlighted?.id === o.id ? "bg-primary-50 text-primary-800" : "text-text hover:bg-surface-muted"
    }`;
  const renderOption = (o: Option) => (
    <li
      key={o.id}
      id={`${listId}-${o.id}`}
      role="option"
      aria-selected={highlighted?.id === o.id}
      className={optionClasses(o)}
      onMouseEnter={() => setActive(options.indexOf(o))}
      // mousedown, so the input's blur doesn't close the list first.
      onMouseDown={(e) => {
        e.preventDefault();
        go(o);
      }}
    >
      {o.kind === "patient" ? (
        <>
          <UserRound aria-hidden className="size-4 shrink-0 text-text-faint" />
          <span className="min-w-0 flex-1">
            <b className="block truncate font-semibold">{o.hit.fullName}</b>
            <span className="block truncate text-xs text-text-muted">
              {o.hit.mrn}
              {o.hit.guardianFullName ? ` · ${t("familyOf", { name: o.hit.guardianFullName })}` : ""}
            </span>
          </span>
        </>
      ) : o.kind === "page" ? (
        <>
          <FileText aria-hidden className="size-4 shrink-0 text-text-faint" />
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
        </>
      ) : (
        <>
          <Search aria-hidden className="size-4 shrink-0 text-text-faint" />
          <span className="min-w-0 flex-1 truncate">{t("allResults", { q })}</span>
          <ArrowRight aria-hidden className="size-4 shrink-0 text-text-faint rtl:rotate-180" />
        </>
      )}
    </li>
  );

  return (
    <div
      ref={boxRef}
      role="search"
      className="relative order-last w-full sm:order-none sm:w-72 lg:w-80"
      onBlur={(e) => {
        if (!boxRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-label={t("label")}
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && highlighted ? `${listId}-${highlighted.id}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={t("placeholder")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="tap-target w-full rounded-md border border-border-strong bg-surface py-2 ps-9 pe-10 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
      />
      {searching ? (
        <LoaderCircle aria-hidden className="absolute end-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-text-faint" />
      ) : (
        !query && (
          <kbd
            aria-hidden
            className="pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-border px-1.5 text-xs text-text-faint sm:block"
          >
            /
          </kbd>
        )
      )}
      <div
        className={`absolute inset-x-0 top-full z-30 mt-1 max-h-[70vh] overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg ${
          expanded ? "" : "hidden"
        }`}
      >
        <ul id={listId} role="listbox" aria-label={t("label")}>
          {patientRows.length > 0 && (
            <li role="presentation" className="px-3 pt-1.5 pb-1 text-xs font-semibold tracking-wide text-text-muted uppercase">
              {t("patients")}
            </li>
          )}
          {patientRows.map(renderOption)}
          {!searching && patientRows.length === 0 && q.length >= 2 && (
            <li role="presentation" className="px-3 py-2 text-sm text-text-muted">
              {t("noPatients")}
            </li>
          )}
          {pageRows.length > 0 && (
            <li role="presentation" className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-text-muted uppercase">
              {t("pages")}
            </li>
          )}
          {pageRows.map(renderOption)}
          {options.filter((o) => o.kind === "all").map(renderOption)}
        </ul>
      </div>
      <p className="sr-only" aria-live="polite">
        {q.length >= 2 && !searching ? t("resultCount", { count: patientRows.length }) : ""}
      </p>
    </div>
  );
}
