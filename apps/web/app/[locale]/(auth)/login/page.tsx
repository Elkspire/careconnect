"use client";

import { useState } from "react";
import { HeartPulse, LoaderCircle, Stethoscope, UserCog, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { createClient } from "@/lib/supabase/client";
import { checkRoleEligibility, type LoginRole } from "@/lib/api/auth";
import { FormField } from "@/components/ui/form-field";
import { recordSignInAction } from "../actions";
import { Alert } from "@/components/ui/alert";

type Role = LoginRole;

/**
 * Sign-in: email and password. The role cards say which kind of account
 * this is (patient, practitioner, clinic staff), checked against the email
 * before signing in so the wrong card gets a clear message.
 */
export default function LoginPage() {
  const t = useTranslations("auth");
  const tOnboarding = useTranslations("onboarding");
  const searchParams = useSearchParams();
  const explicitNext = searchParams.get("next");
  // IdleSignOut sends staff here after 10 idle minutes.
  const signedOutIdle = searchParams.get("reason") === "idle";
  // /auth/confirm sends people here when an email's link no longer works.
  const linkExpired = searchParams.get("reason") === "link-expired";
  // The lock screen signs the session out after too many wrong PINs.
  const pinSignedOut = searchParams.get("reason") === "pin";

  const [role, setRole] = useState<Role | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [resent, setResent] = useState(false);
  const [pending, setPending] = useState(false);

  // Only a brand-new account (nothing decided yet) ever looks at this hint
  // — see post-login/page.tsx. An explicit deep-link `next` always wins.
  const effectiveNext = explicitNext ?? (role ? `/post-login?roleHint=${role}` : "/post-login");

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setUnconfirmed(false);
    setResent(false);
    const normalized = email.trim().toLowerCase();
    setPending(true);

    if (role) {
      const { ok, suggestedRole } = await checkRoleEligibility(normalized, role);
      if (!ok) {
        setPending(false);
        setError(
          suggestedRole === "patient"
            ? t("roleUsePatient")
            : suggestedRole === "practitioner"
              ? t("roleUseProvider")
              : suggestedRole === "staff"
                ? t("roleUseStaff")
                : t("roleNotInvitedStaff"),
        );
        return;
      }
    }

    const supabase = createClient();
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: normalized,
      password,
    });
    if (signInError) {
      setPending(false);
      if (signInError.code === "email_not_confirmed") {
        setUnconfirmed(true);
        setError(t("emailNotConfirmed"));
      } else {
        setError(t("invalidCredentials"));
      }
      return;
    }
    // On the clinics' audit trails (for staff); never holds up the sign-in.
    await recordSignInAction();
    // A hard navigation, not next-intl's client-side router.push: a soft
    // transition can replay a route segment Next.js prefetched *before*
    // sign-in (e.g. hovering "Book at this clinic" while logged out), which
    // serves the stale unauthenticated/redirect-to-login response instead of
    // re-running proxy.ts with the now-fresh session cookie. A full page
    // load guarantees the browser sends the real cookie jar and proxy.ts
    // re-evaluates from scratch.
    window.location.href = effectiveNext;
  }

  async function resendConfirmation() {
    await createClient().auth.resend({ type: "signup", email: email.trim().toLowerCase() });
    setResent(true);
  }

  const inputClasses =
    "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
  const primaryButtonClasses =
    "tap-target w-full rounded-md bg-primary-700 py-2.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-60";

  return (
    <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center px-4 py-10">
      {/* Matches the demo's .login-screen: a 16px-radius white card with a
          soft shadow, heartbeat mark, centred title/subtitle, then a
          two-column grid of role cards. */}
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-md sm:p-8">
        <div className="mb-6 text-center">
          <HeartPulse aria-hidden className="mx-auto size-10 text-primary-600" />
        </div>
        <h1 className="text-center text-[22px] font-bold text-text">{t("heading")}</h1>
        <p className="mt-2 text-center text-[0.95rem] text-text-muted">{t("subtitle")}</p>

        <div className="mt-7 grid grid-cols-2 gap-4">
          <RoleCard
            selected={role === "patient"}
            onClick={() => setRole(role === "patient" ? null : "patient")}
            icon={<UserRound aria-hidden className="mx-auto size-8 text-primary-600" />}
            title={tOnboarding("patientOption")}
            description={tOnboarding("patientOptionDesc")}
          />
          <RoleCard
            selected={role === "practitioner"}
            onClick={() => setRole(role === "practitioner" ? null : "practitioner")}
            icon={<Stethoscope aria-hidden className="mx-auto size-8 text-primary-600" />}
            title={tOnboarding("practitionerOption")}
            description={tOnboarding("practitionerOptionDesc")}
          />
          {/* Not in the demo (which only has patient/doctor) — kept as a
              full-width row under the pair so the demo's two-column grid
              stays intact instead of squeezing three cards into 420px. */}
          <RoleCard
            wide
            selected={role === "staff"}
            onClick={() => setRole(role === "staff" ? null : "staff")}
            icon={<UserCog aria-hidden className="size-7 shrink-0 text-primary-600" />}
            title={tOnboarding("staffOption")}
            description={tOnboarding("staffOptionDesc")}
          />
        </div>

        {signedOutIdle && !error && (
          <div className="mt-4">
            <Alert tone="info" title={t("signedOutIdle")} />
          </div>
        )}
        {pinSignedOut && !error && (
          <div className="mt-4">
            <Alert tone="warning" title={t("pinSignedOut")} />
          </div>
        )}
        {linkExpired && !error && (
          <div className="mt-4">
            <Alert tone="warning" title={t("linkExpired")} />
          </div>
        )}

        {error && (
          <div className="mt-4">
            <Alert
              tone="danger"
              title={error}
              description={
                unconfirmed &&
                (resent ? (
                  t("confirmationResent")
                ) : (
                  <button type="button" onClick={resendConfirmation} className="font-semibold underline">
                    {t("resendConfirmation")}
                  </button>
                ))
              }
            />
          </div>
        )}

        <form onSubmit={handleSignIn} className="mt-6 flex flex-col gap-4">
          <FormField label={t("emailLabel")}>
            <input
              type="email"
              name="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("emailPlaceholder")}
              className={inputClasses}
            />
          </FormField>
          <FormField label={t("passwordLabel")}>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClasses}
            />
          </FormField>
          <Link href="/forgot-password" className="-mt-2 self-end text-xs font-medium text-primary-700">
            {t("forgotPassword")}
          </Link>
          <button type="submit" disabled={pending} aria-busy={pending || undefined} className={primaryButtonClasses}>
            <span className="inline-flex items-center justify-center gap-2">
              {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
              {t("signIn")}
            </span>
          </button>
        </form>
        <p className="mt-5 text-center text-sm text-text-muted">
          {t("noAccount")}{" "}
          <Link href="/signup" className="font-semibold text-primary-700">
            {t("createAccount")}
          </Link>
        </p>
      </div>
    </main>
  );
}

function RoleCard({
  selected,
  onClick,
  icon,
  title,
  description,
  wide = false,
}: {
  selected: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  description: string;
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`rounded-xl border-2 p-5 transition ${
        wide ? "col-span-2 flex items-center gap-4 py-4 text-start" : "text-center"
      } ${
        selected
          ? "border-primary-600 bg-primary-100"
          : "border-border hover:border-primary-600 hover:bg-primary-100"
      }`}
    >
      {icon}
      <span className="block">
        <span className={`block text-base font-semibold text-text ${wide ? "" : "mt-2"}`}>
          {title}
        </span>
        <span className="mt-1 block text-xs text-text-muted">{description}</span>
      </span>
    </button>
  );
}
