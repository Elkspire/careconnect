"use client";

import { useState } from "react";
import { KeyRound, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { createClient } from "@/lib/supabase/client";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";

/**
 * "Forgot password": Supabase emails a reset link (it lands on
 * /auth/confirm, then /set-password). The page says the same whether or
 * not the email has an account, so it can't be used to find out who does.
 */
export default function ForgotPasswordPage() {
  const t = useTranslations("auth");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    await createClient().auth.resetPasswordForEmail(email.trim().toLowerCase());
    setPending(false);
    setSent(true);
  }

  return (
    <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
        <KeyRound aria-hidden className="mx-auto mb-6 size-10 text-primary-600" />
        <h1 className="text-center text-[22px] font-bold text-text">{t("forgotHeading")}</h1>
        {sent ? (
          <div className="mt-5">
            <Alert tone="success" title={t("resetSent", { email: email.trim().toLowerCase() })} />
          </div>
        ) : (
          <>
            <p className="mt-2 text-center text-sm text-text-muted">{t("forgotPrompt")}</p>
            <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
              <FormField label={t("emailLabel")}>
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("emailPlaceholder")}
                  className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
                />
              </FormField>
              <button
                type="submit"
                disabled={pending}
                className="tap-target w-full rounded-md bg-primary-700 py-2.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-60"
              >
                <span className="inline-flex items-center justify-center gap-2">
                  {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
                  {t("sendResetLink")}
                </span>
              </button>
            </form>
          </>
        )}
        <p className="mt-5 text-center text-sm">
          <Link href="/login" className="font-semibold text-primary-700">
            {t("backToSignIn")}
          </Link>
        </p>
      </div>
    </main>
  );
}
