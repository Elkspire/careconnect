"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import type { FormResult } from "@/lib/form-result";
import { FormField } from "@/components/ui/form-field";
import { SubmitButton } from "@/components/ui/submit-button";

const input =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

type Saved = FormResult & { ntn: string; openingFloat: string };

/** The NTN printed on receipts, and the change the branch's drawer starts with. */
export function BillingDetailsForm({
  ntn,
  openingFloat,
  clinicName,
  action,
}: {
  ntn: string | null;
  openingFloat: number;
  clinicName: string;
  action: (prev: FormResult | null, formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("billing.settings");
  const [result, formAction] = useActionState(
    async (prev: Saved | null, formData: FormData): Promise<Saved> => ({
      ...(await action(prev, formData)),
      ntn: String(formData.get("ntn") ?? ""),
      openingFloat: String(formData.get("openingFloat") ?? ""),
    }),
    null,
  );
  // React resets the form after an action: keep what was refused, to fix.
  const refused = result?.status === "error" ? result : null;
  const shownNtn = refused?.ntn ?? ntn ?? "";
  const shownFloat = refused?.openingFloat ?? String(openingFloat);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("ntn")} hint={t("ntnHint")}>
          <input
            key={shownNtn}
            name="ntn"
            defaultValue={shownNtn}
            maxLength={20}
            autoComplete="off"
            placeholder="1234567-8"
            dir="ltr"
            className={input}
          />
        </FormField>
        <FormField label={t("openingFloat")} hint={t("openingFloatHint", { branch: clinicName })}>
          <input
            key={shownFloat}
            name="openingFloat"
            type="number"
            required
            min={0}
            step={1}
            inputMode="numeric"
            defaultValue={shownFloat}
            dir="ltr"
            className={input}
          />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
          {t("save")}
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
