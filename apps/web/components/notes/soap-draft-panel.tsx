"use client";

import { SOAP_SECTION_MAX, SOAP_SECTIONS, type SoapSection } from "@careconnect/shared-types";
import type { DraftSoapInput, SoapSectionsInput } from "@careconnect/validation";
import { LoaderCircle, PenLine, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import type { AcceptSoapResult, DraftSoapResult } from "@/app/[locale]/(clinic)/soap-draft-actions";
import { Alert } from "@/components/ui/alert";
import { Modal } from "@/components/ui/overlay";
import type { SoapDraft, SoapDraftState } from "@/lib/api/soap-drafts";
import { useNoteBridge } from "./note-bridge";

const BUTTON =
  "tap-target inline-flex w-full items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-not-allowed disabled:opacity-60";
const LINK =
  "tap-target inline-flex w-fit items-center gap-1 text-sm font-semibold text-primary-700 hover:text-primary-800 disabled:opacity-60";

/**
 * The "AI notes" tab beside the call: a draft of the visit's note in SOAP
 * form, from its saved transcript and the patient's pre-visit answers. The
 * doctor changes it, then accepts it; it goes into their note below what's
 * there, and they still sign the note themselves.
 *
 * When drafting fails, runs out of time or isn't set up, the doctor can
 * write it themselves in the same four sections instead.
 */
export function SoapDraftPanel({
  initial,
  canEdit,
  signed,
  draftAction,
  acceptAction,
}: {
  initial: SoapDraftState;
  canEdit: boolean;
  signed: boolean;
  draftAction: (mode: DraftSoapInput["mode"]) => Promise<DraftSoapResult>;
  acceptAction: (draftId: string, sections: SoapSectionsInput) => Promise<AcceptSoapResult>;
}) {
  const t = useTranslations("soapDraft");
  const bridge = useNoteBridge();
  const [draft, setDraft] = useState<SoapDraft | null>(initial.draft);
  const [sections, setSections] = useState<SoapSectionsInput | null>(initial.draft?.sections ?? null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Drafting didn't work: writing it by hand is offered first. */
  const [fallback, setFallback] = useState(false);
  const [drafting, startDrafting] = useTransition();
  const [accepting, startAccepting] = useTransition();

  if (!initial.enabled) return <Alert tone="info" title={t("off")} description={t("offBody")} />;
  const automatic = initial.drafter !== null;

  const show = (next: SoapDraft) => {
    setDraft(next);
    setSections(next.sections);
    setDirty(false);
  };

  const redraft = (mode: DraftSoapInput["mode"] = "auto") =>
    new Promise<void>((done) =>
      startDrafting(async () => {
        setError(null);
        const result = await draftAction(mode);
        if (result.status === "ok") {
          show(result.draft);
          setFallback(false);
        } else {
          setError(t(`errors.${result.reason}`));
          setFallback(["draft_failed", "draft_timed_out", "soap_off"].includes(result.reason));
        }
        done();
      }),
    );
  const writeIt = (className: string) => (
    <button type="button" onClick={() => void redraft("manual")} disabled={drafting} className={className}>
      <PenLine aria-hidden className="size-4" />
      {t("writeIt")}
    </button>
  );

  const accept = () =>
    startAccepting(async () => {
      if (!draft || !sections) return;
      setError(null);
      const result = await acceptAction(draft.id, sections);
      if (result.status !== "ok") {
        setError(t(`errors.${result.reason}`));
        return;
      }
      show(result.draft);
      const text = (result.draft.sections ?? sections) as SoapSectionsInput;
      bridge?.addToNote({
        notes: SOAP_SECTIONS.filter((key) => text[key])
          .map((key) => `${t(`sections.${key}`)}:\n${text[key]}`)
          .join("\n\n"),
        diagnosis: text.assessment.split("\n")[0] ?? "",
      });
    });

  const editable = canEdit && !signed && !!draft && !draft.acceptedAt;
  const errorAlert = error && (
    <div role="alert" className="flex flex-col gap-2">
      <Alert tone="danger" title={error} />
      {fallback && canEdit && !signed && writeIt(BUTTON)}
    </div>
  );

  if (!draft) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-text-muted">{t(automatic ? "intro" : "introManual")}</p>
        {automatic && <p className="text-sm text-text">{t("lines", { count: initial.lineCount })}</p>}
        {errorAlert}
        {signed ? (
          <Alert tone="info" title={t("signed")} />
        ) : !canEdit ? (
          <Alert tone="info" title={t("viewOnly")} />
        ) : automatic ? (
          <>
            {!fallback && (
              <button type="button" onClick={() => void redraft()} disabled={drafting} className={BUTTON}>
                {drafting ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : <Sparkles aria-hidden className="size-4" />}
                {drafting ? t("drafting") : t("draft")}
              </button>
            )}
            {!fallback && writeIt(LINK)}
          </>
        ) : (
          writeIt(BUTTON)
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-50 px-2.5 py-1 text-xs font-semibold text-primary-800">
          {draft.drafter === "manual" ? <PenLine aria-hidden className="size-3.5" /> : <Sparkles aria-hidden className="size-3.5" />}
          {draft.drafter === "manual" ? t("chipManual") : draft.drafter === "local" ? t("chipOutline") : t("chipAi")}
        </span>
        {canEdit && !signed && automatic &&
          (dirty ? (
            <Modal
              trigger={t("regenerate")}
              triggerVariant="link"
              title={t("regenerateTitle")}
              description={t("regenerateBody")}
              submitLabel={t("regenerateConfirm")}
              formAction={() => redraft()}
            >
              <></>
            </Modal>
          ) : (
            <button type="button" onClick={() => void redraft()} disabled={drafting} className={LINK}>
              {drafting && <LoaderCircle aria-hidden className="size-3.5 animate-spin" />}
              {drafting ? t("drafting") : t("regenerate")}
            </button>
          ))}
      </div>

      {errorAlert}
      {draft.acceptedAt && (
        <div role="status">
          <Alert tone="success" title={t("accepted")} description={t("acceptedBody")} />
        </div>
      )}
      {signed && <Alert tone="info" title={t("signed")} />}

      {sections ? (
        SOAP_SECTIONS.map((key: SoapSection) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="text-xs font-semibold tracking-wide text-text-muted uppercase">{t(`sections.${key}`)}</span>
            <textarea
              value={sections[key]}
              readOnly={!editable}
              maxLength={SOAP_SECTION_MAX}
              placeholder={editable ? t("empty") : undefined}
              onChange={(e) => {
                setSections({ ...sections, [key]: e.target.value });
                setDirty(true);
              }}
              className={`field-sizing-content min-h-12 w-full resize-none rounded-md border px-2 py-1.5 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600 ${
                editable ? "border-border bg-surface" : "border-transparent bg-transparent"
              }`}
            />
          </label>
        ))
      ) : (
        <Alert tone="warning" title={t("unreadable")} />
      )}

      {editable && sections && (
        <>
          <p className="text-xs text-text-muted">{t("responsible")}</p>
          {!bridge?.ready && <p className="text-xs text-text-muted">{t("noEditor")}</p>}
          <button
            type="button"
            onClick={accept}
            disabled={accepting || drafting || !bridge?.ready}
            className={BUTTON}
          >
            {accepting && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
            {accepting ? t("accepting") : t("accept")}
          </button>
        </>
      )}
    </div>
  );
}
