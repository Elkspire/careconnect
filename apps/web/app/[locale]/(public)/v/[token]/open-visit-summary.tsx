"use client";

import { LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { VisitSummaryView } from "@/components/visit-summary-view";
import type { OpenedVisitSummary } from "@/lib/api/visit-summaries";

/** Asks which year the patient was born, if the practice knows, then shows the summary. */
export function OpenVisitSummary({
  initial,
  open,
}: {
  initial: OpenedVisitSummary;
  open: (birthYear: number) => Promise<OpenedVisitSummary>;
}) {
  const t = useTranslations("visitSummary");
  const [state, setState] = useState(initial);
  const [pending, startTransition] = useTransition();

  if (state.status === "open") return <VisitSummaryView summary={state.summary} />;
  if (state.status === "invalid") {
    return <Alert tone="danger" title={t("invalidHeading")} description={t("invalidBody")} />;
  }
  if (state.status === "locked") {
    return (
      <Alert tone="danger" title={t("lockedHeading")} description={t("lockedBody", { clinic: state.clinicName })} />
    );
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const year = Number(new FormData(event.currentTarget).get("year"));
    startTransition(async () => setState(await open(year)));
  };

  return (
    <Card padding="lg" className="mx-auto max-w-md">
      <h1 className="text-lg font-bold text-text rtl:leading-loose">{t("heading")}</h1>
      <p className="text-sm text-text-muted">{state.clinicName}</p>
      <form onSubmit={submit} className="mt-5 flex flex-col gap-4">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold text-text">{t("yearLabel")}</span>
          <input
            name="year"
            type="text"
            inputMode="numeric"
            required
            pattern="(19|20)[0-9]{2}"
            maxLength={4}
            autoComplete="off"
            placeholder="1985"
            title={t("yearHint")}
            dir="ltr"
            aria-describedby="year-hint"
            className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-lg tracking-widest text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600 rtl:text-right"
          />
          <span id="year-hint" className="mt-1.5 block text-xs text-text-muted">
            {t("yearWhy")}
          </span>
        </label>
        {state.status === "wrong_year" && (
          <p role="alert" className="text-sm font-medium text-danger-fg">
            {t("wrongYear", { count: state.attemptsLeft })}
          </p>
        )}
        <button
          type="submit"
          disabled={pending}
          className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-80"
        >
          {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
          {t("show")}
        </button>
      </form>
    </Card>
  );
}
