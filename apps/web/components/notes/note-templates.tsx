"use client";

import { icd10Display, isEmptyNote, type DiagnosisCode, type PainPoint, type VisitHistory } from "@careconnect/validation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import type { NoteTemplate } from "@/lib/api/clinical";
import type { FormResult } from "@/lib/form-result";
import { historyText } from "@/lib/visit-history";
import { HistoryChips } from "./history-chips";
import { Icd10Picker, type SearchCodes } from "./icd10-picker";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const linkClasses = "tap-target inline-flex items-center text-xs font-semibold text-primary-700 hover:text-primary-800 disabled:opacity-60";
const buttonClasses =
  "tap-target inline-flex items-center justify-center rounded-md border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text transition hover:bg-surface-muted";

export interface NoteContent {
  notes: string;
  diagnosis: string;
  diagnosisCodes: DiagnosisCode[];
  history: VisitHistory;
  painPoints: PainPoint[];
}
/** Where it hurts is about one patient, so it's no part of a template. */
export type TemplateContent = Omit<NoteContent, "painPoints">;

/** A template being written: a new one from this visit's note, or one already saved. */
interface Draft extends TemplateContent {
  id?: string;
  name: string;
}

/**
 * The practice's note templates: use one (added to the note, never over
 * it), save this note as one, and change or delete your own.
 */
export function NoteTemplates({
  templates,
  current,
  onUse,
  searchCodes,
  saveAction,
  deleteAction,
}: {
  templates: NoteTemplate[];
  current: NoteContent;
  onUse: (template: TemplateContent) => void;
  searchCodes: SearchCodes;
  saveAction: (id: string | undefined, name: string, content: TemplateContent) => Promise<FormResult>;
  deleteAction: (id: string) => Promise<FormResult>;
}) {
  const t = useTranslations("visitNote");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const close = () => {
    setOpen(false);
    setDeleting(null);
    setError(null);
  };
  const remove = (id: string) =>
    startTransition(async () => {
      const result = await deleteAction(id);
      setDeleting(null);
      setError(result.status === "error" ? result.message : null);
    });

  return (
    <>
      <button type="button" className={buttonClasses} onClick={() => setOpen(true)}>
        {t("templates.open")}
      </button>

      <Modal size="lg" open={open && !draft} onClose={close} title={t("templates.heading")} description={t("templates.prompt")}>
        {error && (
          <div role="alert" className="mb-4">
            <Alert tone="danger" title={error} />
          </div>
        )}
        {templates.length === 0 ? (
          <p className="text-sm text-text-muted">{t("templates.none")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {templates.map((template) => (
              <li key={template.id} data-template={template.name} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="font-semibold text-text">{template.name}</p>
                  <p className="line-clamp-2 text-sm text-text-muted">
                    {[
                      template.diagnosis,
                      template.diagnosisCodes.map((c) => icd10Display(c.code)).join(", "),
                      template.notes,
                      historyText(t, template.history),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {template.canEdit && (
                    <div className="flex flex-wrap items-center gap-4">
                      {deleting === template.id ? (
                        <>
                          <span className="text-xs text-text">{t("templates.confirmDelete")}</span>
                          <button type="button" disabled={pending} className={`${linkClasses} !text-danger-fg`} onClick={() => remove(template.id)}>
                            {t("templates.delete")}
                          </button>
                          <button type="button" className={linkClasses} onClick={() => setDeleting(null)}>
                            {t("templates.keep")}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={linkClasses}
                            onClick={() => setDraft({ ...template, diagnosis: template.diagnosis ?? "" })}
                          >
                            {t("templates.edit")}
                          </button>
                          <button type="button" className={linkClasses} onClick={() => setDeleting(template.id)}>
                            {t("templates.delete")}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={buttonClasses}
                  onClick={() => {
                    onUse({
                      notes: template.notes,
                      diagnosis: template.diagnosis ?? "",
                      diagnosisCodes: template.diagnosisCodes,
                      history: template.history,
                    });
                    close();
                  }}
                >
                  {t("templates.use")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className={`${buttonClasses} mt-4`} onClick={() => {
            const { notes, diagnosis, diagnosisCodes, history } = current;
            setDraft({ notes, diagnosis, diagnosisCodes, history, name: "" });
          }}>
          {t("templates.saveThis")}
        </button>
      </Modal>

      {/* Closing it, saved or not, goes back to the list. */}
      <Modal
        size="lg"
        open={draft !== null}
        onClose={() => setDraft(null)}
        title={t(draft?.id ? "templates.editHeading" : "templates.newHeading")}
        description={t("templates.privacy")}
        submitLabel={t("templates.save")}
        formAction={async () => {
          if (!draft) return;
          if (isEmptyNote(draft)) return { status: "error", message: t("templates.empty") };
          const { id, name, notes, diagnosis, diagnosisCodes, history } = draft;
          return saveAction(id, name, { notes, diagnosis, diagnosisCodes, history });
        }}
      >
        {draft && (
          <div className="flex flex-col gap-4">
            <FormField label={t("templates.name")}>
              <input
                type="text"
                required
                maxLength={60}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className={inputClasses}
              />
            </FormField>
            <HistoryChips value={draft.history} onChange={(history) => setDraft({ ...draft, history })} />
            <FormField label={t("examination")}>
              <textarea
                rows={6}
                maxLength={10000}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                className={inputClasses}
              />
            </FormField>
            <FormField label={t("diagnosis")}>
              <input
                type="text"
                maxLength={2000}
                value={draft.diagnosis}
                onChange={(e) => setDraft({ ...draft, diagnosis: e.target.value })}
                className={inputClasses}
              />
            </FormField>
            <Icd10Picker
              value={draft.diagnosisCodes}
              onChange={(diagnosisCodes) => setDraft({ ...draft, diagnosisCodes })}
              search={searchCodes}
            />
          </div>
        )}
      </Modal>
    </>
  );
}
