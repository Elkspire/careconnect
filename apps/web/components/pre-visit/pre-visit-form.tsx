"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { CheckCircle2, LoaderCircle, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { PRE_VISIT_SYMPTOM, RED_FLAG_SYMPTOM, redFlagsIn, type PreVisitSymptom, type VisitType } from "@careconnect/shared-types";
import type { PreVisitFormInput } from "@careconnect/validation";
import { Link } from "@/i18n/navigation";
import type { FormResult } from "@/lib/form-result";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Stepper } from "@/components/ui/stepper";
import { RedFlagWarning } from "./red-flag-warning";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const primaryButton =
  "tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-5 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800 disabled:cursor-wait";
const plainButton =
  "tap-target rounded-md border border-border px-4 py-2 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700";

const COMMON_SYMPTOMS = PRE_VISIT_SYMPTOM.filter((s) => !(RED_FLAG_SYMPTOM as readonly string[]).includes(s));

export type PreVisitAnswers = {
  [K in keyof PreVisitFormInput]-?: K extends "symptoms" ? PreVisitSymptom[] : K extends "seenBefore" ? boolean : string;
};

/** Two short steps, then sent. A red-flag symptom warns the moment it's picked, and keeps warning. */
export function PreVisitForm({
  initial,
  visitType,
  save,
}: {
  initial: PreVisitAnswers;
  visitType: VisitType;
  save: (answers: PreVisitFormInput) => Promise<FormResult>;
}) {
  const t = useTranslations("preVisit");
  const [answers, setAnswers] = useState(initial);
  const [step, setStep] = useState(0);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(0);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: "center" });
  }, [step]);

  const set = <K extends keyof PreVisitAnswers>(key: K, value: PreVisitAnswers[K]) =>
    setAnswers((a) => ({ ...a, [key]: value }));
  const flags = redFlagsIn(answers.symptoms);
  const steps = [t("stepReason"), t("stepHistory")];

  function goTo(next: number) {
    setError(null);
    setStep(next);
  }

  function next() {
    if (answers.symptoms.length === 0 && !answers.otherSymptoms.trim()) {
      setError(t("needSymptom"));
      return;
    }
    goTo(1);
  }

  function send() {
    setError(null);
    startSaving(async () => {
      try {
        const result = await save(answers);
        if (result.status === "error") setError(result.message);
        else setStep(2);
      } catch {
        setError(t("sendFailed"));
      }
    });
  }

  const wanted = search.trim().toLowerCase();
  const matching = (list: readonly PreVisitSymptom[]) =>
    list.filter((s) => !wanted || t(`symptoms.${s}`).toLowerCase().includes(wanted));
  const urgent = matching(RED_FLAG_SYMPTOM);
  const common = matching(COMMON_SYMPTOMS);

  const text = (key: "discuss" | "longTermConditions" | "medicines" | "allergies", max: number, hint?: string) => (
    <FormField label={t(`${key}Label`)} hint={hint}>
      <textarea
        name={key}
        rows={3}
        maxLength={max}
        value={answers[key]}
        onChange={(e) => set(key, e.target.value)}
        className={inputClasses}
      />
    </FormField>
  );

  const warning = (
    // Always there, so a screen reader announces the warning when it appears.
    <div role="alert" className={flags.length === 0 ? "" : step === 0 ? "mt-4" : "mb-5"}>
      {flags.length > 0 && <RedFlagWarning flags={flags} />}
    </div>
  );

  const chips = (label: string, symptoms: PreVisitSymptom[], pickedClasses: string) =>
    symptoms.length > 0 && (
      <fieldset className="mt-4">
        <legend className="mb-2 text-xs font-semibold text-text-muted">{label}</legend>
        <div className="flex flex-wrap gap-2">
          {symptoms.map((s) => {
            const picked = answers.symptoms.includes(s);
            return (
              <button
                key={s}
                type="button"
                aria-pressed={picked}
                data-symptom={s}
                onClick={() => {
                  setError(null);
                  set("symptoms", picked ? answers.symptoms.filter((x) => x !== s) : [...answers.symptoms, s]);
                }}
                className={`tap-target rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${
                  picked ? pickedClasses : "border-border bg-surface text-text hover:border-primary-500"
                }`}
              >
                {t(`symptoms.${s}`)}
              </button>
            );
          })}
        </div>
      </fieldset>
    );

  if (step === 2) {
    return (
      <>
        {warning}
        <Card padding="lg">
          <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-lg font-bold text-text outline-none">
            <CheckCircle2 aria-hidden className="size-5 text-success-fg" />
            {t("sentTitle")}
          </h2>
          <p className="mt-1 text-sm text-text-muted">{t("sentBody")}</p>
          <h3 className="mt-5 text-sm font-bold text-text">{t("tipsHeading")}</h3>
          <ul className="mt-2 list-disc space-y-1 ps-5 text-sm text-text">
            {visitType === "in_clinic" && <li>{t("tips.arriveEarly")}</li>}
            {(visitType === "video" || visitType === "audio") && <li>{t("tips.quietPlace")}</li>}
            <li>{t("tips.reports")}</li>
            <li>{t("tips.medicines")}</li>
          </ul>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/patient/appointments" className={primaryButton}>
              {t("done")}
            </Link>
            <button type="button" onClick={() => goTo(0)} className={plainButton}>
              {t("change")}
            </button>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      {step === 1 && warning}
      <Card padding="lg">
        <Stepper label={t("heading")} steps={steps} current={step} variant="bar" />
        <h2 ref={heading} tabIndex={-1} className="mb-4 mt-4 text-lg font-bold text-text outline-none">
          {steps[step]}
        </h2>

        {step === 0 ? (
          <div className="flex flex-col gap-5">
            <div>
              <label className="relative block">
                <span className="mb-1.5 block text-xs font-semibold text-text-label">{t("symptomsLabel")}</span>
                <Search aria-hidden className="absolute bottom-3.5 start-3 size-4 text-text-faint" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("searchPlaceholder")}
                  className={`${inputClasses} ps-9`}
                />
              </label>
              {urgent.length + common.length === 0 && <p className="mt-3 text-sm text-text-muted">{t("noMatch")}</p>}
              {chips(t("urgentSymptoms"), urgent, "border-danger-fg bg-danger-fg text-danger-bg")}
              {/* Right under the symptom that raised it, so it's on screen. */}
              {warning}
              {chips(t("commonSymptoms"), common, "border-primary-700 bg-primary-700 text-text-on-primary")}
            </div>
            <FormField label={t("otherLabel")} hint={t("otherHint")}>
              <input
                type="text"
                name="otherSymptoms"
                maxLength={300}
                value={answers.otherSymptoms}
                onChange={(e) => set("otherSymptoms", e.target.value)}
                className={inputClasses}
              />
            </FormField>
            <fieldset>
              <legend className="mb-1.5 text-xs font-semibold text-text-label">{t("seenBeforeLabel")}</legend>
              <div className="flex gap-4">
                {[true, false].map((value) => (
                  <label key={String(value)} className="tap-target flex cursor-pointer items-center gap-2 text-sm text-text">
                    <input
                      type="radio"
                      name="seenBefore"
                      checked={answers.seenBefore === value}
                      onChange={() => set("seenBefore", value)}
                      className="size-4 accent-primary-700"
                    />
                    {t(value ? "yes" : "no")}
                  </label>
                ))}
              </div>
            </fieldset>
            {text("discuss", 500)}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-text-muted">{t("historyHint")}</p>
            {text("longTermConditions", 500, t("longTermConditionsHint"))}
            {text("medicines", 1000, t("medicinesHint"))}
            {text("allergies", 500, t("allergiesHint"))}
          </div>
        )}

        <div role="status" className={error ? "mt-5" : ""}>
          {error && <Alert tone="danger" title={error} />}
        </div>
        <div className="mt-6 flex justify-between gap-3">
          {step === 1 ? (
            <button type="button" onClick={() => goTo(0)} disabled={saving} className={plainButton}>
              {t("back")}
            </button>
          ) : (
            <span />
          )}
          <button type="button" onClick={step === 0 ? next : send} disabled={saving} aria-busy={saving || undefined} className={primaryButton}>
            {saving && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
            {step === 0 ? t("next") : t("send")}
          </button>
        </div>
      </Card>
    </>
  );
}
