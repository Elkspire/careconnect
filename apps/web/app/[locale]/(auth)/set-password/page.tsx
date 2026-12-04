"use client";

import { useState } from "react";
import { KeyRound, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@careconnect/validation";
import { createClient } from "@/lib/supabase/client";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";

/**
 * Choosing a password: after a clinic's invite (staff, or a patient the
 * front desk added) or a reset link. The email's link signed them in on
 * /auth/confirm, so this only sets the new password, then carries on.
 */
export default function SetPasswordPage() {
  const t = useTranslations("auth");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(t("passwordTooShort", { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    if (password !== confirm) {
      setError(t("passwordsDontMatch"));
      return;
    }
    setPending(true);
    const { error: updateError } = await createClient().auth.updateUser({ password });
    if (updateError) {
      setPending(false);
      setError(updateError.code === "same_password" ? t("samePassword") : t("setPasswordFailed"));
      return;
    }
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/post-login";
  }

  const inputClasses =
    "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

  return (
    <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
        <KeyRound aria-hidden className="mx-auto mb-6 size-10 text-primary-600" />
        <h1 className="text-center text-[22px] font-bold text-text">{t("setPasswordHeading")}</h1>
        <p className="mt-2 text-center text-sm text-text-muted">{t("setPasswordPrompt")}</p>
        {error && (
          <div className="mt-4">
            <Alert tone="danger" title={error} />
          </div>
        )}
        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          <FormField label={t("newPasswordLabel")} hint={t("passwordHint", { min: PASSWORD_MIN_LENGTH })}>
            <input type="password" autoComplete="new-password" required minLength={PASSWORD_MIN_LENGTH} value={password} onChange={(e) => setPassword(e.target.value)} className={inputClasses} />
          </FormField>
          <FormField label={t("confirmPasswordLabel")}>
            <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputClasses} />
          </FormField>
          <button
            type="submit"
            disabled={pending}
            className="tap-target w-full rounded-md bg-primary-700 py-2.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-60"
          >
            <span className="inline-flex items-center justify-center gap-2">
              {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
              {t("savePassword")}
            </span>
          </button>
        </form>
      </div>
    </main>
  );
}
