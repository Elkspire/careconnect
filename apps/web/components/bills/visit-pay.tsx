"use client";

import { CreditCard, ExternalLink, Loader2, Smartphone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import type { OnlinePaymentState, Prepayment } from "@/lib/api/bills";
import { formatFee } from "@/lib/format-fee";
import type { PayResult } from "@/app/[locale]/(patient)/patient/bills/actions";
import { localMobile, useCountdown } from "./bills-screen";

export interface VisitPayActions {
  pay: (input: { method: string; mobile?: string }) => Promise<PayResult>;
  status: (paymentId: string) => Promise<OnlinePaymentState | null>;
  cancel: (paymentId: string) => Promise<void>;
}

type Method = "jazzcash" | "easypaisa" | "card";
const METHODS: Method[] = ["jazzcash", "easypaisa", "card"];
const METHOD_ICON = { jazzcash: Smartphone, easypaisa: Smartphone, card: CreditCard } as const;
const POLL_MS = 3000;

const button =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50";
const primary = `${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`;
const secondary = `${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`;
const pillBase =
  "tap-target inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition";
const label = "mb-1.5 block text-xs font-semibold text-text-label";
const input =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * Paying for a visit as it's booked: JazzCash or Easypaisa (approved on the
 * patient's phone) or a card (on the provider's page). The slot is held
 * until the countdown ends; once the payment is approved the page reloads
 * and sends them on to their appointments.
 */
export function VisitPay({
  visit,
  defaultMobile,
  actions,
}: {
  visit: Prepayment;
  defaultMobile: string | null;
  actions: VisitPayActions;
}) {
  const t = useTranslations("patient.prepay");
  const tBills = useTranslations("patient.bills");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const resume = visit.payment?.status === "pending" ? visit.payment : null;
  const [waiting, setWaiting] = useState<OnlinePaymentState | null>(resume);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    // Back from the card page, or a reload after the phone said no.
    const last = visit.payment;
    if (!last || last.status === "pending" || last.status === "approved") return null;
    return last.status === "declined"
      ? tBills("declined", { reason: last.failureReason ?? "" })
      : last.status === "expired"
        ? tBills("expired")
        : last.status === "cancelled"
          ? null
          : tBills("failed", { reason: last.failureReason ?? "" });
  });
  const [method, setMethod] = useState<Method>("jazzcash");
  const [mobile, setMobile] = useState(localMobile(defaultMobile));

  // The hold may be stretched while a payment waits; the payment's own
  // expiry is what counts then.
  const heldIn = useCountdown(waiting?.expiresAt ?? visit.paymentDueAt);
  const lapsed = heldIn === "0:00";

  useEffect(() => {
    if (lapsed) router.refresh();
  }, [lapsed, router]);

  // Watch the phone's (or the card page's) answer.
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setInterval(async () => {
      const state = await actions.status(waiting.id);
      if (stopped || !state || state.status === "pending") return;
      stopped = true;
      clearInterval(timer);
      setWaiting(null);
      if (state.status !== "approved") {
        setError(
          state.status === "declined"
            ? tBills("declined", { reason: state.failureReason ?? "" })
            : state.status === "expired"
              ? tBills("expired")
              : state.status === "cancelled"
                ? null
                : tBills("failed", { reason: state.failureReason ?? "" }),
        );
      }
      // Approved: the page sees the visit booked and moves on.
      router.refresh();
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // tBills is stable for the page's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting?.id, actions, router]);

  const goToCard = (payment: OnlinePaymentState) => {
    setRedirecting(true);
    const target =
      payment.redirectUrl ??
      (payment.sandboxRef
        ? `/${locale}/sandbox/card/${payment.sandboxRef}?payment=${payment.id}&visit=${visit.id}`
        : null);
    if (target) window.location.assign(target);
  };

  const pay = () =>
    startTransition(async () => {
      setError(null);
      const result = await actions.pay({ method, ...(method === "card" ? {} : { mobile }) });
      if (result.status === "error") {
        setError(result.message);
        router.refresh();
        return;
      }
      if (method === "card") goToCard(result.payment);
      else setWaiting(result.payment);
    });

  const cancel = (payment: OnlinePaymentState) =>
    startTransition(async () => {
      await actions.cancel(payment.id);
      setWaiting(null);
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-4" aria-busy={pending}>
      <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-surface-muted p-3 text-sm">
        <span>{t("toPay")}</span>
        <b className="text-lg" data-testid="prepay-amount">
          {rs(visit.fee)}
        </b>
        {heldIn && (
          <span className="w-full text-xs text-warning-fg" role="timer" aria-live="off">
            {t("heldFor", { time: heldIn })}
          </span>
        )}
      </div>

      {waiting ? (
        <div role="status" className="flex flex-col gap-3 rounded-lg border border-primary-100 bg-primary-50 p-4">
          <div className="flex items-center gap-2">
            <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
            <b className="text-base text-text">{tBills("waitingTitle")}</b>
          </div>
          <p className="text-sm text-text">
            {waiting.method === "card"
              ? tBills("waitingCard", { amount: rs(waiting.amount) })
              : tBills("waitingWallet", { amount: rs(waiting.amount), method: tMethod(waiting.method) })}
          </p>
          {waiting.sandboxRef && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              {waiting.method === "card" ? (
                <button type="button" className="font-semibold text-primary-700 underline" onClick={() => goToCard(waiting)}>
                  {tBills("openCardPage")}
                </button>
              ) : (
                <a
                  href={`/${locale}/sandbox/wallet/${waiting.sandboxRef}`}
                  target="_blank"
                  rel="noopener"
                  className="inline-flex items-center gap-1 font-semibold text-primary-700 underline"
                >
                  {tBills("openTestPhone")}
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              )}
              <span className="text-xs text-text-muted">{tBills("sandboxNote")}</span>
            </p>
          )}
          <button type="button" disabled={pending} className={`${secondary} self-start`} onClick={() => cancel(waiting)}>
            {tBills("cancelPayment")}
          </button>
        </div>
      ) : redirecting ? (
        <p role="status" className="flex items-center gap-2 text-sm text-text">
          <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
          {tBills("toCardPage")}
        </p>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            pay();
          }}
        >
          <fieldset>
            <legend className={label}>{tBills("howToPay")}</legend>
            <div className="flex flex-wrap gap-1.5">
              {METHODS.map((m) => {
                const Icon = METHOD_ICON[m];
                return (
                  <label key={m} className="relative">
                    <input
                      type="radio"
                      name="method"
                      value={m}
                      checked={method === m}
                      onChange={() => {
                        setMethod(m);
                        setError(null);
                      }}
                      className="peer sr-only"
                    />
                    <span
                      className={`${pillBase} ${
                        method === m
                          ? "border-primary-700 bg-primary-700 text-text-on-primary"
                          : "border-border-strong bg-surface text-text hover:border-primary-500"
                      } peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600`}
                    >
                      <Icon aria-hidden className="size-4" />
                      {tMethod(m)}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {method !== "card" ? (
            <div>
              <label htmlFor="prepay-mobile" className={label}>
                {tBills("walletMobile", { method: tMethod(method) })}
              </label>
              <input
                id="prepay-mobile"
                name="mobile"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                dir="ltr"
                required
                placeholder="0300 1234567"
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                aria-describedby="prepay-mobile-hint"
                className={input}
              />
              <p id="prepay-mobile-hint" className="mt-1 text-xs text-text-muted">
                {tBills("walletHint", { method: tMethod(method) })}
              </p>
            </div>
          ) : (
            <p className="text-sm text-text-muted">{tBills("cardHint")}</p>
          )}
          <p className="text-xs text-text-muted">{t("refundNote")}</p>

          {error && (
            <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              {error}
            </p>
          )}
          <button type="submit" disabled={pending || lapsed} className={`${primary} py-3 text-base`}>
            {pending && <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />}
            {tBills("payBy", { amount: rs(visit.fee), method: tMethod(method) })}
          </button>
        </form>
      )}
    </div>
  );
}
