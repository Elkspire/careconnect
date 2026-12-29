"use client";

import { Captions, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import type { TranscriptLanguage } from "@careconnect/shared-types";
import { formatClinicTime } from "@/lib/format-time";
import type { TranscriptEntry, Tx } from "./use-call-transcript";

const smallButton =
  "tap-target inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-semibold transition disabled:opacity-50";
const smallPrimary = `${smallButton} bg-primary-700 text-text-on-primary hover:bg-primary-800`;
const smallSecondary = `${smallButton} border border-border-strong bg-surface text-text hover:bg-surface-muted`;

const initials = (name: string) =>
  name
    .replace(/^Dr\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();

/** Urdu script reads right to left, in Nastaliq. */
const textProps = (lang: TranscriptLanguage) =>
  lang === "ur" ? ({ lang: "ur", dir: "rtl" } as const) : ({ lang: "en", dir: "ltr" } as const);

/** The doctor's question to the patient or a caregiver. */
export function TranscriptPrompt({ by, busy, onAnswer }: { by: string; busy: boolean; onAnswer: (allow: boolean) => void }) {
  const t = useTranslations("call.transcript");
  return (
    <div
      role="alertdialog"
      aria-labelledby="transcript-prompt-title"
      aria-describedby="transcript-prompt-body"
      data-transcript-prompt
      className="flex flex-col gap-3 rounded-xl border-2 border-primary-300 bg-surface p-4 shadow-lg"
    >
      <b id="transcript-prompt-title" className="text-sm text-text">
        {t("promptTitle", { name: by })}
      </b>
      <p id="transcript-prompt-body" className="text-sm text-text-muted">
        {t("promptBody")}
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => onAnswer(true)} className={smallPrimary}>
          {t("allow")}
        </button>
        <button type="button" disabled={busy} onClick={() => onAnswer(false)} className={smallSecondary}>
          {t("decline")}
        </button>
      </div>
    </div>
  );
}

/** The newest thing someone else said, over the picture. */
export function CaptionOverlay({ caption }: { caption: { name: string; text: string; lang: TranscriptLanguage } | null }) {
  if (!caption) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 flex justify-center px-4 sm:bottom-28" aria-hidden>
      <p
        {...textProps(caption.lang)}
        data-caption
        className="max-w-[min(36rem,90%)] rounded-lg bg-black/80 px-4 py-2 text-center text-base text-white shadow-lg sm:text-lg"
      >
        {caption.text}
      </p>
    </div>
  );
}

/** Screen 14's "Live transcript": who said what, and how to start or stop it. */
export function TranscriptCard({
  tx,
  entries,
  myInterim,
  lang,
  onLang,
  speakers,
  supported,
  listening,
  micOn,
  micBlocked,
  canStart,
  isDoctor,
  onStart,
  onStop,
}: {
  tx: Tx;
  entries: TranscriptEntry[];
  myInterim: string;
  lang: TranscriptLanguage;
  onLang: (lang: TranscriptLanguage) => void;
  /** The others in the call and the language each speaks. */
  speakers: { id: string; name: string; lang: TranscriptLanguage | null }[];
  supported: boolean;
  listening: boolean;
  micOn: boolean;
  micBlocked: boolean;
  /** The patient is in the call (the doctor can only ask then). */
  canStart: boolean;
  isDoctor: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const t = useTranslations("call.transcript");
  const locale = useLocale();
  const end = useRef<HTMLLIElement>(null);
  const live = tx.phase === "live";

  // Keep the newest line in view.
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [entries.length, myInterim]);

  const status = live
    ? !supported
      ? t("statusUnsupported")
      : micBlocked
        ? t("statusMicBlocked")
        : !micOn
          ? t("statusMuted")
          : listening
            ? t("statusListening")
            : t("statusStarting")
    : tx.phase === "asking"
      ? t("statusAsking")
      : tx.phase === "agreed"
        ? t("statusWaiting")
        : null;

  return (
    <section aria-labelledby="transcript-title" data-transcript={tx.phase} className="rounded-xl border border-border bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="transcript-title" className="text-base font-semibold text-text">
            {t("heading")}
          </h2>
          {status && (
            <span
              role="status"
              data-transcript-status
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                live && listening && micOn ? "bg-success-bg text-success-fg" : "bg-neutral-bg text-neutral-fg"
              }`}
            >
              {tx.phase === "asking" ? (
                <Loader2 aria-hidden className="size-3 animate-spin motion-reduce:animate-none" />
              ) : (
                <span aria-hidden className={`size-1.5 rounded-full ${live && listening && micOn ? "bg-success-fg" : "bg-neutral-fg"}`} />
              )}
              {status}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
          <label className="flex items-center gap-2">
            {t("youSpeak")}
            <select
              value={lang}
              onChange={(e) => onLang(e.target.value as TranscriptLanguage)}
              className="rounded-md border border-border bg-surface px-2 py-1 text-sm font-semibold text-text"
            >
              <option value="ur">{t("languages.ur")}</option>
              <option value="en">{t("languages.en")}</option>
            </select>
          </label>
          {speakers
            .filter((s) => s.lang)
            .map((s) => (
              <span key={s.id} className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-semibold text-text">
                {t("speaks", { name: s.name, language: t(`languages.${s.lang!}`) })}
              </span>
            ))}
          {isDoctor && tx.phase === "idle" && (
            <button type="button" onClick={onStart} disabled={!canStart} title={canStart ? undefined : t("needPatient")} className={smallPrimary}>
              <Captions aria-hidden className="me-1.5 size-4" />
              {t("start")}
            </button>
          )}
          {(live || (isDoctor && tx.phase === "asking")) && (
            <button type="button" onClick={onStop} className={smallSecondary}>
              {tx.phase === "asking" ? t("cancelAsking") : t("stop")}
            </button>
          )}
        </div>
      </div>

      {tx.phase === "idle" && entries.length === 0 && (
        <p className="mt-3 text-sm text-text-muted">{isDoctor ? t("idleDoctor") : t("idleOthers")}</p>
      )}
      {live && !supported && <p className="mt-3 text-sm text-warning-fg">{t("unsupported")}</p>}

      {(entries.length > 0 || myInterim) && (
        <ol className="mt-3 flex max-h-80 flex-col gap-3 overflow-y-auto" aria-live="polite" data-transcript-lines>
          {entries.map((e) => (
            <li key={`${e.speakerId}:${e.id}`} className="flex gap-3">
              <span
                aria-hidden
                className={`flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  e.role === "doctor" ? "bg-primary-50 text-primary-900" : "bg-danger-bg text-danger-fg"
                }`}
              >
                {initials(e.name)}
              </span>
              <div className="min-w-0">
                <p className="text-xs text-text-muted">
                  <bdi className="font-semibold text-text">{e.name}</bdi> {formatClinicTime(e.spokenAt, locale)}
                </p>
                <p {...textProps(e.lang)} className="break-words text-sm text-text">
                  {e.text}
                </p>
                {e.translation && (
                  <p {...textProps(e.lang === "ur" ? "en" : "ur")} className="break-words text-sm text-text-muted">
                    {e.translation}
                  </p>
                )}
              </div>
            </li>
          ))}
          {myInterim && (
            <li className="flex gap-3 opacity-70">
              <span aria-hidden className="size-8 shrink-0" />
              <p {...textProps(lang)} className="break-words text-sm italic text-text-muted">
                {myInterim}…
              </p>
            </li>
          )}
          <li ref={end} aria-hidden />
        </ol>
      )}
    </section>
  );
}
