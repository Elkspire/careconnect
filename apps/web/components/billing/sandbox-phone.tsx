"use client";

import { CheckCircle2, CircleSlash, FlaskConical, Smartphone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import type { SandboxWalletRequest } from "@/lib/api/sandbox-wallet";
import { formatFee } from "@/lib/format-fee";
import type { SandboxAnswer } from "@/app/[locale]/sandbox/wallet/[ref]/actions";

/** How often the phone looks for the desk cancelling, or the request running out. */
const REFRESH_MS = 5000;

const button =
  "tap-target flex-1 rounded-lg px-4 py-3 text-base font-semibold transition disabled:opacity-50";

/**
 * A phone-sized card playing the patient's wallet app: who's asking, how
 * much, an MPIN to approve, or decline. Once the request has expired or
 * been cancelled it can still be approved, to try a wallet's answer that
 * arrives late.
 */
export function SandboxPhone({
  request,
  approve,
  decline,
}: {
  request: SandboxWalletRequest | null;
  approve: (formData: FormData) => Promise<SandboxAnswer>;
  decline: () => Promise<SandboxAnswer>;
}) {
  const t = useTranslations("sandboxWallet");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const waiting = request?.status === "pending";

  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const refresh = setInterval(() => router.refresh(), REFRESH_MS);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, [waiting, router]);

  const answer = (send: () => Promise<SandboxAnswer>) =>
    startTransition(async () => {
      const result = await send();
      setError(result === "bad_mpin" ? t("badMpin") : null);
      router.refresh();
    });

  const left = request ? Math.max(0, Math.round((Date.parse(request.expiresAt) - now) / 1000)) : 0;

  return (
    <div className="flex w-full max-w-sm flex-col gap-4 rounded-[2rem] border-8 border-text bg-surface p-5 shadow-xl">
      <p className="flex items-start gap-2 rounded-lg bg-warning-bg px-3 py-2 text-xs text-warning-fg">
        <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("banner")}
      </p>
      <h1 className="flex items-center gap-2 text-lg font-bold text-text">
        <Smartphone aria-hidden className="size-5 text-primary-700" />
        {request ? tMethod(request.method) : t("title")}
      </h1>

      {!request ? (
        <p role="status" className="rounded-lg bg-surface-muted px-3 py-6 text-center text-sm text-text-muted">
          {t("gone")}
        </p>
      ) : (
        <>
          <div className="rounded-xl bg-surface-muted px-4 py-5 text-center">
            <p dir="auto" className="text-sm text-text-muted">
              {t("asking", { clinic: request.clinicName })}
            </p>
            <p className="my-1 text-3xl font-bold text-text" data-testid="sandbox-amount">
              {formatFee(request.amount, locale)}
            </p>
            <p className="text-xs text-text-muted">
              {t("account", { method: tMethod(request.method), mobile: request.mobile ?? "" })}
            </p>
          </div>

          {waiting ? (
            <form action={(formData) => answer(() => approve(formData))} className="flex flex-col gap-3">
              <p className="text-center text-xs text-text-muted">
                {t("expiresIn", { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` })}
              </p>
              <div>
                <label htmlFor="mpin" className="mb-1.5 block text-xs font-semibold text-text-label">
                  {t("mpin")}
                </label>
                <input
                  id="mpin"
                  name="mpin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  dir="ltr"
                  maxLength={5}
                  required
                  aria-describedby="mpin-hint"
                  className="tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-center text-lg tracking-[0.5em] text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
                />
                <p id="mpin-hint" className="mt-1 text-xs text-text-muted">
                  {t("mpinHint")}
                </p>
              </div>
              {error && (
                <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => answer(decline)}
                  className={`${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`}
                >
                  {t("decline")}
                </button>
                <button
                  type="submit"
                  disabled={pending}
                  className={`${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`}
                >
                  {t("approve")}
                </button>
              </div>
            </form>
          ) : (
            <p
              role="status"
              className={`flex items-center gap-2 rounded-lg px-3 py-3 text-sm font-semibold ${
                request.status === "approved" ? "bg-success-bg text-success-fg" : "bg-surface-muted text-text"
              }`}
            >
              {request.status === "approved" ? (
                <CheckCircle2 aria-hidden className="size-5 shrink-0" />
              ) : (
                <CircleSlash aria-hidden className="size-5 shrink-0" />
              )}
              {t(`outcome.${request.status}`)}
            </p>
          )}
          {(request.status === "expired" || request.status === "cancelled") && (
            <form action={(formData) => answer(() => approve(formData))} className="flex flex-col gap-1.5">
              <input type="hidden" name="mpin" value="1234" />
              <button
                type="submit"
                disabled={pending}
                className={`${button} border border-dashed border-warning-fg/50 bg-warning-bg text-sm text-warning-fg`}
              >
                {t("approveLate")}
              </button>
              <p className="text-xs text-text-muted">{t("approveLateHint")}</p>
            </form>
          )}
        </>
      )}
    </div>
  );
}
