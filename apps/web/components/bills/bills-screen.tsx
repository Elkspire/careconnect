"use client";

import {
  CheckCircle2,
  ChevronDown,
  CreditCard,
  ExternalLink,
  Loader2,
  ReceiptText,
  ShieldCheck,
  Smartphone,
  Stethoscope,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import type { Bill, MyBills, OnlinePaymentState } from "@/lib/api/bills";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDate, formatClinicDay } from "@/lib/format-time";
import type { PayResult, SehatResult } from "@/app/[locale]/(patient)/patient/bills/actions";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/overlay";

export interface BillsActions {
  pay: (input: {
    method: string;
    mobile?: string;
    bills: { appointmentId: string; amount: number }[];
  }) => Promise<PayResult>;
  status: (paymentId: string) => Promise<OnlinePaymentState | null>;
  cancel: (paymentId: string) => Promise<void>;
  sehatCard: (appointmentId: string) => Promise<SehatResult>;
}

type Method = "jazzcash" | "easypaisa" | "card" | "sehat";
const METHOD_ICON = { jazzcash: Smartphone, easypaisa: Smartphone, card: CreditCard, sehat: ShieldCheck } as const;
/** How often the dialog asks whether the phone has answered. */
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

/** +923001234567 as it's usually written: 0300 1234567. */
export const localMobile = (e164: string | null) => (e164?.startsWith("+92") ? `0${e164.slice(3, 6)} ${e164.slice(6)}` : (e164 ?? ""));

/** mm:ss until a time, ticking. */
export function useCountdown(until: string | null) {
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

/**
 * The patient's Bills page: what each person in the family owes, paying a
 * bill, a person's bills or all of them, and what's been paid lately.
 */
export function BillsScreen({
  data,
  defaultMobile,
  actions,
}: {
  data: MyBills;
  defaultMobile: string | null;
  actions: BillsActions;
}) {
  const t = useTranslations("patient.bills");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [paying, setPaying] = useState<{ ids: string[]; resume: OnlinePaymentState | null } | null>(null);
  const all = data.people.flatMap((p) => p.bills);
  const payable = (bills: Bill[]) => bills.filter((b) => b.waiting === null).map((b) => b.appointmentId);
  const canPay = data.onlineAvailable || data.sehatCardAvailable;

  return (
    <div className="flex flex-col gap-5">
      {data.pending && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-primary-100 bg-primary-50 px-4 py-3"
        >
          <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
          <p className="min-w-0 flex-1 text-sm text-text">
            {t("pendingBanner", { amount: rs(data.pending.amount), method: tMethod(data.pending.method) })}
          </p>
          <button type="button" className={secondary} onClick={() => setPaying({ ids: data.pending!.bills.map((b) => b.appointmentId), resume: data.pending })}>
            {t("pendingOpen")}
          </button>
        </div>
      )}

      {all.length === 0 ? (
        <Card padding="lg">
          <EmptyState icon={ReceiptText} title={t("nothingTitle")} description={t("nothingBody")} />
        </Card>
      ) : (
        <Card padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm text-text-muted">{t("toPay")}</p>
              <p className="text-3xl font-bold text-text" data-testid="bills-total">
                {rs(data.total)}
              </p>
              <p className="text-xs text-text-muted">
                {t("summary", { bills: all.length, people: data.people.length })}
              </p>
            </div>
            {canPay && payable(all).length > 0 && (
              <button
                type="button"
                className={`${primary} px-6 py-3 text-base`}
                onClick={() => setPaying({ ids: payable(all), resume: null })}
              >
                {t("payAll", { amount: rs(all.filter((b) => b.waiting === null).reduce((s, b) => s + b.totals.balance, 0)) })}
              </button>
            )}
          </div>
          {!data.onlineAvailable && <p className="mt-3 text-sm text-text-muted">{t("onlineOff")}</p>}
        </Card>
      )}

      {data.people.map((person) => (
        <section
          key={person.familyMemberId ?? "me"}
          aria-labelledby={`bills-${person.familyMemberId ?? "me"}`}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`bills-${person.familyMemberId ?? "me"}`} className="text-base font-bold text-text">
              <bdi>{person.name}</bdi>
              <span className="ms-2 text-sm font-normal text-text-muted">
                {person.familyMemberId ? t("family") : t("me")}
              </span>
            </h2>
            <div className="flex items-center gap-3">
              <b className="text-sm text-text">{rs(person.total)}</b>
              {canPay && data.people.length > 1 && payable(person.bills).length > 1 && (
                <button
                  type="button"
                  className={secondary}
                  onClick={() => setPaying({ ids: payable(person.bills), resume: null })}
                >
                  {t("payPerson", { name: person.name })}
                </button>
              )}
            </div>
          </div>
          <ul className="flex flex-col gap-3">
            {person.bills.map((bill) => (
              <li key={bill.appointmentId}>
                <BillCard
                  bill={bill}
                  canPay={canPay}
                  onPay={() => setPaying({ ids: [bill.appointmentId], resume: null })}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {data.paid.length > 0 && (
        <section aria-labelledby="bills-paid" className="flex flex-col gap-2">
          <h2 id="bills-paid" className="text-base font-bold text-text">
            {t("paidHeading")}
          </h2>
          <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
            <ul>
              {data.paid.map((p) => (
                <li
                  key={p.paymentId}
                  className="flex items-start gap-3 border-b border-border px-4 py-3 last:border-0"
                >
                  <span className="min-w-0 flex-1">
                    <b className="block text-sm text-text">
                      <bdi>{p.personName}</bdi> · <bdi>{p.clinicName}</bdi>
                    </b>
                    <span className="block text-xs text-text-muted">
                      {formatClinicDay(p.receivedAt, locale)} ·{" "}
                      <span dir="ltr">{billingNumber("RCP", p.receiptNumber)}</span>
                    </span>
                    <span className="mt-1 block">
                      <Badge tone={p.online ? "teal" : "gray"}>
                        {tMethod(p.method)}
                        {p.online ? ` · ${t("inApp")}` : ""}
                      </Badge>
                    </span>
                  </span>
                  <span className="shrink-0 text-end text-sm">
                    <b className="block">{rs(p.amount)}</b>
                    {p.refunded > 0 && (
                      <span className="block text-xs text-danger-fg">{t("refunded", { amount: rs(p.refunded) })}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {paying && (
        <PayDialog
          key={paying.resume?.id ?? paying.ids.join()}
          ids={paying.ids}
          bills={all}
          resume={paying.resume}
          defaultMobile={localMobile(defaultMobile)}
          onlineAvailable={data.onlineAvailable}
          sehatAvailable={data.sehatCardAvailable}
          actions={actions}
          onClose={() => setPaying(null)}
        />
      )}
    </div>
  );
}

function BillCard({ bill, canPay, onPay }: { bill: Bill; canPay: boolean; onPay: () => void }) {
  const t = useTranslations("patient.bills");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const { totals } = bill;
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 font-semibold text-text">
            <Stethoscope aria-hidden className="size-4 shrink-0 text-primary-700" />
            <bdi>{bill.clinicName}</bdi>
          </p>
          <p className="text-sm text-text-muted">
            <bdi>{bill.practitionerName}</bdi> · {formatClinicDate(bill.visitAt, locale)}
            {bill.number !== null && (
              <>
                {" · "}
                <span dir="ltr">{billingNumber("INV", bill.number)}</span>
              </>
            )}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {bill.inClinic ? (
              <Badge tone="blue" dot>
                {t("inClinic")}
              </Badge>
            ) : (
              bill.sentAt && <Badge tone="orange">{t("sentOn", { date: formatClinicDay(bill.sentAt, locale) })}</Badge>
            )}
            {bill.payer !== "self_pay" && <Badge tone="green">{tPayer(bill.payer)}</Badge>}
          </div>
        </div>
        <div className="shrink-0 text-end">
          <p className="text-xs text-text-muted">{t("balance")}</p>
          <p className="text-2xl font-bold text-text" data-testid="bill-balance">
            {rs(totals.balance)}
          </p>
        </div>
      </div>

      <details className="group mt-3 rounded-lg bg-surface-muted">
        <summary className="tap-target flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-semibold text-text">
          {t("whatsOnIt")}
          <ChevronDown aria-hidden className="size-4 transition group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <dl className="flex flex-col gap-1.5 px-3 pb-3 text-sm">
          {bill.items.map((item, i) => (
            <div key={i} className="flex justify-between gap-3">
              <dt>
                <bdi>{item.isVisitFee ? t("consultation", { doctor: item.description }) : item.description}</bdi>
              </dt>
              <dd className="shrink-0">{rs(item.price)}</dd>
            </div>
          ))}
          {totals.cover > 0 && (
            <div className="flex justify-between gap-3 text-success-fg">
              <dt>{t("covers", { payer: tPayer(bill.payer) })}</dt>
              <dd className="shrink-0">− {rs(totals.cover)}</dd>
            </div>
          )}
          {totals.discount > 0 && (
            <div className="flex justify-between gap-3 text-success-fg">
              <dt>
                <bdi>{bill.discountName ?? t("discount")}</bdi>
              </dt>
              <dd className="shrink-0">− {rs(totals.discount)}</dd>
            </div>
          )}
          {totals.paid > 0 && (
            <div className="flex justify-between gap-3 text-success-fg">
              <dt>{t("paidAlready")}</dt>
              <dd className="shrink-0">− {rs(totals.paid)}</dd>
            </div>
          )}
        </dl>
      </details>
      {bill.inClinic && <p className="mt-2 text-xs text-text-muted">{t("inClinicNote")}</p>}

      {bill.waiting ? (
        <p role="status" className="mt-3 rounded-md bg-info-bg px-3 py-2 text-sm text-info-fg">
          {t(bill.waiting === "at_desk" ? "waitingDesk" : "waitingApp")}
        </p>
      ) : (
        canPay && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={primary} onClick={onPay}>
              {t("pay", { amount: rs(totals.balance) })}
            </button>
          </div>
        )
      )}
    </Card>
  );
}

type Phase =
  | { step: "choose" }
  | { step: "waiting"; payment: OnlinePaymentState }
  | { step: "redirecting" }
  | { step: "done"; message: string };

/**
 * Paying one bill or several: JazzCash or Easypaisa (approved on the
 * patient's phone), a card (on the provider's page), or Sehat Card, which
 * takes off what it covers and leaves the rest to pay.
 */
function PayDialog({
  ids,
  bills,
  resume,
  defaultMobile,
  onlineAvailable,
  sehatAvailable,
  actions,
  onClose,
}: {
  ids: string[];
  bills: Bill[];
  resume: OnlinePaymentState | null;
  defaultMobile: string;
  onlineAvailable: boolean;
  sehatAvailable: boolean;
  actions: BillsActions;
  onClose: () => void;
}) {
  const t = useTranslations("patient.bills");
  const tMethod = useTranslations("billing.methods");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [phase, setPhase] = useState<Phase>(resume ? { step: "waiting", payment: resume } : { step: "choose" });
  const [error, setError] = useState<string | null>(null);
  const [sehatNote, setSehatNote] = useState<string | null>(null);
  // The bills as they stand now (Sehat Card or the desk may have changed them).
  const chosen = ids.flatMap((id) => bills.filter((b) => b.appointmentId === id && b.totals.balance > 0 && !b.waiting));
  const total = chosen.reduce((sum, b) => sum + b.totals.balance, 0);
  const sehatBills = sehatAvailable ? chosen.filter((b) => b.canUseSehatCard) : [];
  const methods: Method[] = [
    ...(onlineAvailable ? (["jazzcash", "easypaisa", "card"] as const) : []),
    ...(sehatBills.length > 0 ? (["sehat"] as const) : []),
  ];
  const [picked, setPicked] = useState<Method>(methods[0] ?? "jazzcash");
  const method: Method = methods.includes(picked) ? picked : (methods[0] ?? "jazzcash");
  const [mobile, setMobile] = useState(defaultMobile);

  const waiting = phase.step === "waiting" ? phase.payment : null;
  const expiresIn = useCountdown(waiting?.expiresAt ?? null);

  // Watch the phone's answer.
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setInterval(async () => {
      const state = await actions.status(waiting.id);
      if (stopped || !state || state.status === "pending") return;
      stopped = true;
      clearInterval(timer);
      router.refresh();
      if (state.status === "approved") {
        setPhase({ step: "done", message: t("paidDone", { amount: rs(state.amount) }) });
      } else {
        setPhase({ step: "choose" });
        setError(
          state.status === "declined"
            ? t("declined", { reason: state.failureReason ?? "" })
            : state.status === "expired"
              ? t("expired")
              : state.status === "cancelled"
                ? null
                : t("failed", { reason: state.failureReason ?? "" }),
        );
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // rs and t are stable for the dialog's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting?.id, actions, router]);

  const goToCard = (payment: OnlinePaymentState) => {
    setPhase({ step: "redirecting" });
    const target =
      payment.redirectUrl ??
      (payment.sandboxRef ? `/${locale}/sandbox/card/${payment.sandboxRef}?payment=${payment.id}` : null);
    if (target) window.location.assign(target);
  };

  const pay = () =>
    startTransition(async () => {
      setError(null);
      if (method === "sehat") {
        let covered = 0;
        let left = total;
        for (const bill of sehatBills) {
          const result = await actions.sehatCard(bill.appointmentId);
          if (result.status === "error") {
            setError(result.message);
            router.refresh();
            return;
          }
          covered += result.covered;
          left -= bill.totals.balance - result.balance;
        }
        router.refresh();
        setPicked(onlineAvailable ? "jazzcash" : "sehat");
        if (left <= 0) {
          setPhase({ step: "done", message: t("sehatAll", { amount: rs(covered) }) });
        } else {
          setSehatNote(t("sehatSome", { amount: rs(covered), left: rs(left) }));
        }
        return;
      }
      const result = await actions.pay({
        method,
        ...(method === "card" ? {} : { mobile }),
        bills: chosen.map((b) => ({ appointmentId: b.appointmentId, amount: b.totals.balance })),
      });
      if (result.status === "error") {
        setError(result.message);
        router.refresh();
        return;
      }
      if (method === "card") goToCard(result.payment);
      else setPhase({ step: "waiting", payment: result.payment });
    });

  const cancel = (payment: OnlinePaymentState) =>
    startTransition(async () => {
      await actions.cancel(payment.id);
      setPhase({ step: "choose" });
      router.refresh();
    });

  const payLabel =
    method === "sehat"
      ? t("checkSehat")
      : t("payBy", { amount: rs(total), method: tMethod(method) });

  return (
    <Modal open onClose={onClose} title={t("dialogTitle")}>
      <div className="flex flex-col gap-4" aria-busy={pending}>
        {phase.step === "done" ? (
          <>
            <p
              role="status"
              className="flex items-center gap-2 rounded-lg bg-success-bg px-4 py-3 text-sm font-semibold text-success-fg"
            >
              <CheckCircle2 aria-hidden className="size-5 shrink-0" />
              {phase.message}
            </p>
            <button type="button" className={primary} onClick={onClose}>
              {t("close")}
            </button>
          </>
        ) : waiting ? (
          <div role="status" className="flex flex-col gap-3 rounded-lg border border-primary-100 bg-primary-50 p-4">
            <div className="flex items-center gap-2">
              <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
              <b className="text-base text-text">{t("waitingTitle")}</b>
              {expiresIn && <span className="ms-auto text-sm text-text-muted">{t("expiresIn", { time: expiresIn })}</span>}
            </div>
            {waiting.method === "card" ? (
              <p className="text-sm text-text">{t("waitingCard", { amount: rs(waiting.amount) })}</p>
            ) : (
              <p className="text-sm text-text">
                {t("waitingWallet", { amount: rs(waiting.amount), method: tMethod(waiting.method) })}
              </p>
            )}
            {waiting.sandboxRef && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {waiting.method === "card" ? (
                  <button type="button" className="font-semibold text-primary-700 underline" onClick={() => goToCard(waiting)}>
                    {t("openCardPage")}
                  </button>
                ) : (
                  <a
                    href={`/${locale}/sandbox/wallet/${waiting.sandboxRef}`}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center gap-1 font-semibold text-primary-700 underline"
                  >
                    {t("openTestPhone")}
                    <ExternalLink aria-hidden className="size-3.5" />
                  </a>
                )}
                <span className="text-xs text-text-muted">{t("sandboxNote")}</span>
              </p>
            )}
            <button type="button" disabled={pending} className={`${secondary} self-start`} onClick={() => cancel(waiting)}>
              {t("cancelPayment")}
            </button>
          </div>
        ) : phase.step === "redirecting" ? (
          <p role="status" className="flex items-center gap-2 text-sm text-text">
            <Loader2 aria-hidden className="size-5 animate-spin text-primary-700 motion-reduce:animate-none" />
            {t("toCardPage")}
          </p>
        ) : chosen.length === 0 ? (
          <>
            <p className="text-sm text-text-muted">{t("nothingLeft")}</p>
            <button type="button" className={primary} onClick={onClose}>
              {t("close")}
            </button>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              pay();
            }}
          >
            <ul className="flex flex-col gap-1.5 rounded-lg bg-surface-muted p-3 text-sm">
              {chosen.map((b) => (
                <li key={b.appointmentId} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <bdi className="font-semibold">{b.personName}</bdi> · <bdi>{b.clinicName}</bdi>
                  </span>
                  <span className="shrink-0">{rs(b.totals.balance)}</span>
                </li>
              ))}
              <li className="mt-1 flex justify-between gap-3 border-t border-border pt-2 text-base font-bold">
                <span>{t("total")}</span>
                <span data-testid="pay-total">{rs(total)}</span>
              </li>
            </ul>

            {sehatNote && (
              <p role="status" className="rounded-md bg-success-bg px-3 py-2 text-sm text-success-fg">
                {sehatNote}
              </p>
            )}

            <fieldset>
              <legend className={label}>{t("howToPay")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {methods.map((m) => {
                  const Icon = METHOD_ICON[m];
                  return (
                    <label key={m} className="relative">
                      <input
                        type="radio"
                        name="method"
                        value={m}
                        checked={method === m}
                        onChange={() => {
                          setPicked(m);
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
                        {m === "sehat" ? t("sehatCard") : tMethod(m)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {(method === "jazzcash" || method === "easypaisa") && (
              <div>
                <label htmlFor="bill-mobile" className={label}>
                  {t("walletMobile", { method: tMethod(method) })}
                </label>
                <input
                  id="bill-mobile"
                  name="mobile"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  dir="ltr"
                  required
                  placeholder="0300 1234567"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  aria-describedby="bill-mobile-hint"
                  className={input}
                />
                <p id="bill-mobile-hint" className="mt-1 text-xs text-text-muted">
                  {t("walletHint", { method: tMethod(method) })}
                </p>
              </div>
            )}
            {method === "card" && <p className="text-sm text-text-muted">{t("cardHint")}</p>}
            {method === "sehat" && (
              <p className="text-sm text-text-muted">
                {t("sehatHint", { count: sehatBills.length, total: chosen.length })}
              </p>
            )}
            {method !== "sehat" && <p className="text-xs text-text-muted">{t("throughCareConnect")}</p>}

            {error && (
              <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
                {error}
              </p>
            )}
            <button type="submit" disabled={pending} className={`${primary} py-3 text-base`}>
              {pending && <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />}
              {payLabel}
            </button>
          </form>
        )}
      </div>
    </Modal>
  );
}
