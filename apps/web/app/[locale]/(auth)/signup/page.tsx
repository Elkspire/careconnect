"use client";

import { useState } from "react";
import { HeartPulse, LoaderCircle, MailCheck, Stethoscope, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { PASSWORD_MIN_LENGTH } from "@careconnect/validation";
import { Link } from "@/i18n/navigation";
import { createClient } from "@/lib/supabase/client";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";

type SignUpRole = "patient" | "practitioner";

/**
 * Creating an account: a patient or a practitioner (clinic staff are
 * invited by their clinic instead). Supabase emails a link to confirm the
 * address; it lands on /auth/confirm and then the app. The role chosen here
 * rides along on the account, so post-login knows where to send them.
 */
export default function SignUpPage() {
  const t = useTranslations("auth");
  const tOnboarding = useTranslations("onboarding");
  const [role, setRole] = useState<SignUpRole>("patient");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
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
    const normalized = email.trim().toLowerCase();
    const { data, error: signUpError } = await createClient().auth.signUp({
      email: normalized,
      password,
      options: { data: { signup_role: role } },
    });
    setPending(false);
    if (signUpError) {
      setError(signUpError.code === "weak_password" ? t("passwordTooShort", { min: PASSWORD_MIN_LENGTH }) : t("signUpFailed"));
      return;
    }
    if (data.session) {
      // Email confirmation is off (some local setups): straight in.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = `/post-login?roleHint=${role}`;
      return;
    }
    // Also what an email that already has an account sees: Supabase doesn't
    // say, so nobody can find out who has an account here.
    setSentTo(normalized);
  }

  const inputClasses =
    "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

  return (
    <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
        <div className="mb-6 text-center">
          {sentTo ? (
            <MailCheck aria-hidden className="mx-auto size-10 text-primary-600" />
          ) : (
            <HeartPulse aria-hidden className="mx-auto size-10 text-primary-600" />
          )}
        </div>
        {sentTo ? (
          <>
            <h1 className="text-center text-[22px] font-bold text-text">{t("checkEmailHeading")}</h1>
            <p className="mt-2 text-center text-sm text-text-muted">{t("checkEmailBody", { email: sentTo })}</p>
          </>
        ) : (
          <>
            <h1 className="text-center text-[22px] font-bold text-text">{t("signUpHeading")}</h1>
            <p className="mt-2 text-center text-[0.95rem] text-text-muted">{t("signUpSubtitle")}</p>

            <fieldset className="mt-6 grid grid-cols-2 gap-3">
              <legend className="sr-only">{t("accountType")}</legend>
              {(
                [
                  ["patient", UserRound, tOnboarding("patientOption")],
                  ["practitioner", Stethoscope, tOnboarding("practitionerOption")],
                ] as const
              ).map(([value, Icon, label]) => (
                <label
                  key={value}
                  className={`cursor-pointer rounded-xl border-2 p-4 text-center text-sm font-semibold transition ${
                    role === value ? "border-primary-600 bg-primary-50 text-primary-900" : "border-border text-text hover:border-primary-600"
                  }`}
                >
                  <input type="radio" name="role" value={value} checked={role === value} onChange={() => setRole(value)} className="sr-only" />
                  <Icon aria-hidden className="mx-auto mb-1 size-7 text-primary-600" />
                  {label}
                </label>
              ))}
            </fieldset>
            <p className="mt-2 text-xs text-text-muted">{t("staffAreInvited")}</p>

            {error && (
              <div className="mt-4">
                <Alert tone="danger" title={error} />
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4">
              <FormField label={t("emailLabel")}>
                <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("emailPlaceholder")} className={inputClasses} />
              </FormField>
              <FormField label={t("passwordLabel")} hint={t("passwordHint", { min: PASSWORD_MIN_LENGTH })}>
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
                  {t("createAccount")}
                </span>
              </button>
            </form>
          </>
        )}
        <p className="mt-5 text-center text-sm text-text-muted">
          {t("haveAccount")}{" "}
          <Link href="/login" className="font-semibold text-primary-700">
            {t("signIn")}
          </Link>
        </p>
      </div>
    </main>
  );
}
