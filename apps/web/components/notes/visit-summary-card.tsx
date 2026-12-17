"use client";

import { MAX_ADVICE, SUMMARY_CHANNEL, type SendVisitSummaryInput, type SummaryChannel } from "@careconnect/validation";
import { CheckCircle2, LoaderCircle, Send, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import type { SentVisitSummary } from "@/lib/api/clinical";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDateTime } from "@/lib/format-time";

const INPUT =
  "w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const RESULT_TONE = { success: "success", warning: "warning", error: "danger" } as const;

/**
 * After the note is signed: the doctor adds advice and a follow-up date,
 * picks how it goes, and sees how each channel went. The messages only link
 * to the summary, so nothing medical is in an email or SMS.
 */
export function VisitSummaryCard({
  summary: { hasAccount, email, phone, asksBirthYear, sent },
  canSend,
  awaitingCosign,
  today,
  sendAction,
}: {
  summary: SentVisitSummary;
  canSend: boolean;
  /** The prescription is waiting, so the summary has to as well. */
  awaitingCosign: boolean;
  today: string;
  sendAction: (input: SendVisitSummaryInput) => Promise<FormResult>;
}) {
  const t = useTranslations("clinic.summary");
  const locale = useLocale();
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<FormResult | null>(null);
  const unavailable: Record<SummaryChannel, string | null> = {
    app: hasAccount ? null : t("noAccount"),
    email: email ? null : t("noEmail"),
    sms: phone ? null : t("noPhone"),
    whatsapp: phone ? null : t("noPhone"),
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const input = {
      advice: String(data.get("advice") ?? "").trim() || undefined,
      followUpOn: String(data.get("followUpOn") ?? "") || undefined,
      channels: SUMMARY_CHANNEL.filter((channel) => data.get(channel) === "on"),
    };
    startTransition(async () => setResult(await sendAction(input)));
  };

  return (
    <Card as="section" padding="lg" className="mt-6">
      <div className="mb-1 flex items-center gap-2">
        <Send aria-hidden className="size-4 text-primary-600 rtl:-scale-x-100" />
        <h2 className="font-semibold text-text">{t("heading")}</h2>
      </div>
      <p className="mb-4 text-sm text-text-muted">{t("prompt")}</p>

      {sent && (
        <div data-summary-sent className="mb-4 rounded-md border border-border bg-surface-muted p-3 text-sm">
          <p className="text-text">
            {/* Each on its own, or Urdu runs the two times together. */}
            <bdi>{t("sentBy", { name: sent.sentByName ?? "—", time: formatClinicDateTime(sent.sentAt, locale) })}</bdi>
            {" · "}
            <bdi>
              {sent.openedAt ? t("opened", { time: formatClinicDateTime(sent.openedAt, locale) }) : t("notOpened")}
            </bdi>
          </p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {SUMMARY_CHANNEL.map((channel) => {
              const delivery = sent.deliveries[channel];
              if (!delivery) return null;
              const ok = delivery.status === "sent";
              const Icon = ok ? CheckCircle2 : XCircle;
              return (
                <li
                  key={channel}
                  data-delivery={`${channel}:${delivery.status}`}
                  className={`flex items-center gap-1.5 ${ok ? "text-success-fg" : "text-danger-fg"}`}
                >
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {t(`channel.${channel}`)}:{" "}
                  {ok
                    ? t("delivered")
                    : t(delivery.error === "not_configured" ? "notConfigured" : "failed")}
                </li>
              );
            })}
          </ul>
          {!canSend && sent.advice && <p className="mt-2 whitespace-pre-wrap text-text">{sent.advice}</p>}
        </div>
      )}

      {awaitingCosign ? (
        <Alert tone="warning" title={t("errors.awaitingCosign")} />
      ) : (
        canSend && (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FormField label={t("advice")}>
              <textarea
                name="advice"
                rows={4}
                dir="auto"
                maxLength={MAX_ADVICE}
                defaultValue={sent?.advice ?? ""}
                placeholder={t("advicePlaceholder")}
                className={INPUT}
              />
            </FormField>
            <div className="max-w-60">
              <FormField label={t("followUp")}>
                <input
                  type="date"
                  name="followUpOn"
                  min={today}
                  // One that has passed can't be sent again.
                  defaultValue={sent?.followUpOn && sent.followUpOn >= today ? sent.followUpOn : ""}
                  className={INPUT}
                />
              </FormField>
            </div>
            <fieldset>
              <legend className="mb-1.5 text-xs font-semibold text-text-label">{t("sendBy")}</legend>
              <div className="flex flex-col gap-1">
                {SUMMARY_CHANNEL.map((channel) => (
                  <label key={channel} className="flex items-center gap-2 py-1 text-sm text-text">
                    <input
                      type="checkbox"
                      name={channel}
                      disabled={!!unavailable[channel]}
                      // SMS and WhatsApp need a paid provider: only when picked.
                      defaultChecked={!unavailable[channel] && (channel === "app" || channel === "email")}
                      className="size-4 accent-primary-600"
                    />
                    {t(`channel.${channel}`)}
                    <span className="text-xs text-text-muted">
                      {unavailable[channel] ??
                        (channel !== "app" && <bdi dir="ltr">{channel === "email" ? email : phone}</bdi>)}
                    </span>
                  </label>
                ))}
              </div>
              {(email || phone) && (
                <p className="mt-1 text-xs text-text-muted">{t(asksBirthYear ? "linkHintYear" : "linkHint")}</p>
              )}
            </fieldset>
            {result && (
              <div role={result.status === "error" ? "alert" : "status"}>
                <Alert tone={RESULT_TONE[result.status]} title={result.message} />
              </div>
            )}
            <button
              type="submit"
              disabled={pending}
              className="tap-target inline-flex items-center justify-center gap-2 self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-80"
            >
              {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
              {t(sent ? "sendAgain" : "send")}
            </button>
          </form>
        )
      )}
    </Card>
  );
}
