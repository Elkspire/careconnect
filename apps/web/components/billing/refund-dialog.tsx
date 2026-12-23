"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { PaymentMethod } from "@careconnect/shared-types";
import { Modal } from "@/components/ui/overlay";
import type { PaidTodayRow } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import type { FormResult } from "@/lib/form-result";

const label = "mb-1.5 block text-xs font-semibold text-text-label";
const field =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** What's left of a payment to give back; 0 while the visit is still to come or going on. */
export const refundable = (p: PaidTodayRow) =>
  p.status === "cancelled" || p.status === "completed" || p.status === "no_show" ? p.amount - p.refunded : 0;

/**
 * Giving back all or part of a payment. Paid at the desk, nothing moves by
 * itself: the desk hands over the cash, or reverses it on the card machine
 * or in the wallet. Paid in the app, it can go back the same way, whole,
 * through CareConnect's provider (or in cash).
 */
export function RefundDialog({
  payment,
  refund,
  onClose,
}: {
  payment: PaidTodayRow;
  refund: (invoiceId: string, paymentId: string, formData: FormData) => Promise<FormResult>;
  onClose: () => void;
}) {
  const t = useTranslations("billing.refund");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const left = refundable(payment);
  // Paid in the app, it goes back through the app whole, once; part of it
  // goes back in cash.
  const throughApp = payment.online && payment.refunded === 0;
  const methods: PaymentMethod[] =
    payment.method === "cash" || (payment.online && !throughApp) ? ["cash"] : [payment.method, "cash"];
  const [method, setMethod] = useState<PaymentMethod>(methods[0]!);
  const viaApp = payment.online && method !== "cash";

  return (
    <Modal
      open
      onClose={onClose}
      title={t("title", { name: payment.patientFullName })}
      description={t("paid", {
        amount: formatFee(payment.amount, locale),
        method: tMethod(payment.method),
        receipt: billingNumber("RCP", payment.receiptNumber),
      })}
      formAction={(formData) => refund(payment.invoiceId, payment.paymentId, formData)}
      submitLabel={t("submit")}
      submitTone="danger"
    >
      <div className="flex flex-col gap-4">
        <div>
          <label htmlFor="refund-amount" className={label}>
            {t("amount", { max: formatFee(left, locale) })}
          </label>
          <input
            id="refund-amount"
            name="amount"
            type="number"
            inputMode="numeric"
            min={1}
            max={left}
            step={1}
            required
            dir="ltr"
            defaultValue={left}
            // Back through the app: the whole payment.
            readOnly={viaApp}
            key={viaApp ? "whole" : "any"}
            className={`${field} read-only:bg-surface-muted`}
          />
        </div>
        <div>
          <label htmlFor="refund-method" className={label}>
            {t("method")}
          </label>
          <select
            id="refund-method"
            name="refundMethod"
            value={method}
            onChange={(e) => setMethod(e.target.value as PaymentMethod)}
            className={field}
          >
            {methods.map((m) => (
              <option key={m} value={m}>
                {payment.online && m !== "cash" ? t("backInApp", { method: tMethod(m) }) : tMethod(m)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-text-muted">
            {method === "cash"
              ? t("cashHint")
              : viaApp
                ? t("inAppHint", { method: tMethod(method) })
                : t("otherHint", { method: tMethod(method) })}
          </p>
        </div>
        {method !== "cash" && !viaApp && (
          <div>
            <label htmlFor="refund-reference" className={label}>
              {t("reference")}
            </label>
            <input id="refund-reference" name="reference" maxLength={40} dir="ltr" autoComplete="off" className={field} />
          </div>
        )}
        <div>
          <label htmlFor="refund-reason" className={label}>
            {t("reason")}
          </label>
          <input
            id="refund-reason"
            name="reason"
            required
            maxLength={200}
            dir="auto"
            placeholder={t("reasonPlaceholder")}
            className={field}
          />
        </div>
      </div>
    </Modal>
  );
}
