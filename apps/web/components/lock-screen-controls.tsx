"use client";

import { useState } from "react";
import { LoaderCircle, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { lockScreenAction, setPinAction } from "@/app/[locale]/lock/actions";
import { Modal } from "@/components/ui/overlay";
import { FormField } from "@/components/ui/form-field";

const pinInput =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-center text-lg tracking-[0.6em] text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * The front desk header's Lock (the plan's lock screen) and setting the
 * 4-digit PIN it unlocks with. Without a PIN there's nothing to unlock
 * with, so the first step is choosing one.
 */
export function LockScreenControls({ hasPin, locale }: { hasPin: boolean; locale: string }) {
  const t = useTranslations("lock");
  const pathname = usePathname();
  const search = useSearchParams();
  const [pending, setPending] = useState(false);

  async function lockNow() {
    setPending(true);
    await lockScreenAction();
    const here = `${pathname}${search.size ? `?${search}` : ""}`;
    // A full load, so nothing from the unlocked page stays on screen.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/lock?next=${encodeURIComponent(here)}`);
  }

  return (
    <div className="flex items-center gap-2">
      {hasPin && (
        <button
          type="button"
          onClick={lockNow}
          disabled={pending}
          className="tap-target inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold text-text transition hover:border-primary-500 disabled:opacity-60"
        >
          {pending ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : <Lock aria-hidden className="size-4" />}
          {t("lock")}
        </button>
      )}
      <Modal
        trigger={hasPin ? t("changePin") : t("setPin")}
        triggerVariant={hasPin ? "link" : "secondary"}
        title={hasPin ? t("changePin") : t("setPin")}
        description={t("setPinPrompt")}
        formAction={setPinAction.bind(null, locale)}
        submitLabel={t("savePin")}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t("newPin")}>
            <input name="pin" type="password" inputMode="numeric" pattern="\d{4}" maxLength={4} required autoComplete="off" className={pinInput} />
          </FormField>
          <FormField label={t("confirmPin")}>
            <input name="confirm" type="password" inputMode="numeric" pattern="\d{4}" maxLength={4} required autoComplete="off" className={pinInput} />
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
