"use client";

import { icd10Display, MAX_DIAGNOSIS_CODES, type DiagnosisCode } from "@careconnect/validation";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

const SEARCH_AFTER_MS = 200;
const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Codes for `q`; null if the search failed. */
export type SearchCodes = (q: string) => Promise<DiagnosisCode[] | null>;

/**
 * ICD-10 codes for a note: search by name or code, or pick an everyday one
 * from the list that opens before anything is typed. The codes' titles are
 * English on every page, as the list is.
 */
export function Icd10Picker({
  value,
  onChange,
  search,
}: {
  value: DiagnosisCode[];
  onChange: (next: DiagnosisCode[]) => void;
  search: SearchCodes;
}) {
  const t = useTranslations("visitNote.codes");
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<DiagnosisCode[] | "failed" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    const timer = setTimeout(
      async () => {
        const result = await search(query).catch(() => null);
        // A slower answer to an earlier search must not replace this one's.
        if (!current) return;
        setFound(result ?? "failed");
        setActive(0);
      },
      query ? SEARCH_AFTER_MS : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, query, search]);

  const options = Array.isArray(found) ? found.filter((c) => !value.some((v) => v.code === c.code)) : [];
  const full = value.length >= MAX_DIAGNOSIS_CODES;
  const optionId = (i: number) => `${id}-${i}`;
  const close = () => {
    setOpen(false);
    setFound(null);
  };
  const pick = (code: DiagnosisCode | undefined) => {
    if (!code || full) return;
    onChange([...value, code]);
    setQuery("");
    close();
    input.current?.focus();
  };
  const move = (to: number) => {
    setActive(to);
    list.current?.children[to]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-text-label">
        {t("label")}
      </label>
      {value.length > 0 && (
        <ul data-testid="diagnosis-codes" className="mb-2 flex flex-col gap-1.5">
          {value.map((c) => (
            <li
              key={c.code}
              dir="ltr"
              className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-muted ps-3 text-sm text-text"
            >
              <span className="min-w-0 py-1.5 leading-snug">
                <b className="me-2 font-semibold">{icd10Display(c.code)}</b>
                {c.title}
              </span>
              <button
                type="button"
                aria-label={t("remove", { code: icd10Display(c.code) })}
                onClick={() => onChange(value.filter((v) => v.code !== c.code))}
                className="tap-target inline-flex shrink-0 items-center justify-center px-2.5 text-text-muted hover:text-danger-fg"
              >
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="relative">
        <input
          ref={input}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-expanded={open && options.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? optionId(active) : undefined}
          maxLength={100}
          disabled={full}
          placeholder={t(full ? "full" : "placeholder")}
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={close}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              // Only the list, not the dialog this may be in.
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) setOpen(true);
              else if (options.length > 0) {
                move((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              }
            } else if (e.key === "Enter") {
              // Never submits a form it's in.
              e.preventDefault();
              if (open) pick(options[active]);
            }
          }}
          className={inputClasses}
        />
        {open && found !== null && (
          <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-md border border-border bg-surface shadow-md">
            {options.length > 0 ? (
              <ul ref={list} id={`${id}-list`} role="listbox" aria-label={t("results")} dir="ltr">
                {options.map((c, i) => (
                  <li
                    key={c.code}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    // Before the input loses focus, which closes the list.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(c);
                    }}
                    onMouseEnter={() => setActive(i)}
                    className={`flex cursor-pointer gap-3 px-3 py-2 text-sm leading-snug text-text ${i === active ? "bg-primary-50" : ""}`}
                  >
                    <b className="w-12 shrink-0 font-semibold">{icd10Display(c.code)}</b>
                    <span>{c.title}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status" className="px-3 py-2 text-sm text-text-muted">
                {t(found === "failed" ? "failed" : "none")}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
