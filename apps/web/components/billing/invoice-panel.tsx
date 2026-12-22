"use client";

import { Banknote, CreditCard, ExternalLink, Loader2, Send, ShieldCheck, Smartphone, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition, type ChangeEvent } from "react";
import { PATIENT_PAYER, PAYMENT_METHOD, type PaymentMethod } from "@careconnect/shared-types";
import type { FormResult } from "@/lib/form-result";
import type { BillableService, DiscountPreset, Invoice } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDay } from "@/lib/format-time";
import type { SettleActionResult } from "@/app/[locale]/(clinic)/billing-actions";
import { Badge } from "@/components/ui/badge";

export interface InvoiceActions {
  update: (formData: FormData) => Promise<FormResult>;
  addItem: (serviceId: string) => Promise<FormResult>;
  removeItem: (itemId: string) => Promise<FormResult>;
  settle: (formData: FormData) => Promise<SettleActionResult>;
  /** JazzCash / Easypaisa: a request to the patient's phone. */
  requestPayment: (formData: FormData) => Promise<FormResult>;
  cancelRequest: (requestId: string) => Promise<FormResult>;
}

/** How the desk can take what's due: the four ways to pay, the payer's bill, or the patient's app. */
type DeskMethod = PaymentMethod | "claim" | "app";

const METHOD_ICON = {
  cash: Banknote,
  jazzcash: Smartphone,
  easypaisa: Smartphone,
  card: CreditCard,
  claim: ShieldCheck,
  app: Send,
} as const;
const isWallet = (m: DeskMethod): m is "jazzcash" | "easypaisa" => m === "jazzcash" || m === "easypaisa";

/** mm:ss left until a request runs out, ticking. */
function useCountdown(until: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

const select =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const pillBase =
  "tap-target inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition disabled:opacity-50";
const pill = `${pillBase} border-border-strong bg-surface text-text hover:border-primary-500`;
const pillOn = `${pillBase} border-primary-700 bg-primary-700 text-text-on-primary`;
const label = "mb-1.5 block text-xs font-semibold text-text-label";

/**
 * One visit's invoice at the desk: its lines and the price list to add
 * from, the payer and a discount, the sums, and taking the payment.
 */
export function InvoicePanel({
  invoice,
  services,
  discounts,
  actions,
  onSettled,
  notice,
}: {
  invoice: Invoice;
  services: BillableService[];
  discounts: DiscountPreset[];
  actions: InvoiceActions;
  onSettled: (result: SettleActionResult) => void;
  /** How the last wallet request ended, if it didn't pay. */
  notice: string | null;
}) {
  const t = useTranslations("billing.desk");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<DeskMethod>("cash");
  const [cashIn, setCashIn] = useState("");

  const { totals, pendingRequest: waiting } = invoice;
  const due = totals.balance;
  const cash = Number(cashIn.replace(/\D/g, "")) || 0;
  const short = method === "cash" && due > 0 && cash < due;
  // Sent to the patient's app at the end of the visit: only the balance can be taken now.
  const sent = !invoice.open && invoice.sentToPatientAt !== null;
  const inAdvance = !sent && invoice.visitStage !== "billing";
  const payingInApp = invoice.payingInApp !== null;
  const locked = pending || waiting !== null || payingInApp || sent;
  const expiresIn = useCountdown(waiting?.expiresAt ?? null);
  // The payer's bill: a payer, and the doctor has finished. The patient's
  // app: the doctor has finished too.
  const methods: DeskMethod[] = sent
    ? [...PAYMENT_METHOD]
    : [
        ...PAYMENT_METHOD,
        ...(invoice.payer !== "self_pay" && !inAdvance ? (["claim"] as const) : []),
        ...(!inAdvance ? (["app"] as const) : []),
      ];
  const chosen: DeskMethod = methods.includes(method) ? method : "cash";
  const currentDiscount =
    discounts.find((d) => d.name === invoice.discountName && d.percent === invoice.discountPercent)?.id ?? "";

  const run = (change: () => Promise<FormResult>) =>
    startTransition(async () => {
      const result = await change();
      setError(result.status === "error" ? result.message : null);
    });
  const changeHead = (e: ChangeEvent<HTMLSelectElement>) => {
    // Read now: once the change is pending the selects are disabled, and
    // disabled fields aren't in a form's data.
    const formData = new FormData(e.currentTarget.form!);
    run(() => actions.update(formData));
  };
  const sendRequest = (formData: FormData) => run(() => actions.requestPayment(formData));
  const settle = (formData: FormData) =>
    startTransition(async () => {
      const result = await actions.settle(formData);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      setError(null);
      setCashIn("");
      onSettled(result);
    });

  const quickCash = [due, Math.ceil(due / 1000) * 1000, 5000].filter(
    (x, i, all) => x >= due && x > 0 && all.indexOf(x) === i,
  );
  const settleLabel =
    due === 0
      ? t("closeNothing")
      : chosen === "cash"
        ? t("completeCash", { amount: rs(due) })
        : chosen === "claim"
          ? t("billPayer", { payer: tPayer(invoice.payer), amount: rs(due) })
          : chosen === "app"
            ? t("sendToApp", { amount: rs(due) })
          : isWallet(chosen)
            ? t("sendRequest", { amount: rs(due) })
            : t("record", { amount: rs(due) });

  return (
    <section
      aria-labelledby="invoice-heading"
      aria-busy={pending}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-surface p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {invoice.token && (
            <span dir="ltr" className="font-mono text-xl font-bold text-primary-700">
              {invoice.token}
            </span>
          )}
          <div className="min-w-0">
            <h2 id="invoice-heading" dir="auto" className="text-base font-bold text-text rtl:text-right">
              {invoice.patientFullName}
            </h2>
            <p className="text-xs text-text-muted">
              <span dir="ltr">{invoice.patientMrn}</span> · <span dir="auto">{invoice.practitionerFullName}</span> ·{" "}
              {tPayer(invoice.payer)}
            </p>
          </div>
        </div>
        <Badge tone="orange">{t("invoiceNo", { number: billingNumber("INV", invoice.number) })}</Badge>
      </div>

      {inAdvance && <p className="rounded-md bg-info-bg px-3 py-2 text-sm text-info-fg">{t("advanceNote")}</p>}
      {sent && (
        <p className="rounded-md bg-info-bg px-3 py-2 text-sm text-info-fg">
          {t("sentNote", { date: formatClinicDay(invoice.sentToPatientAt!, locale) })}
        </p>
      )}

      <div className="overflow-hidden rounded-lg border border-border">
        <ul>
          {invoice.items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
              <span dir="auto" className="min-w-0 text-sm text-text rtl:text-right">
                {item.isVisitFee ? t("consultation", { doctor: item.description }) : item.description}
                {item.cover > 0 && (
                  <span className="ms-2 text-xs text-success-fg">
                    {t("coveredLine", { percent: item.coverPercent })}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <b className="text-sm font-semibold text-text">{rs(item.price)}</b>
                {item.isVisitFee ? (
                  <span aria-hidden className="inline-block size-9" />
                ) : (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => run(() => actions.removeItem(item.id))}
                    aria-label={t("remove", { item: item.description })}
                    className="tap-target grid size-9 place-items-center rounded-md text-text-muted hover:bg-surface-muted hover:text-danger-fg"
                  >
                    <X aria-hidden className="size-4" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
        <div className={sent ? "hidden" : "bg-surface-muted px-4 py-3"}>
          <p className={label}>{t("addService")}</p>
          {services.length === 0 ? (
            <p className="text-xs text-text-muted">{t("noServices")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {services.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={locked}
                  onClick={() => run(() => actions.addItem(s.id))}
                  className={pill}
                >
                  <span dir="auto">+ {s.name}</span> · {rs(s.price)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => e.preventDefault()}>
        <div>
          <label htmlFor="invoice-discount" className={label}>
            {t("discount")}
          </label>
          <select
            id="invoice-discount"
            name="discountPresetId"
            key={`d-${currentDiscount}`}
            defaultValue={currentDiscount}
            onChange={changeHead}
            disabled={locked}
            className={select}
          >
            <option value="">{t("noDiscount")}</option>
            {discounts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="invoice-payer" className={label}>
            {t("payer")}
          </label>
          <select
            id="invoice-payer"
            name="payer"
            key={`p-${invoice.payer}`}
            defaultValue={invoice.payer}
            onChange={changeHead}
            disabled={locked}
            className={select}
          >
            {PATIENT_PAYER.map((p) => (
              <option key={p} value={p}>
                {tPayer(p)}
              </option>
            ))}
          </select>
        </div>
      </form>

      <dl className="flex flex-col gap-1.5 rounded-lg bg-surface-muted p-4 text-sm">
        <div className="flex justify-between gap-3">
          <dt>{t("subtotal")}</dt>
          <dd className="font-semibold">{rs(totals.subtotal)}</dd>
        </div>
        {totals.cover > 0 && (
          <div className="flex justify-between gap-3 text-success-fg">
            <dt>{t("covers", { payer: tPayer(invoice.payer) })}</dt>
            <dd className="font-semibold">− {rs(totals.cover)}</dd>
          </div>
        )}
        {totals.discount > 0 && (
          <div className="flex justify-between gap-3 text-success-fg">
            <dt dir="auto">{invoice.discountName}</dt>
            <dd className="font-semibold">− {rs(totals.discount)}</dd>
          </div>
        )}
        {totals.paid > 0 && (
          <div className="flex justify-between gap-3 text-success-fg">
            <dt>{t("paidAlready")}</dt>
            <dd className="font-semibold">− {rs(totals.paid)}</dd>
          </div>
        )}
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-border pt-2">
          <dt className="text-base font-bold">{t("patientPays")}</dt>
          <dd className="text-2xl font-bold" data-testid="balance">
            {rs(due)}
          </dd>
        </div>
      </dl>

      {notice && !waiting && (
        <p role="status" className="rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">
          {notice}
        </p>
      )}

      {payingInApp && !waiting ? (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-primary-100 bg-primary-50 p-4 text-sm text-text">
          <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
          {t("payingInApp")}
        </p>
      ) : waiting ? (
        <div
          role="status"
          data-testid="wallet-waiting"
          className="flex flex-col gap-3 rounded-lg border border-primary-100 bg-primary-50 p-4"
        >
          <div className="flex items-center gap-2">
            <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
            <b className="text-base text-text">{t("waitingTitle")}</b>
            {expiresIn && <span className="ms-auto text-sm text-text-muted">{t("expiresIn", { time: expiresIn })}</span>}
          </div>
          <p className="text-sm text-text">
            {t("waiting", {
              amount: rs(waiting.amount),
              method: tMethod(waiting.method),
              mobile: waiting.mobile,
            })}
          </p>
          {waiting.sandboxRef && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <a
                href={`/${locale}/sandbox/wallet/${waiting.sandboxRef}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1 font-semibold text-primary-700 underline"
              >
                {t("openTestPhone")}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
              <span className="text-xs text-text-muted">{t("sandboxNote")}</span>
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              {error}
            </p>
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => actions.cancelRequest(waiting.id))}
            className="tap-target self-start rounded-lg border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text hover:bg-surface-muted disabled:opacity-50"
          >
            {t("cancelRequest")}
          </button>
        </div>
      ) : (
        <form action={due > 0 && isWallet(chosen) ? sendRequest : settle} className="flex flex-col gap-3">
          <input type="hidden" name="amount" value={due} />
          {due > 0 && (
            <>
              <fieldset>
                <legend className={label}>{t("method")}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {methods.map((m) => {
                    const Icon = METHOD_ICON[m];
                    return (
                      <label key={m} className="relative">
                        <input
                          type="radio"
                          name="paymentMethod"
                          value={m}
                          checked={chosen === m}
                          onChange={() => setMethod(m)}
                          className="peer sr-only"
                        />
                        <span
                          className={`${chosen === m ? pillOn : pill} cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600`}
                        >
                          <Icon aria-hidden className="size-4" />
                          {m === "claim"
                            ? t("billTo", { payer: tPayer(invoice.payer) })
                            : m === "app"
                              ? t("toApp")
                              : tMethod(m)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {chosen === "cash" && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-40 flex-1">
                    <label htmlFor="cash-received" className={label}>
                      {t("cashReceived")}
                    </label>
                    <input
                      id="cash-received"
                      name="cashReceived"
                      inputMode="numeric"
                      autoComplete="off"
                      dir="ltr"
                      placeholder={String(due)}
                      value={cashIn}
                      onChange={(e) => setCashIn(e.target.value)}
                      className={select}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {quickCash.map((x) => (
                      <button key={x} type="button" onClick={() => setCashIn(String(x))} className={pill}>
                        {rs(x)}
                      </button>
                    ))}
                  </div>
                  <div
                    aria-live="polite"
                    className={`min-w-36 flex-1 rounded-lg px-4 py-2 ${cash >= due ? "bg-success-bg" : "bg-surface-muted"}`}
                  >
                    <p className="text-xs text-text-muted">{t("change")}</p>
                    <b className="text-lg">{cash ? rs(Math.max(0, cash - due)) : "—"}</b>
                  </div>
                </div>
              )}

              {isWallet(chosen) && (
                <div>
                  <label htmlFor="wallet-mobile" className={label}>
                    {t("walletMobile", { method: tMethod(chosen) })}
                  </label>
                  <input
                    id="wallet-mobile"
                    name="mobile"
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    dir="ltr"
                    required
                    placeholder="0300 1234567"
                    aria-describedby="wallet-mobile-hint"
                    className={select}
                  />
                  <p id="wallet-mobile-hint" className="mt-1 text-xs text-text-muted">
                    {t("walletMobileHint")}
                  </p>
                </div>
              )}

              {chosen === "card" && (
                <div>
                  <label htmlFor="card-reference" className={label}>
                    {t("cardReference")}
                  </label>
                  <input
                    id="card-reference"
                    name="reference"
                    autoComplete="off"
                    dir="ltr"
                    maxLength={40}
                    aria-describedby="card-hint"
                    className={select}
                  />
                  <p id="card-hint" className="mt-1 text-xs text-text-muted">
                    {t("cardHint")}
                  </p>
                </div>
              )}

              {chosen === "claim" && (
                <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text">
                  {t("claimHint", { amount: rs(due), payer: tPayer(invoice.payer) })}
                </p>
              )}
              {chosen === "app" && (
                <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text">
                  {t("appHint", { amount: rs(due) })}
                </p>
              )}
            </>
          )}

          {error && (
            <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={pending || short}
            className="tap-target rounded-lg bg-primary-700 px-4 py-3 text-base font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:opacity-50"
          >
            {settleLabel}
          </button>
        </form>
      )}
    </section>
  );
}
