"use client";

import { CheckCircle2, CircleSlash, CreditCard, FlaskConical, Lock } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import type { SandboxWalletRequest } from "@/lib/api/sandbox-wallet";
import { formatFee } from "@/lib/format-fee";
import type { SandboxCardAnswer } from "@/app/[locale]/sandbox/card/[ref]/actions";

const input =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-base text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const label = "mb-1.5 block text-xs font-semibold text-text-label";
const button = "tap-target flex-1 rounded-lg px-4 py-3 text-base font-semibold transition disabled:opacity-50";

/**
 * Plays the card provider's hosted page: card details, then the bank's
 * one-time code (3-D Secure), then back to CareConnect. Nothing typed here
 * is kept; the API takes only the provider's test cards.
 */
export function SandboxCardPage({
  request,
  back,
  pay,
  cancel,
}: {
  request: SandboxWalletRequest | null;
  back: string;
  pay: (formData: FormData) => Promise<SandboxCardAnswer>;
  cancel: () => Promise<SandboxCardAnswer>;
}) {
  const t = useTranslations("sandboxCard");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState<"card" | "otp">("card");
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SandboxCardAnswer | null>(null);
  const status = outcome ?? request?.status ?? null;
  const done = status !== null && status !== "pending" && status !== "not_test_card" && status !== "bad_otp" && status !== "invalid";

  const submit = (formData: FormData) =>
    startTransition(async () => {
      const result = await pay(formData);
      if (result === "not_test_card" || result === "invalid") {
        setError(t(result === "invalid" ? "invalid" : "notTestCard"));
        setStep("card");
        return;
      }
      if (result === "bad_otp") {
        setError(t("badOtp"));
        return;
      }
      setError(null);
      setOutcome(result);
      router.refresh();
    });

  return (
    <div className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border bg-surface p-6 shadow-xl">
      <p className="flex items-start gap-2 rounded-lg bg-warning-bg px-3 py-2 text-xs text-warning-fg">
        <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("banner")}
      </p>
      <h1 className="flex items-center gap-2 text-lg font-bold text-text">
        <CreditCard aria-hidden className="size-5 text-primary-700" />
        {t("title")}
      </h1>

      {!request ? (
        <p role="status" className="rounded-lg bg-surface-muted px-3 py-6 text-center text-sm text-text-muted">
          {t("gone")}
        </p>
      ) : (
        <>
          <div className="rounded-xl bg-surface-muted px-4 py-4 text-center">
            <p className="text-sm text-text-muted">{t("paying", { merchant: request.clinicName })}</p>
            <p className="my-1 text-3xl font-bold text-text" data-testid="sandbox-card-amount">
              {formatFee(request.amount, locale)}
            </p>
          </div>

          {done ? (
            <>
              <p
                role="status"
                className={`flex items-center gap-2 rounded-lg px-3 py-3 text-sm font-semibold ${
                  status === "approved" ? "bg-success-bg text-success-fg" : "bg-surface-muted text-text"
                }`}
              >
                {status === "approved" ? (
                  <CheckCircle2 aria-hidden className="size-5 shrink-0" />
                ) : (
                  <CircleSlash aria-hidden className="size-5 shrink-0" />
                )}
                {t(`outcome.${status as "approved" | "declined" | "expired" | "cancelled" | "failed"}`)}
              </p>
              <Link
                href={back}
                className="tap-target rounded-lg bg-primary-700 px-4 py-3 text-center text-base font-semibold text-text-on-primary no-underline hover:bg-primary-800"
              >
                {t("back")}
              </Link>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                if (step === "card") {
                  setError(null);
                  setStep("otp");
                  return;
                }
                submit(data);
              }}
              className="flex flex-col gap-3"
            >
              <div className={step === "card" ? "flex flex-col gap-3" : "hidden"}>
                <div>
                  <label htmlFor="card-number" className={label}>
                    {t("number")}
                  </label>
                  <input
                    id="card-number"
                    name="number"
                    inputMode="numeric"
                    autoComplete="off"
                    dir="ltr"
                    required
                    placeholder="4242 4242 4242 4242"
                    aria-describedby="card-test-hint"
                    className={input}
                  />
                </div>
                <div className="flex gap-3">
                  <div className="flex-1">
                    <label htmlFor="card-expiry" className={label}>
                      {t("expiry")}
                    </label>
                    <input
                      id="card-expiry"
                      name="expiry"
                      autoComplete="off"
                      dir="ltr"
                      required
                      placeholder="MM/YY"
                      className={input}
                    />
                  </div>
                  <div className="w-28">
                    <label htmlFor="card-cvc" className={label}>
                      {t("cvc")}
                    </label>
                    <input
                      id="card-cvc"
                      name="cvc"
                      inputMode="numeric"
                      autoComplete="off"
                      dir="ltr"
                      required
                      maxLength={4}
                      className={input}
                    />
                  </div>
                </div>
                <p id="card-test-hint" className="text-xs text-text-muted">
                  {t("testCards")}
                </p>
              </div>

              {step === "otp" && (
                <div>
                  <p className="mb-3 flex items-start gap-2 text-sm text-text">
                    <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-primary-700" />
                    {t("otpIntro")}
                  </p>
                  <label htmlFor="card-otp" className={label}>
                    {t("otp")}
                  </label>
                  <input
                    id="card-otp"
                    name="otp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    dir="ltr"
                    required
                    maxLength={6}
                    aria-describedby="card-otp-hint"
                    className={`${input} text-center tracking-[0.4em]`}
                  />
                  <p id="card-otp-hint" className="mt-1 text-xs text-text-muted">
                    {t("otpHint")}
                  </p>
                </div>
              )}

              {error && (
                <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      setOutcome(await cancel());
                      router.refresh();
                    })
                  }
                  className={`${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`}
                >
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  disabled={pending}
                  className={`${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`}
                >
                  {step === "card" ? t("continue") : t("pay", { amount: formatFee(request.amount, locale) })}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
