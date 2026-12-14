"use client";

import { Banknote, CreditCard, Smartphone, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition, type ChangeEvent } from "react";
import { PATIENT_PAYER, PAYMENT_METHOD, type PaymentMethod } from "@careconnect/shared-types";
import type { FormResult } from "@/lib/form-result";
import type { BillableService, DiscountPreset, Invoice } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import type { SettleActionResult } from "@/app/[locale]/(clinic)/billing-actions";
import { Badge } from "@/components/ui/badge";

export interface InvoiceActions {
  update: (formData: FormData) => Promise<FormResult>;
  addItem: (serviceId: string) => Promise<FormResult>;
  removeItem: (itemId: string) => Promise<FormResult>;
  settle: (formData: FormData) => Promise<SettleActionResult>;
}

const METHOD_ICON = { cash: Banknote, jazzcash: Smartphone, easypaisa: Smartphone, card: CreditCard } as const;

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
}: {
  invoice: Invoice;
  services: BillableService[];
  discounts: DiscountPreset[];
  actions: InvoiceActions;
  onSettled: (result: SettleActionResult) => void;
}) {
  const t = useTranslations("billing.desk");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [cashIn, setCashIn] = useState("");

  const { totals } = invoice;
  const due = totals.balance;
  const cash = Number(cashIn.replace(/\D/g, "")) || 0;
  const short = method === "cash" && due > 0 && cash < due;
  const inAdvance = invoice.visitStage !== "billing";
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
      : method === "cash"
        ? t("completeCash", { amount: rs(due) })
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
                    disabled={pending}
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
        <div className="bg-surface-muted px-4 py-3">
          <p className={label}>{t("addService")}</p>
          {services.length === 0 ? (
            <p className="text-xs text-text-muted">{t("noServices")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {services.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={pending}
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
            disabled={pending}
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
            disabled={pending}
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

      <form action={settle} className="flex flex-col gap-3">
        <input type="hidden" name="amount" value={due} />
        {due > 0 && (
          <>
            <fieldset>
              <legend className={label}>{t("method")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {PAYMENT_METHOD.map((m) => {
                  const Icon = METHOD_ICON[m];
                  return (
                    <label key={m} className="relative">
                      <input
                        type="radio"
                        name="paymentMethod"
                        value={m}
                        checked={method === m}
                        onChange={() => setMethod(m)}
                        className="peer sr-only"
                      />
                      <span
                        className={`${method === m ? pillOn : pill} cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600`}
                      >
                        <Icon aria-hidden className="size-4" />
                        {tMethod(m)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {method === "cash" ? (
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
            ) : (
              <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text">
                {method === "card" ? t("cardHint") : t("walletHint", { method: tMethod(method), amount: rs(due) })}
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
    </section>
  );
}
