"use client";

import { isEmptyNote, MAX_DIAGNOSIS_CODES } from "@careconnect/validation";
import { CircleAlert, CloudCheck, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { useRouter } from "@/i18n/navigation";
import type { NoteTemplate } from "@/lib/api/clinical";
import type { FormResult } from "@/lib/form-result";
import { HistoryChips } from "./history-chips";
import { useNoteBridge, type NoteAddition } from "./note-bridge";
import { Icd10Picker, type SearchCodes } from "./icd10-picker";
import { NoteTemplates, type NoteContent, type TemplateContent } from "./note-templates";
import { PainMap } from "./pain-map";

/** How long after the last change a draft saves itself, and how soon a failed save is tried again. */
const SAVE_AFTER_MS = 1200;
const RETRY_AFTER_MS = 5000;
const NOTES_MAX = 10_000;

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

export type DraftResult =
  /** `recorded` is false if it was saved but the audit log couldn't take it. */
  | { status: "saved"; revision: number; time: string; recorded: boolean }
  /** Someone else changed it, or signed it, since this page was opened. */
  | { status: "changed" | "signed" | "failed" };

type Saving =
  | { status: "idle" | "unsaved" | "saving" | "failed" | "changed" | "signed" }
  | { status: "saved"; time: string; recorded: boolean };

/**
 * A visit's note while it's a draft: history chips, findings, diagnosis and
 * pain map, saved shortly after each change. Saves go one at a time, each naming the
 * revision it changes, so two people can't overwrite each other.
 */
export function NoteEditor({
  initial,
  initialRevision,
  canSign,
  templates,
  searchCodes,
  saveAction,
  signAction,
  saveTemplateAction,
  deleteTemplateAction,
}: {
  initial: NoteContent;
  /** Null until the note's first save creates it. */
  initialRevision: number | null;
  canSign: boolean;
  templates: NoteTemplate[];
  searchCodes: SearchCodes;
  saveAction: (content: NoteContent, revision: number | null) => Promise<DraftResult>;
  signAction: (revision: number) => Promise<FormResult>;
  saveTemplateAction: (id: string | undefined, name: string, content: TemplateContent) => Promise<FormResult>;
  deleteTemplateAction: (id: string) => Promise<FormResult>;
}) {
  const t = useTranslations("visitNote");
  const router = useRouter();
  const [content, setContent] = useState(initial);
  const [saving, setSaving] = useState<Saving>({ status: "idle" });

  // What saving works from, whatever has been rendered: the latest text,
  // the text the server has, and the revision that is.
  const latest = useRef(initial);
  const stored = useRef(initial);
  const revision = useRef(initialRevision);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  /** Changed or signed by someone else: nothing more is saved from here. */
  const stopped = useRef(false);
    /** Sent, but no reply: it may or may not have been saved. */
const unsure = useRef<NoteContent | null>(null);

  /** Saves until there's nothing left to save. True if the server has everything. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    inFlight.current ??= (async () => {
      try {
        while (!stopped.current && latest.current !== stored.current) {
          const sending = unsure.current ?? latest.current;
          setSaving({ status: "saving" });
          let result: DraftResult;
          try {
            result = await saveAction(sending, revision.current);
          } catch {
            result = { status: "failed" }; // Offline, or the server is down.
          }
          if (result.status !== "saved") {
            if (result.status === "failed") unsure.current = sending;
            setSaving({ status: result.status });
            if (result.status !== "failed") stopped.current = true;
            // Never once the page is gone: someone else may be signed in by then.
            else if (mounted.current) timer.current = setTimeout(() => void flush(), RETRY_AFTER_MS);
            return false;
          }
          const first = revision.current === null;
          unsure.current = null;
          stored.current = sending;
          revision.current = result.revision;
          setSaving(result);
          // The note exists now, so the page can offer its prescription.
          if (first && mounted.current) router.refresh();
        }
        return !stopped.current;
      } finally {
        inFlight.current = null;
      }
    })();
    return inFlight.current;
  }, [saveAction, router]);

  const change = (next: NoteContent) => {
    setContent(next);
    latest.current = next;
    if (stopped.current) return;
    if (!inFlight.current) setSaving({ status: "unsaved" });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  };

  // Leaving: save what's left, and ask first if the browser is closing on it.
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);
  useEffect(() => {
    mounted.current = true;
    const opened = stored.current;
    const unsaved = () => latest.current !== stored.current;
    const hidden = () => {
      if (document.visibilityState === "hidden" && unsaved()) void flushRef.current();
    };
    const closing = (event: BeforeUnloadEvent) => {
      if (unsaved() && !stopped.current) event.preventDefault();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("beforeunload", closing);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("beforeunload", closing);
      mounted.current = false;
      clearTimeout(timer.current);
      // Back to this page must not show the note as it was before.
      if (unsaved() || stored.current !== opened) void flushRef.current().then(() => router.refresh());
    };
  }, [router]);

  /** Added to what's there: text below it, chips beside it, the diagnosis only if there isn't one. */
  const applyTemplate = (template: TemplateContent) =>
    change({
      ...content,
      notes: [content.notes.trimEnd(), template.notes].filter(Boolean).join("\n\n").slice(0, NOTES_MAX),
      diagnosis: content.diagnosis.trim() ? content.diagnosis : template.diagnosis,
      diagnosisCodes: [
        ...content.diagnosisCodes,
        ...template.diagnosisCodes.filter((c) => !content.diagnosisCodes.some((own) => own.code === c.code)),
      ].slice(0, MAX_DIAGNOSIS_CODES),
      history: {
        symptoms: [...new Set([...content.history.symptoms, ...template.history.symptoms])],
        onset: content.history.onset ?? template.history.onset,
        timing: [...new Set([...content.history.timing, ...template.history.timing])],
      },
    });

  // A drafted note accepted in the panel beside the call comes in here, as if typed.
  const addRef = useRef<(addition: NoteAddition) => void>(() => {});
  useEffect(() => {
    addRef.current = (addition) => {
      const now = latest.current;
      change({
        ...now,
        notes: [now.notes.trimEnd(), addition.notes].filter(Boolean).join("\n\n").slice(0, NOTES_MAX),
        diagnosis: now.diagnosis.trim() ? now.diagnosis : addition.diagnosis.slice(0, 2000),
      });
    };
  });
  const register = useNoteBridge()?.register;
  useEffect(() => {
    if (!register) return;
    register((addition) => addRef.current(addition));
    return () => register(null);
  }, [register]);

  const sign = async (): Promise<FormResult> => {
    if (isEmptyNote(latest.current)) return { status: "error", message: t("errors.empty") };
    if (!(await flush()) || revision.current === null) return { status: "error", message: t("errors.notSaved") };
    return signAction(revision.current);
  };

  const lost = saving.status === "changed" || saving.status === "signed";
  return (
    <div className="mt-6">
      {lost && (
        <div role="alert" className="mb-4 flex flex-col items-start gap-2">
          <Alert tone="danger" title={t(`stopped.${saving.status}`)} description={t("stopped.body")} />
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="tap-target rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted"
          >
            {t("stopped.reload")}
          </button>
        </div>
      )}
      {saving.status === "saved" && !saving.recorded && (
        <div role="alert" className="mb-4">
          <Alert tone="warning" title={t("status.unrecorded")} />
        </div>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card padding="lg">
          <h2 className="mb-4 text-base font-bold text-text">{t("historyHeading")}</h2>
          <HistoryChips value={content.history} onChange={(history) => change({ ...content, history })} />
        </Card>

        <Card padding="lg">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-text">{t("examination")}</h2>
            <NoteTemplates
              templates={templates}
              current={content}
              onUse={applyTemplate}
              searchCodes={searchCodes}
              saveAction={saveTemplateAction}
              deleteAction={deleteTemplateAction}
            />
          </div>
          <div className="flex flex-col gap-4">
            <textarea
              rows={9}
              maxLength={NOTES_MAX}
              aria-label={t("examination")}
              placeholder={t("examinationPlaceholder")}
              value={content.notes}
              onChange={(e) => change({ ...content, notes: e.target.value })}
              className={inputClasses}
            />
            <FormField label={t("diagnosis")}>
              <input
                type="text"
                maxLength={2000}
                value={content.diagnosis}
                onChange={(e) => change({ ...content, diagnosis: e.target.value })}
                className={inputClasses}
              />
            </FormField>
            <Icd10Picker
              value={content.diagnosisCodes}
              onChange={(diagnosisCodes) => change({ ...content, diagnosisCodes })}
              search={searchCodes}
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SaveStatus saving={saving} />
              {canSign ? (
                <Modal
                  trigger={t("sign.button")}
                  triggerVariant="primary"
                  title={t("sign.title")}
                  description={t("sign.body")}
                  formAction={sign}
                  submitLabel={t("sign.confirm")}
                >
                  <></>
                </Modal>
              ) : (
                <span className="text-xs text-text-muted">{t("sign.doctorsOnly")}</span>
              )}
            </div>
          </div>
        </Card>

        <Card padding="lg" className="lg:col-span-2">
          <h2 className="mb-4 text-base font-bold text-text">{t("pain.heading")}</h2>
          <PainMap value={content.painPoints} onChange={(painPoints) => change({ ...content, painPoints })} />
        </Card>
      </div>
    </div>
  );
}

function SaveStatus({ saving }: { saving: Saving }) {
  const t = useTranslations("visitNote.status");
  const [icon, text] = (() => {
    switch (saving.status) {
      case "saving":
      case "unsaved":
        return [<LoaderCircle key="i" aria-hidden className="size-3.5 animate-spin" />, t("saving")];
      case "saved":
        return [<CloudCheck key="i" aria-hidden className="size-3.5 text-success-fg" />, t("saved", { time: saving.time })];
      case "failed":
      case "changed":
      case "signed":
        return [<CircleAlert key="i" aria-hidden className="size-3.5 text-danger-fg" />, t(saving.status === "failed" ? "failed" : "notSaved")];
      case "idle":
        return [null, t("idle")];
    }
  })();
  return (
    <p role="status" data-testid="save-status" className="flex items-center gap-1.5 text-xs text-text-muted">
      {icon}
      {text}
    </p>
  );
}
