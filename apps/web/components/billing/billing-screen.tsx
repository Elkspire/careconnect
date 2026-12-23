"use client";

import { Printer, Receipt, Undo2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import type {
  BillableService,
  BillingDesk,
  DiscountPreset,
  Invoice,
  PaidTodayRow,
  PaymentRequestState,
} from "@/lib/api/billing";
import type { FormResult } from "@/lib/form-result";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDay } from "@/lib/format-time";
import type { SettleActionResult } from "@/app/[locale]/(clinic)/billing-actions";
import { Badge } from "@/components/ui/badge";
import { InvoicePanel, type InvoiceActions } from "./invoice-panel";
import { ReceiptDialog } from "./receipt";
import { RefundDialog, refundable } from "./refund-dialog";

const card = "flex flex-col gap-2 rounded-xl border border-border bg-surface p-4";
/** How often the desk asks after a wallet request. Realtime usually beats it. */
const POLL_MS = 2500;

/**
 * The front desk's Billing screen: who to collect from, today's payments
 * (each receipt can be printed again), and the selected visit's invoice.
 */
export function BillingScreen({
  desk,
  selectedId,
  invoice,
  services,
  discounts,
  basePath,
  actions,
  loadInvoice,
  checkRequest,
  sendReceipt,
  refund,
}: {
  desk: BillingDesk;
  selectedId: string | null;
  invoice: Invoice | null;
  services: BillableService[];
  discounts: DiscountPreset[];
  basePath: string;
  actions: InvoiceActions | null;
  loadInvoice: (invoiceId: string) => Promise<Invoice | null>;
  checkRequest: (requestId: string) => Promise<PaymentRequestState | null>;
  sendReceipt: (invoiceId: string, paymentId: string) => Promise<FormResult>;
  /** Null without the Refunds permission (issueRefunds): no refund buttons. */
  refund: ((invoiceId: string, paymentId: string, formData: FormData) => Promise<FormResult>) | null;
}) {
  const t = useTranslations("billing.desk");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [receipt, setReceipt] = useState<{ invoice: Invoice; paymentId: string | null } | null>(null);
  const [refunding, setRefunding] = useState<PaidTodayRow | null>(null);
  const [loading, startLoading] = useTransition();
  const router = useRouter();

  // A wallet request on the open invoice: watch it until the patient answers.
  // Kept after the invoice moves on (paid at billing, the visit ends and the
  // next patient's invoice opens), so the receipt still shows.
  const [watched, setWatched] = useState<{ id: string; invoiceId: string } | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ invoiceId: string; message: string } | null>(null);
  const sent = invoice?.pendingRequest;
  // (Until the refresh lands, the invoice can still show one that's over.)
  if (sent && watched?.id !== sent.id && finished !== sent.id) {
    setWatched({ id: sent.id, invoiceId: invoice.id });
    setNotice(null);
  }
  useEffect(() => {
    if (!watched) return;
    let stopped = false;
    const timer = setInterval(async () => {
      const state = await checkRequest(watched.id);
      if (stopped || state?.status === "pending") return;
      stopped = true;
      clearInterval(timer);
      setWatched(null);
      setFinished(watched.id);
      if (state?.status === "approved") {
        const paid = await loadInvoice(watched.invoiceId);
        if (paid) setReceipt({ invoice: paid, paymentId: state.paymentId });
      } else if (state && state.status !== "cancelled") {
        const message =
          state.status === "declined"
            ? t("requestDeclined", { reason: state.failureReason ?? "" })
            : state.status === "expired"
              ? t("requestExpired")
              : t("requestFailed", { reason: state.failureReason ?? "" });
        setNotice({ invoiceId: watched.invoiceId, message });
      }
      router.refresh();
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [watched, checkRequest, loadInvoice, router, t]);

  const showSettled = (result: SettleActionResult) => {
    if (result.invoice && !result.sentToPatient) {
      setReceipt({ invoice: result.invoice, paymentId: result.paymentId ?? null });
    }
  };
  const reprint = (invoiceId: string, paymentId: string) =>
    startLoading(async () => {
      const found = await loadInvoice(invoiceId);
      if (found) setReceipt({ invoice: found, paymentId });
    });

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <aside className="flex min-w-0 flex-col gap-4">
        <section aria-labelledby="to-collect" className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 id="to-collect" className="text-base font-bold text-text">
              {t("toCollect")}
            </h2>
            <Badge tone={desk.toCollect.length ? "orange" : "gray"}>{desk.toCollect.length}</Badge>
          </div>
          {desk.toCollect.length === 0 ? (
            <p className="rounded-lg bg-surface-muted px-3 py-5 text-center text-sm text-text-muted">
              {t("nobody")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {desk.toCollect.map((v) => {
                const on = v.appointmentId === selectedId;
                return (
                  <li key={v.appointmentId}>
                    <Link
                      href={`${basePath}?visit=${v.appointmentId}`}
                      aria-current={on ? "true" : undefined}
                      className={`tap-target flex items-center gap-3 rounded-lg border px-3 py-2.5 no-underline transition ${
                        on ? "border-primary-700 bg-primary-50" : "border-border bg-surface hover:bg-surface-muted"
                      }`}
                    >
                      <span dir="ltr" className="w-16 shrink-0 font-mono text-sm font-bold text-primary-700">
                        {v.token ?? "—"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <b dir="auto" className="block truncate text-sm text-text rtl:text-right">
                          {v.patientFullName}
                        </b>
                        <span dir="auto" className="block truncate text-xs text-text-muted rtl:text-right">
                          {v.practitionerFullName}
                          {v.visitStage !== "billing" && ` · ${t("advance")}`}
                        </span>
                      </span>
                      <b className="shrink-0 text-sm text-text">{rs(v.totals.balance)}</b>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {desk.inApp.length > 0 && (
          <section aria-labelledby="in-app" className={card}>
            <div className="flex items-center justify-between gap-2">
              <h2 id="in-app" className="text-base font-bold text-text">
                {t("inApp")}
              </h2>
              <Badge tone="blue">{desk.inApp.length}</Badge>
            </div>
            <p className="text-xs text-text-muted">{t("inAppHint")}</p>
            <ul className="flex flex-col gap-2">
              {desk.inApp.map((v) => {
                const on = v.appointmentId === selectedId;
                return (
                  <li key={v.invoiceId}>
                    <Link
                      href={`${basePath}?visit=${v.appointmentId}`}
                      aria-current={on ? "true" : undefined}
                      className={`tap-target flex items-center gap-3 rounded-lg border px-3 py-2.5 no-underline transition ${
                        on ? "border-primary-700 bg-primary-50" : "border-border bg-surface hover:bg-surface-muted"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <b dir="auto" className="block truncate text-sm text-text rtl:text-right">
                          {v.patientFullName}
                        </b>
                        <span className="block truncate text-xs text-text-muted">
                          {t("sentOn", { date: formatClinicDay(v.sentToPatientAt, locale) })}
                        </span>
                      </span>
                      <b className="shrink-0 text-sm text-text">{rs(v.totals.balance)}</b>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {desk.toRefund.length > 0 && (
          <section aria-labelledby="to-refund" className={card}>
            <div className="flex items-center justify-between gap-2">
              <h2 id="to-refund" className="text-base font-bold text-text">
                {t("toRefund")}
              </h2>
              <Badge tone="orange">{desk.toRefund.length}</Badge>
            </div>
            <p className="text-xs text-text-muted">{refund ? t("toRefundHint") : t("refundNeedsPermission")}</p>
            <ul>
              {desk.toRefund.map((p) => (
                <li key={p.paymentId} className="flex items-center gap-2 border-b border-border py-1.5 last:border-0">
                  <span className="min-w-0 flex-1">
                    <b dir="auto" className="block truncate text-sm rtl:text-right">
                      {p.patientFullName}
                    </b>
                    <span className="block text-xs text-text-muted">{formatClinicDay(p.receivedAt, locale)}</span>
                  </span>
                  <b className="shrink-0 text-sm">{rs(refundable(p))}</b>
                  {refund && (
                    <RefundButton
                      payment={p}
                      // Paid in the app, it can go back that way on a closed day.
                      disabled={desk.dayClosed && !p.online}
                      onClick={() => setRefunding(p)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="paid-today" className={card} aria-busy={loading}>
          <div className="flex items-center justify-between gap-2">
            <h2 id="paid-today" className="text-base font-bold text-text">
              {t("paidToday")}
            </h2>
            <span className="text-xs text-text-muted">{desk.paidToday.length}</span>
          </div>
          {desk.paidToday.length === 0 ? (
            <p className="text-sm text-text-muted">{t("noneYet")}</p>
          ) : (
            <ul>
              {desk.paidToday.map((p) => (
                <li key={p.paymentId} className="flex items-center gap-2 border-b border-border py-1.5 last:border-0">
                  <span dir="ltr" className="w-14 shrink-0 font-mono text-xs font-bold">
                    {p.token ?? "—"}
                  </span>
                  <span dir="auto" className="min-w-0 flex-1 truncate text-sm rtl:text-right">
                    {p.patientFullName}
                  </span>
                  <Badge tone={p.online ? "teal" : "gray"}>
                    {tMethod(p.method)}
                    {p.online ? ` · ${t("inAppShort")}` : ""}
                  </Badge>
                  <span className="shrink-0 text-end text-sm">
                    <b className="block">{rs(p.amount)}</b>
                    {p.refunded > 0 && (
                      <span className="block text-xs text-danger-fg">{t("refunded", { amount: rs(p.refunded) })}</span>
                    )}
                  </span>
                  {/* One that's cancelled is under To refund. */}
                  {refund && p.status === "completed" && refundable(p) > 0 && (
                    <RefundButton payment={p} disabled={desk.dayClosed && !p.online} onClick={() => setRefunding(p)} />
                  )}
                  <button
                    type="button"
                    onClick={() => reprint(p.invoiceId, p.paymentId)}
                    aria-label={t("reprint", { name: p.patientFullName })}
                    className="tap-target grid size-9 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-muted hover:text-text"
                  >
                    <Printer aria-hidden className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>

      {invoice && actions ? (
        <InvoicePanel
          key={invoice.id}
          invoice={invoice}
          services={services}
          discounts={discounts}
          actions={actions}
          onSettled={showSettled}
          notice={notice?.invoiceId === invoice.id ? notice.message : null}
        />
      ) : (
        <section className="flex flex-col items-center gap-2 rounded-xl border border-border bg-surface px-6 py-12 text-center">
          <Receipt aria-hidden className="size-8 text-text-faint" />
          <p className="text-sm text-text-muted">{t("pick")}</p>
        </section>
      )}

      <ReceiptDialog
        invoice={receipt?.invoice ?? null}
        paymentId={receipt?.paymentId ?? null}
        send={sendReceipt}
        onClose={() => setReceipt(null)}
      />
      {refunding && refund && (
        <RefundDialog
          key={refunding.paymentId}
          payment={refunding}
          refund={refund}
          onClose={() => setRefunding(null)}
        />
      )}
    </div>
  );
}

function RefundButton({
  payment,
  disabled,
  onClick,
}: {
  payment: PaidTodayRow;
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("billing.desk");
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={t("refundTo", { name: payment.patientFullName })}
      title={t("refundTo", { name: payment.patientFullName })}
      className="tap-target grid size-9 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-muted hover:text-text disabled:opacity-50"
    >
      <Undo2 aria-hidden className="size-4" />
    </button>
  );
}
