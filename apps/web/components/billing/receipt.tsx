"use client";

import { Mail, Printer } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Modal } from "@/components/ui/overlay";
import type { Invoice } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDay, formatClinicTime } from "@/lib/format-time";

const URDU_THANK_YOU = "شکریہ";
const BUTTON =
  "tap-target inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-semibold transition";

/**
 * The till slip for one payment (or, with no payment, the closed invoice):
 * the visit's lines, what the payer and the discount took off, what was
 * paid now and before. Printed on its own (print-slip).
 */
export function ReceiptSlip({
  invoice,
  paymentId,
}: {
  invoice: Invoice;
  paymentId: string | null;
}) {
  const t = useTranslations("billing.receipt");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const payment = invoice.payments.find((p) => p.id === paymentId) ?? null;
  const earlier = invoice.payments.filter((p) => p !== payment && p.receivedAt < (payment?.receivedAt ?? "~"));
  // A reprint: what was paid after this receipt.
  const later = payment ? invoice.payments.filter((p) => p !== payment && p.receivedAt > payment.receivedAt) : [];
  const refunded = invoice.refunds
    .filter((r) => !payment || r.paymentId === payment.id)
    .reduce((sum, r) => sum + r.amount, 0);
  const when = payment?.receivedAt ?? new Date().toISOString();
  const rs = (n: number) => formatFee(n, locale);
  // Cover, plus the patient's share if the desk billed it to the payer.
  const payerShare = invoice.totals.cover + invoice.billedToPayer;
  const row = "flex justify-between gap-3";
  const rule = <div className="my-2 border-t border-dashed border-border-strong" />;

  return (
    <div
      dir="ltr"
      className="print-slip mx-auto w-full max-w-72 rounded-md border border-dashed border-border-strong p-4 font-mono text-xs text-text"
    >
      <b dir="auto" className="block text-center text-sm uppercase tracking-wide">
        {invoice.issuer.name}
      </b>
      <p dir="auto" className="text-center">
        {invoice.issuer.address}
      </p>
      {invoice.issuer.ntn && <p className="text-center">{t("ntn", { ntn: invoice.issuer.ntn })}</p>}
      {rule}
      <p>
        {payment ? t("receiptNo", { number: billingNumber("RCP", payment.number) }) : null}
      </p>
      <p>{t("invoiceNo", { number: billingNumber("INV", invoice.number) })}</p>
      <p>
        {t("date", { day: formatClinicDay(when, locale), time: formatClinicTime(when, locale) })}
      </p>
      <p dir="auto">{t("patient", { name: invoice.patientFullName, mrn: invoice.patientMrn })}</p>
      <p dir="auto">{t("doctor", { name: invoice.practitionerFullName })}</p>
      {invoice.payer !== "self_pay" && <p>{t("payer", { payer: tPayer(invoice.payer) })}</p>}
      {rule}
      {invoice.items.map((item) => (
        <div key={item.id} className={row}>
          <span dir="auto">{item.isVisitFee ? t("consultation") : item.description}</span>
          <span>{rs(item.price)}</span>
        </div>
      ))}
      {(payerShare > 0 || invoice.totals.discount > 0) && (
        <>
          {rule}
          {payerShare > 0 && (
            <div className={row}>
              <span>{t("covered", { payer: tPayer(invoice.payer) })}</span>
              <span>− {rs(payerShare)}</span>
            </div>
          )}
          {invoice.totals.discount > 0 && (
            <div className={row}>
              <span dir="auto">{invoice.discountName}</span>
              <span>− {rs(invoice.totals.discount)}</span>
            </div>
          )}
        </>
      )}
      {earlier.length > 0 && (
        <div className={row}>
          <span>{t("paidBefore")}</span>
          <span>− {rs(earlier.reduce((sum, p) => sum + p.amount, 0))}</span>
        </div>
      )}
      {rule}
      <div className={`${row} font-bold`}>
        <span>
          {payment ? t("paidWith", { method: tMethod(payment.method).toUpperCase() }) : t("nothingToPay")}
        </span>
        <span>{rs(payment?.amount ?? 0)}</span>
      </div>
      {payment?.reference && <p>{t("reference", { reference: payment.reference })}</p>}
      {payment?.cashReceived != null && payment.cashReceived > payment.amount && (
        <div className={row}>
          <span>{t("change")}</span>
          <span>{rs(payment.cashReceived - payment.amount)}</span>
        </div>
      )}
      {later.length > 0 && (
        <div className={row}>
          <span>{t("paidLater")}</span>
          <span>{rs(later.reduce((sum, p) => sum + p.amount, 0))}</span>
        </div>
      )}
      {refunded > 0 && (
        <div className={`${row} font-bold`}>
          <span>{t("refunded")}</span>
          <span>− {rs(refunded)}</span>
        </div>
      )}
      {invoice.totals.balance > 0 && invoice.status !== "cancelled" && (
        <div className={row}>
          <span>{t("stillDue")}</span>
          <span>{rs(invoice.totals.balance)}</span>
        </div>
      )}
      {invoice.claim && (
        <p>
          {t("claim", { number: billingNumber("CLM", invoice.claim.number), payer: tPayer(invoice.claim.payer) })}
        </p>
      )}
      {rule}
      <p className="text-center">
        {t("thanks")}
        {locale !== "ur" && (
          <>
            {" · "}
            <span lang="ur">{URDU_THANK_YOU}</span>
          </>
        )}
      </p>
    </div>
  );
}

/** Emails the receipt to the patient, once. */
function SendReceipt({ send }: { send: () => Promise<FormResult> }) {
  const t = useTranslations("billing.receipt");
  const [sending, startSending] = useTransition();
  const [result, setResult] = useState<FormResult | null>(null);
  const sent = result?.status === "success";
  return (
    <>
      {result && (
        <p
          role={sent ? "status" : "alert"}
          className={`w-full text-end text-xs ${sent ? "text-success-fg" : "text-danger-fg"}`}
        >
          {result.message}
        </p>
      )}
      <button
        type="button"
        disabled={sending || sent}
        onClick={() => startSending(async () => setResult(await send()))}
        className={`${BUTTON} border border-border-strong bg-surface text-text hover:bg-surface-muted disabled:opacity-50`}
      >
        <Mail aria-hidden className="size-4" />
        {sent ? t("sent") : t("send")}
      </button>
    </>
  );
}

/** The receipt in a dialog, with Print and Send by email. */
export function ReceiptDialog({
  invoice,
  paymentId,
  send,
  onClose,
}: {
  invoice: Invoice | null;
  paymentId: string | null;
  send: (invoiceId: string, paymentId: string) => Promise<FormResult>;
  onClose: () => void;
}) {
  const t = useTranslations("billing.receipt");
  return (
    <Modal
      open={invoice !== null}
      onClose={onClose}
      title={paymentId ? t("title") : t("closedTitle")}
      description={invoice ? [invoice.token, invoice.patientFullName].filter(Boolean).join(" · ") : undefined}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {invoice && paymentId && <SendReceipt key={paymentId} send={() => send(invoice.id, paymentId)} />}
          <button
            type="button"
            onClick={() => window.print()}
            className={`${BUTTON} border border-border-strong bg-surface text-text hover:bg-surface-muted`}
          >
            <Printer aria-hidden className="size-4" />
            {t("print")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className={`${BUTTON} bg-primary-700 text-text-on-primary hover:bg-primary-800`}
          >
            {t("done")}
          </button>
        </div>
      }
    >
      {invoice && <ReceiptSlip invoice={invoice} paymentId={paymentId} />}
    </Modal>
  );
}
