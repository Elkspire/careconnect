"use client";

import {
  matchAllergies,
  repeatedMedicines,
  urduDirections,
  type CurrentMedicine,
  type DirectionsPart,
  type PrescriptionItemInput,
  type SavePrescriptionInput,
} from "@careconnect/validation";
import { CheckCircle2, Plus, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { FormField } from "@/components/ui/form-field";
import { useRouter } from "@/i18n/navigation";
import type { PrescriptionItem } from "@/lib/api/clinical";
import { AllergyNote } from "./allergy-note";
import { RepeatedMedicineNote, RepeatsSeen } from "./repeated-medicine";

const MAX_LINES = 20;
/** Empty lines offered on a new prescription. */
const FIRST_LINES = 3;
const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

const FIELDS = [
  { field: "drugName", max: 200, width: "col-span-2 sm:col-span-3" },
  { field: "dosage", max: 100, width: "sm:col-span-2" },
  { field: "frequency", max: 100, width: "sm:col-span-2" },
  { field: "duration", max: 100, width: "sm:col-span-2" },
  { field: "instructions", max: 300, width: "sm:col-span-3" },
] as const;
type Field = (typeof FIELDS)[number]["field"];

interface Line extends Record<Field, string> {
  key: number;
  directionsUr: string;
  /** The prescriber's own Urdu, not written from the line. */
  own: boolean;
}

const lineFrom = (key: number, item?: PrescriptionItem): Line => ({
  key,
  drugName: item?.drugName ?? "",
  dosage: item?.dosage ?? "",
  frequency: item?.frequency ?? "",
  duration: item?.duration ?? "",
  instructions: item?.instructions ?? "",
  // Exactly what was saved: that's what the patient has.
  directionsUr: item?.directionsUr ?? "",
  own: !!item?.directionsUr && item.directionsUr !== urduDirections(item).text,
});

export type PrescriptionResult =
  /** `query` is for the page: the warnings it shows after a save. */
  { status: "saved"; query: string } | { status: "error"; message: string };

/**
 * A visit's prescription. As a line is written, its directions appear in
 * Urdu for the patient, and a medicine they're already on, or may be
 * allergic to, is pointed out.
 */
export function PrescriptionEditor({
  initial,
  current,
  allergies,
  canPrescribe,
  needsCosign,
  reviewedLabel,
  path,
  saveAction,
}: {
  initial: PrescriptionItem[];
  /** What the patient is already taking. */
  current: CurrentMedicine[];
  /** The patient's recorded allergies. */
  allergies: string[];
  canPrescribe: boolean;
  needsCosign: boolean;
  /** The allergy check the prescriber ticks. */
  reviewedLabel: string;
  path: string;
  saveAction: (
    items: PrescriptionItemInput[],
    repeatsSeen: SavePrescriptionInput["repeatsSeen"],
  ) => Promise<PrescriptionResult>;
}) {
  const t = useTranslations("prescription");
  const tc = useTranslations("clinic");
  const router = useRouter();
  const format = useFormatter();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<PrescriptionResult | null>(null);
  const count = Math.max(initial.length, canPrescribe ? FIRST_LINES : 0);
  const nextKey = useRef(count);
  const [lines, setLines] = useState<Line[]>(() =>
    Array.from({ length: count }, (_, key) => lineFrom(key, initial[key])),
  );
  const repeats = useMemo(() => repeatedMedicines(lines.map((l) => l.drugName), current), [lines, current]);
  const allergyMatches = useMemo(() => matchAllergies(lines.map((l) => l.drugName), allergies), [lines, allergies]);

  const edit = (key: number, change: (line: Line) => Line) => {
    setResult(null);
    setLines((all) => all.map((l) => (l.key === key ? change(l) : l)));
  };
  const setField = (key: number, field: Field, value: string) =>
    edit(key, (line) => {
      const next = { ...line, [field]: value };
      // The Urdu always says what the line says: changing the line replaces
      // even the prescriber's own words. Only a name leaves those alone.
      if (field === "drugName" && line.own) return next;
      return { ...next, directionsUr: urduDirections(next).text ?? "", own: false };
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const text = (value: string) => value.trim() || undefined;
    const items = lines
      .filter((l) => l.drugName.trim())
      .map((l) => ({
        drugName: l.drugName.trim(),
        dosage: text(l.dosage),
        frequency: text(l.frequency),
        duration: text(l.duration),
        instructions: text(l.instructions),
        directionsUr: text(l.directionsUr),
      }));
    startTransition(async () => {
      // The browser has checked the box is ticked, so these were all seen.
      const saved = await saveAction(
        items,
        repeats.map((r) => ({ drugName: r.drugName.trim(), other: r.other.name.trim() })),
      );
      setResult(saved);
      if (saved.status === "saved") router.replace(saved.query ? `${path}?${saved.query}` : path, { scroll: false });
    });
  };

  const partNames = (parts: DirectionsPart[]) => format.list(parts.map((p) => tc(`${p}Label`)));
  /** Under the Urdu: what it's missing, if it wrote itself. */
  const urduHint = (line: Line) => {
    const { text, unread } = urduDirections(line);
    if (text && !line.directionsUr) {
      return (
        <button
          type="button"
          onClick={() => edit(line.key, (l) => ({ ...l, directionsUr: text, own: false }))}
          className="tap-target font-semibold text-primary-700 hover:text-primary-800"
        >
          {t("urdu.fill")}
        </button>
      );
    }
    if (line.own) return null;
    if (unread.length > 0) {
      return (
        <span className="font-medium text-warning-fg">
          {t(text ? "urdu.leftOut" : "urdu.cantRead", { parts: partNames(unread) })}
        </span>
      );
    }
    return text ? null : t("urdu.needFrequency");
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <fieldset disabled={!canPrescribe} className="contents">
        {canPrescribe && <p className="text-xs text-text-muted">{t("hint")}</p>}
        {lines.map((line, i) => {
          const repeat = repeats.find((r) => r.index === i);
          const allergy = allergyMatches.find((m) => m.index === i);
          return (
            <div
              key={line.key}
              role="group"
              aria-label={t("line", { number: i + 1 })}
              data-line={i + 1}
              className="flex flex-col gap-2 border-t border-border pt-4"
            >
              <div className="flex items-start gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-12">
                  {FIELDS.map(({ field, max, width }) => (
                    <input
                      key={field}
                      type="text"
                      autoComplete="off"
                      maxLength={max}
                      aria-label={tc(`${field}Label`)}
                      placeholder={tc(`${field}Label`)}
                      // "10 mg" reads as "mg 10" in an Urdu page's direction.
                      dir={line[field] ? "auto" : undefined}
                      value={line[field]}
                      onChange={(e) => setField(line.key, field, e.target.value)}
                      className={`${inputClasses} ${width}`}
                    />
                  ))}
                </div>
                {canPrescribe && (
                  <button
                    type="button"
                    aria-label={t("remove", { number: i + 1 })}
                    onClick={() => {
                      setResult(null);
                      setLines((all) => all.filter((l) => l.key !== line.key));
                    }}
                    className="tap-target inline-flex shrink-0 items-center justify-center rounded-md px-2 text-text-muted hover:text-danger-fg"
                  >
                    <X aria-hidden className="size-4" />
                  </button>
                )}
              </div>
              {allergy && <AllergyNote match={allergy} />}
              {repeat && <RepeatedMedicineNote repeat={repeat} />}
              {line.drugName.trim() && (
                <>
                  <FormField label={t("urdu.label")}>
                    <input
                      type="text"
                      dir="rtl"
                      lang="ur"
                      maxLength={300}
                      placeholder={t("urdu.placeholder")}
                      value={line.directionsUr}
                      onChange={(e) => edit(line.key, (l) => ({ ...l, directionsUr: e.target.value, own: true }))}
                      className={`${inputClasses} font-urdu leading-loose`}
                    />
                  </FormField>
                  {canPrescribe && (
                    <div data-testid="urdu-hint" className="text-xs text-text-muted empty:hidden">
                      {urduHint(line)}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}

        {canPrescribe && lines.length < MAX_LINES && (
          <button
            type="button"
            onClick={() => {
              const key = nextKey.current++;
              setLines((all) => [...all, lineFrom(key)]);
            }}
            className="tap-target inline-flex items-center gap-1.5 self-start rounded-md border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text transition hover:bg-surface-muted"
          >
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </button>
        )}

        {canPrescribe && (
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            <RepeatsSeen repeats={repeats} />
            <label className="flex items-start gap-2">
              <input type="checkbox" required className="mt-0.5 size-4 accent-primary-600" />
              <span className="text-sm text-text">{reviewedLabel}</span>
            </label>
            <p className="text-xs text-text-muted">{t("repeat.limits")}</p>
          </div>
        )}
      </fieldset>
      {needsCosign && <p className="text-xs text-text-muted">{tc("cosign.needsCosignHint")}</p>}
      {result?.status === "error" && (
        <div role="alert">
          <Alert tone="danger" title={result.message} />
        </div>
      )}
      {canPrescribe && (
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={pending}
            className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:opacity-60"
          >
            {tc("savePrescription")}
          </button>
          {result?.status === "saved" && !pending && (
            <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-success-fg">
              <CheckCircle2 aria-hidden className="size-4" />
              {t("saved")}
            </p>
          )}
        </div>
      )}
    </form>
  );
}
