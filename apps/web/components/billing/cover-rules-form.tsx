"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { PATIENT_PAYER, SERVICE_CATEGORY } from "@careconnect/shared-types";
import type { CoverRule } from "@/lib/api/billing";
import type { FormResult } from "@/lib/form-result";
import { SubmitButton } from "@/components/ui/submit-button";

const PAYERS = PATIENT_PAYER.filter((p) => p !== "self_pay");

/**
 * Every payer against every category: the share it pays, 0–100%. Blank
 * is not covered. Saved as a whole.
 */
export function CoverRulesForm({
  rules,
  action,
}: {
  rules: CoverRule[];
  action: (prev: FormResult | null, formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("billing.settings");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const tCategory = useTranslations("billing.categories");
  const [result, formAction] = useActionState(action, null);
  const percentOf = (payer: string, category: string) =>
    rules.find((r) => r.payer === payer && r.category === category)?.percent;

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-xl text-sm">
          <caption className="sr-only">{t("coverHeading")}</caption>
          <thead>
            <tr className="border-b border-border text-xs text-text-label">
              <th scope="col" className="py-2 pe-3 text-start font-semibold">
                {t("payerColumn")}
              </th>
              {SERVICE_CATEGORY.map((c) => (
                <th key={c} scope="col" className="px-1.5 py-2 text-start font-semibold">
                  {tCategory(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PAYERS.map((payer) => (
              <tr key={payer} className="border-b border-border last:border-0">
                <th scope="row" className="py-2 pe-3 text-start font-medium text-text">
                  {tPayer(payer)}
                </th>
                {SERVICE_CATEGORY.map((category) => (
                  <td key={category} className="px-1.5 py-1.5">
                    <span className="flex items-center gap-1">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        inputMode="numeric"
                        name={`cover.${payer}.${category}`}
                        defaultValue={percentOf(payer, category) ?? ""}
                        placeholder="0"
                        aria-label={t("coverCell", { payer: tPayer(payer), category: tCategory(category) })}
                        className="tap-target w-16 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
                      />
                      <span aria-hidden className="text-xs text-text-muted">
                        %
                      </span>
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-text-muted">{t("coverHint")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
          {t("coverSave")}
        </SubmitButton>
        {result && (
          <p
            role={result.status === "error" ? "alert" : "status"}
            className={`text-sm font-medium ${result.status === "error" ? "text-danger-fg" : "text-success-fg"}`}
          >
            {result.message}
          </p>
        )}
      </div>
    </form>
  );
}
