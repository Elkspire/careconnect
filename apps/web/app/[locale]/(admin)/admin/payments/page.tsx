import { CheckCircle2, RotateCcw, Undo2, Webhook } from "lucide-react";
import { getTranslations } from "next-intl/server";
import {
  getPaymentsOverview,
  type PaymentRefund,
  type PaymentWebhook,
  type RefundStatus,
  type WebhookStatus,
} from "@/lib/api/admin";
import { formatClinicDateTime } from "@/lib/format-time";
import { formatFee } from "@/lib/format-fee";
import { dismissWebhookAction, matchWebhookAction, retryRefundAction } from "../actions";
import { MatchWebhookForm } from "@/components/admin/match-webhook-form";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";

const STATUS_TONE: Record<WebhookStatus, BadgeTone> = {
  applied: "green",
  late: "purple",
  ignored: "gray",
  unmatched: "orange",
  mismatch: "red",
};
const REFUND_TONE: Record<RefundStatus, BadgeTone> = {
  due: "orange",
  sending: "blue",
  pending: "blue",
  refunded: "green",
  failed: "red",
};

const secondary =
  "tap-target inline-flex items-center gap-1.5 rounded-md border border-border-strong px-3 py-1.5 text-sm font-semibold text-text transition hover:border-primary-500 hover:text-primary-700";

/**
 * Payment gateways' webhooks: the ones that need a person (matched to
 * nothing, or disagreeing with their payment), refunds of money that came
 * when the bill no longer owed it, and the latest deliveries.
 */
export default async function AdminPaymentsPage(props: PageProps<"/[locale]/admin/payments">) {
  const { locale } = await props.params;
  const t = await getTranslations("admin.payments");
  const overview = await getPaymentsOverview().catch(() => null);
  if (overview === null) {
    return (
      <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8">
        <Alert tone="warning" title={(await getTranslations("admin"))("accessDenied")} />
      </main>
    );
  }
  const rs = (n: number) => formatFee(n, locale);
  const dismiss = dismissWebhookAction.bind(null, locale);
  const retry = retryRefundAction.bind(null, locale);
  const refunded = overview.refunds.filter((r) => r.refundStatus === "refunded").slice(0, 10);

  const ids = (e: Pick<PaymentWebhook, "reference" | "transactionId">) => (
    <span dir="ltr" className="font-mono text-xs">
      {e.reference ?? "—"}
      {e.transactionId && <span className="block text-text-muted">{e.transactionId}</span>}
    </span>
  );
  const what = (e: PaymentWebhook) =>
    `${t(`outcome.${e.outcome}`)}${e.amount !== null ? ` · ${rs(e.amount)}` : ""}`;

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <PageHeader icon={Webhook} kicker="CareConnect" title={t("heading")} description={t("scopeNote")} />

      <section aria-labelledby="payments-attention">
        <h2 id="payments-attention" className="mb-3 text-base font-bold text-text">
          {t("attentionHeading")}
        </h2>
        {overview.attention.length === 0 ? (
          <EmptyState icon={CheckCircle2} title={t("attentionEmpty")} />
        ) : (
          <ul className="flex flex-col gap-4">
            {overview.attention.map((e) => (
              <li key={e.id}>
                <Card padding="lg">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-semibold text-text">
                        <Badge tone={STATUS_TONE[e.status]}>{t(`status.${e.status}`)}</Badge>
                        {what(e)}
                      </p>
                      <p className="mt-1 text-sm text-text-muted">
                        {t("from", { provider: e.provider, when: formatClinicDateTime(e.receivedAt, locale) })}
                      </p>
                    </div>
                    {ids(e)}
                  </div>
                  {e.note && <p className="mt-2 text-sm text-text">{e.note}</p>}
                  <p className="mt-1 text-xs text-text-muted" dir="ltr">
                    {t("eventId")}: {e.eventId}
                  </p>
                  <div className="mt-4 flex flex-col gap-3">
                    {e.status === "unmatched" && (
                      <MatchWebhookForm eventId={e.id} action={matchWebhookAction.bind(null, locale, e.id)} />
                    )}
                    <form action={dismiss}>
                      <input type="hidden" name="eventId" value={e.id} />
                      <SubmitButton className={secondary}>{t("dismiss")}</SubmitButton>
                    </form>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="payments-refunds">
        <h2 id="payments-refunds" className="mb-1 text-base font-bold text-text">
          {t("refundsHeading")}
        </h2>
        <p className="mb-3 text-sm text-text-muted">{t("refundsNote")}</p>
        {overview.refundsToCheck.length === 0 ? (
          <EmptyState icon={Undo2} title={t("refundsEmpty")} />
        ) : (
          <ul className="flex flex-col gap-3">
            {overview.refundsToCheck.map((r) => (
              <li key={`${r.kind}-${r.id}`}>
                <RefundCard refund={r} locale={locale} t={t}>
                  {r.refundStatus !== "pending" && (
                    <form action={retry} className="mt-3">
                      <input type="hidden" name="kind" value={r.kind} />
                      <input type="hidden" name="id" value={r.id} />
                      <SubmitButton className={secondary}>
                        <RotateCcw aria-hidden className="size-4" />
                        {t("retry")}
                      </SubmitButton>
                    </form>
                  )}
                </RefundCard>
              </li>
            ))}
          </ul>
        )}
        {refunded.length > 0 && (
          <>
            <h3 className="mb-2 mt-5 text-sm font-semibold text-text">{t("refundedHeading")}</h3>
            <ul className="flex flex-col gap-2">
              {refunded.map((r) => (
                <li key={`${r.kind}-${r.id}`}>
                  <RefundCard refund={r} locale={locale} t={t} />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-labelledby="payments-recent">
        <h2 id="payments-recent" className="mb-3 text-base font-bold text-text">
          {t("recentHeading")}
        </h2>
        {overview.recent.length === 0 ? (
          <EmptyState icon={Webhook} title={t("recentEmpty")} />
        ) : (
          <TableScroll>
            <Table>
              <Thead>
                <tr>
                  <Th>{t("received")}</Th>
                  <Th>{t("provider")}</Th>
                  <Th>{t("what")}</Th>
                  <Th>{t("ids")}</Th>
                  <Th>{t("result")}</Th>
                </tr>
              </Thead>
              <Tbody>
                {overview.recent.map((e) => (
                  <Tr key={e.id}>
                    <Td>
                      <span className="whitespace-nowrap">{formatClinicDateTime(e.receivedAt, locale)}</span>
                    </Td>
                    <Td>{e.provider}</Td>
                    <Td>
                      <span className="whitespace-nowrap">{what(e)}</span>
                    </Td>
                    <Td>{ids(e)}</Td>
                    <Td>
                      <Badge tone={STATUS_TONE[e.status]}>{t(`status.${e.status}`)}</Badge>
                      {e.note && <span className="mt-1 block text-xs text-text-muted">{e.note}</span>}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableScroll>
        )}
      </section>
    </div>
  );
}

function RefundCard({
  refund: r,
  locale,
  t,
  children,
}: {
  refund: PaymentRefund;
  locale: string;
  t: Awaited<ReturnType<typeof getTranslations<"admin.payments">>>;
  children?: React.ReactNode;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-semibold text-text">
            <Badge tone={REFUND_TONE[r.refundStatus]}>{t(`refundStatus.${r.refundStatus}`)}</Badge>
            {formatFee(r.amount, locale)} · {t(`method.${r.method}`)}
          </p>
          <p className="mt-1 text-sm text-text-muted">
            {t(r.kind === "online" ? "takenInApp" : "takenAtDesk", { merchant: r.merchant })}
            {r.lateAt && ` · ${t("arrivedLate", { when: formatClinicDateTime(r.lateAt, locale) })}`}
          </p>
        </div>
        <span dir="ltr" className="font-mono text-xs">
          {r.providerRef}
          {r.refundRef && <span className="block text-text-muted">{r.refundRef}</span>}
        </span>
      </div>
      {r.refundError && <p className="mt-2 text-sm text-danger-fg">{r.refundError}</p>}
      {children}
    </Card>
  );
}
