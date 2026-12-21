"use client";

import { LAB_ANALYTE_UNITS, LAB_PANELS, type LabAnalyte, type LabPanel } from "@careconnect/shared-types";
import { labFlag, MAX_LAB_RESULTS } from "@careconnect/validation";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ClinicLabReport } from "@/lib/api/labs";
import type { FormResult } from "@/lib/form-result";
import { FLAG_TONE, LAB_ANALYTE_NAMES, LAB_PANEL_NAMES } from "@/lib/labs";
import { Badge } from "@/components/ui/badge";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const chip =
  "tap-target inline-flex items-center gap-1.5 rounded-full border border-border-strong px-3 py-1.5 text-sm font-semibold text-text transition hover:border-primary-500 disabled:opacity-50";

/** A row as typed: everything is text until it's saved. */
interface Row {
  key: string;
  section: string;
  analyte?: LabAnalyte;
  name: string;
  value: string;
  unit: string;
  refLow: string;
  refHigh: string;
  refText: string;
  abnormal: boolean;
}

const blank = (over: Partial<Row> & { key: string }): Row => ({
  section: "",
  name: "",
  value: "",
  unit: "",
  refLow: "",
  refHigh: "",
  refText: "",
  abnormal: false,
  ...over,
});

const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
/** What's sent, and what the flag beside the row is worked out from. */
const toResult = (r: Row) => ({
  section: r.section || undefined,
  analyte: r.analyte,
  name: r.name,
  value: r.value,
  unit: r.unit || undefined,
  refLow: number(r.refLow),
  refHigh: number(r.refHigh),
  refText: r.refText || undefined,
  abnormal: r.abnormal,
});

const rowsOf = (report?: ClinicLabReport): Row[] =>
  (report?.results ?? []).map((r) => ({
    key: r.id,
    section: r.section ?? "",
    analyte: r.analyte ?? undefined,
    name: r.name,
    value: r.value,
    unit: r.unit ?? "",
    refLow: r.refLow?.toString() ?? "",
    refHigh: r.refHigh?.toString() ?? "",
    refText: r.refText ?? "",
    abnormal: r.abnormal,
  }));

/**
 * Typing in a lab's printout. A panel fills in the usual rows' names and
 * units; the ranges are always copied from the paper, since labs differ. A
 * row left with no value isn't saved.
 */
export function LabReportModal({
  report,
  today,
  subjectName,
  action,
}: {
  /** To change it; left out for a new one. */
  report?: ClinicLabReport;
  today: string;
  subjectName: string;
  action: (formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("clinic.labs");
  const tFlag = useTranslations("labs.flag");
  const [rows, setRows] = useState(() => rowsOf(report));
  const [testName, setTestName] = useState(report?.testName ?? "");

  const set = (key: string, change: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addPanel = (panel: LabPanel) => {
    const has = new Set(rows.map((r) => r.analyte));
    const added = (LAB_PANELS[panel] as readonly LabAnalyte[])
      .filter((a) => !has.has(a))
      .map((a) =>
        blank({
          key: crypto.randomUUID(),
          section: LAB_PANEL_NAMES[panel],
          analyte: a,
          name: LAB_ANALYTE_NAMES[a],
          unit: LAB_ANALYTE_UNITS[a],
        }),
      );
    setRows((all) => [...all, ...added].slice(0, MAX_LAB_RESULTS));
    if (!testName) setTestName(LAB_PANEL_NAMES[panel]);
  };

  const field = (r: Row, key: "value" | "unit" | "refLow" | "refHigh" | "refText", maxLength?: number) => (
    <label className="min-w-0 text-xs font-semibold text-text-label">
      {t(`fields.${key}`)}
      <input
        value={r[key]}
        dir="ltr"
        {...(maxLength ? { type: "text", maxLength } : { type: "number", step: "any", inputMode: "decimal" as const })}
        onChange={(e) => set(r.key, { [key]: e.target.value })}
        className={`mt-1 ${inputClasses}`}
      />
    </label>
  );

  return (
    <Modal
      size="lg"
      trigger={
        report ? (
          t("edit")
        ) : (
          <>
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </>
        )
      }
      triggerVariant={report ? "secondary" : "primary"}
      title={t(report ? "editTitle" : "add")}
      description={subjectName}
      formAction={async (formData) => {
        formData.set("results", JSON.stringify(rows.filter((r) => r.value.trim()).map(toResult)));
        const result = await action(formData);
        // The next new one starts blank.
        if (result.status !== "error" && !report) {
          setRows([]);
          setTestName("");
        }
        return result;
      }}
      submitLabel={t("save")}
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-text-muted rtl:leading-loose">{t("seenAtOnce")}</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label={t("fields.testName")}>
            <input
              name="testName"
              required
              maxLength={120}
              autoComplete="off"
              value={testName}
              onChange={(e) => setTestName(e.target.value)}
              className={inputClasses}
            />
          </FormField>
          <FormField label={t("fields.labName")}>
            <input name="labName" maxLength={120} defaultValue={report?.labName ?? ""} className={inputClasses} />
          </FormField>
          <FormField label={t("fields.reportedOn")}>
            <input type="date" name="reportedOn" required max={today} defaultValue={report?.reportedOn ?? today} className={inputClasses} />
          </FormField>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-text-label">{t("results")}</legend>
          <p className="mb-2 text-xs text-text-muted">{t("resultsHint")}</p>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(LAB_PANELS) as LabPanel[]).map((panel) => (
              <button key={panel} type="button" onClick={() => addPanel(panel)} className={chip}>
                <Plus aria-hidden className="size-3.5" />
                {t(`panels.${panel}`)}
              </button>
            ))}
            <button
              type="button"
              disabled={rows.length >= MAX_LAB_RESULTS}
              onClick={() => setRows([...rows, blank({ key: crypto.randomUUID() })])}
              className={chip}
            >
              <Plus aria-hidden className="size-3.5" />
              {t("otherResult")}
            </button>
          </div>
        </fieldset>

        <ul className="flex flex-col gap-3">
          {rows.map((r, i) => {
            const flag = r.value.trim() ? labFlag({ ...toResult(r), abnormal: false }) : null;
            return (
              <li key={r.key} data-row={r.analyte ?? "other"} className="rounded-md border border-border p-3">
                <div className="mb-2 flex items-center gap-2">
                  {r.analyte ? (
                    <b className="min-w-0 flex-1 text-sm text-text">{r.name}</b>
                  ) : (
                    <input
                      aria-label={t("fields.name")}
                      placeholder={t("fields.name")}
                      required={r.value.trim() !== ""}
                      maxLength={80}
                      value={r.name}
                      onChange={(e) => set(r.key, { name: e.target.value })}
                      className={`flex-1 ${inputClasses}`}
                    />
                  )}
                  {flag && <Badge tone={FLAG_TONE[flag]}>{tFlag(flag)}</Badge>}
                  <button
                    type="button"
                    onClick={() => setRows(rows.filter((x) => x !== r))}
                    aria-label={t("removeRow", { name: r.name || String(i + 1) })}
                    className="tap-target inline-flex items-center justify-center rounded-md text-text-muted hover:text-danger-fg"
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {field(r, "value", 40)}
                  {field(r, "unit", 30)}
                  {field(r, "refLow")}
                  {field(r, "refHigh")}
                  {field(r, "refText", 60)}
                </div>
                {/* Only when numbers can't settle it. */}
                {r.value.trim() && !flag && (
                  <label className="mt-2 flex min-h-11 w-fit items-center gap-2 text-sm text-text">
                    <input
                      type="checkbox"
                      checked={r.abnormal}
                      onChange={(e) => set(r.key, { abnormal: e.target.checked })}
                      className="size-4 accent-primary-700"
                    />
                    {t("fields.abnormal")}
                  </label>
                )}
              </li>
            );
          })}
        </ul>

        <FormField label={t("fields.note")} hint={t("fields.noteHint")}>
          <textarea name="note" rows={3} maxLength={2000} defaultValue={report?.note ?? ""} dir="auto" className={inputClasses} />
        </FormField>
      </div>
    </Modal>
  );
}
