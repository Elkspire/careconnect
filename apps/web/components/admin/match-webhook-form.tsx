"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import type { FormResult } from "@/lib/form-result";
import { SubmitButton } from "@/components/ui/submit-button";

/** Puts an unmatched payment webhook on its payment, by our reference. */
export function MatchWebhookForm({
  eventId,
  action,
}: {
  eventId: string;
  action: (previous: FormResult | null, formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("admin.payments");
  const [result, formAction] = useActionState(action, null);
  const field = `match-${eventId}`;
  return (
    <form action={formAction} className="flex flex-col gap-1.5">
      <label htmlFor={field} className="text-xs font-semibold text-text-label">
        {t("matchLabel")}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={field}
          name="reference"
          required
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          placeholder="OP-1A2B3C4D5E6F7A8B"
          aria-describedby={`${field}-hint`}
          className="tap-target min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-3 py-1.5 font-mono text-sm uppercase text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
        />
        <SubmitButton className="tap-target rounded-md bg-primary-700 px-3 py-1.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
          {t("match")}
        </SubmitButton>
      </div>
      <p id={`${field}-hint`} className="text-xs text-text-muted">
        {t("matchHint")}
      </p>
      {result && (
        <p
          role={result.status === "error" ? "alert" : "status"}
          className={`text-sm font-medium ${result.status === "error" ? "text-danger-fg" : "text-success-fg"}`}
        >
          {result.message}
        </p>
      )}
    </form>
  );
}
