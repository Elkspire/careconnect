"use client";

import { LoaderCircle, PenLine, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import type { FormResult } from "@/lib/form-result";

/**
 * The owner's two answers to a waiting prescription. `decide` already knows
 * which lines were on screen, and refuses if they've changed since.
 */
export function CosignDecision({
  patientName,
  decide,
}: {
  patientName: string;
  decide: (decision: { cosign: true } | { returnReason: string }) => Promise<FormResult | void>;
}) {
  const t = useTranslations("clinic.cosign");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<FormResult | null>(null);

  return (
    <div>
      <div className="flex flex-wrap items-start gap-2">
        <button
          type="button"
          disabled={pending}
          aria-label={t("cosignLabel", { name: patientName })}
          onClick={() =>
            startTransition(async () => {
              setResult((await decide({ cosign: true })) ?? null);
            })
          }
          className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-80"
        >
          {pending ? (
            <LoaderCircle aria-hidden className="size-4 animate-spin" />
          ) : (
            <PenLine aria-hidden className="size-4" />
          )}
          {t("cosignButton")}
        </button>
        <Modal
          trigger={
            <>
              <Undo2 aria-hidden className="size-4 rtl:-scale-x-100" />
              {t("sendBack")}
            </>
          }
          title={t("sendBackTitle", { name: patientName })}
          description={t("sendBackBody")}
          formAction={(formData) => decide({ returnReason: String(formData.get("reason") ?? "") })}
          submitLabel={t("sendBack")}
        >
          <FormField label={t("reasonLabel")}>
            <textarea
              name="reason"
              required
              maxLength={500}
              rows={3}
              dir="auto"
              placeholder={t("reasonPlaceholder")}
              className="w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
            />
          </FormField>
        </Modal>
      </div>
      {result && (
        <p role="alert" className="mt-2 text-sm font-medium text-danger-fg">
          {result.message}
        </p>
      )}
    </div>
  );
}
