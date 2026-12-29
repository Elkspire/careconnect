"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Modal } from "@/components/ui/overlay";
import type { ScheduledEmailDetail, ScheduledEmailRecipient } from "@/lib/api/scheduled-emails";
import type { FormResult } from "@/lib/form-result";
import { deliveryReason } from "@/lib/delivery-reason";
import { formatClinicDateTime } from "@/lib/format-time";
import { EmailPreviewCard } from "./email-preview-card";

const RECIPIENT_TONE: Record<ScheduledEmailRecipient["status"], BadgeTone> = {
  queued: "blue",
  sent: "green",
  delivered: "green",
  failed: "red",
  cancelled: "gray",
  in_app_only: "purple",
};

const link = "text-sm font-semibold hover:underline disabled:opacity-60";

/** "Preview" and "Cancel send" under one scheduled email. */
export function ScheduledEmailActions({
  clinicName,
  canCancel,
  loadAction,
  cancelAction,
}: {
  clinicName: string;
  canCancel: boolean;
  loadAction: () => Promise<ScheduledEmailDetail | null>;
  cancelAction: () => Promise<FormResult>;
}) {
  const t = useTranslations("clinic.scheduledEmails");
  const tWhy = useTranslations("clinic.deliveryProblems.why");
  const locale = useLocale();
  const [detail, setDetail] = useState<ScheduledEmailDetail | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, startLoading] = useTransition();

  const openPreview = () => {
    setLoadFailed(false);
    startLoading(async () => {
      const found = await loadAction();
      setDetail(found);
      setLoadFailed(!found);
      setPreviewOpen(true);
    });
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" onClick={openPreview} disabled={loading} className={`${link} text-primary-700`}>
          {t("preview")}
        </button>
        {canCancel && (
          <Modal
            title={t("cancelTitle")}
            description={t("cancelPrompt")}
            trigger={t("cancelSend")}
            triggerVariant="link-danger"
            submitLabel={t("cancelSend")}
            submitTone="danger"
            formAction={() => cancelAction()}
          >
            <p className="text-sm text-text-muted">{t("cancelNote")}</p>
          </Modal>
        )}
      </div>
      <Modal size="lg" title={detail?.subject ?? t("preview")} open={previewOpen} onClose={() => setPreviewOpen(false)}>
        {loadFailed || !detail ? (
          <Alert tone="warning" title={t("errors.notFound")} />
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-text-muted">
              {t("detailLine", {
                name: detail.senderName,
                when: formatClinicDateTime(detail.sendAt, locale),
              })}
            </p>
            <EmailPreviewCard clinicName={clinicName} subject={detail.subject} text={detail.preview} />
            <p className="text-sm text-text">
              {t("counts", { sent: detail.sent, waiting: detail.waiting, failed: detail.failed })}
            </p>
            <div>
              <h3 className="mb-2 text-sm font-semibold text-text">{t("recipientsHeading", { count: detail.recipients.length })}</h3>
              <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {detail.recipients.map((r) => (
                  <li key={r.patientId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <b className="font-semibold text-text">{r.name}</b>
                      <span className="block truncate text-xs text-text-muted">
                        {r.email ?? t("noEmail")}
                        {r.inApp && ` · ${t("alsoInApp")}`}
                      </span>
                      {r.status === "failed" && (
                        <span className="block text-xs text-danger-fg" title={r.emailError ?? undefined}>
                          {tWhy(deliveryReason(r.emailError))}
                        </span>
                      )}
                      {r.smsStatus === "failed" && (
                        <span className="block text-xs text-danger-fg" title={r.smsError ?? undefined}>
                          {t("smsFailed", { why: tWhy(deliveryReason(r.smsError)) })}
                        </span>
                      )}
                      {r.sendAfter && new Date(r.sendAfter) > new Date(detail.sendAt) && (
                        <span className="block text-xs text-warning-fg">
                          {t("heldUntil", { when: formatClinicDateTime(r.sendAfter, locale) })}
                        </span>
                      )}
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge tone={RECIPIENT_TONE[r.status]}>{t(`recipientStatus.${r.status}`)}</Badge>
                      {r.smsStatus && (
                        <Badge tone={RECIPIENT_TONE[r.smsStatus]}>
                          {t("smsStatus", { status: t(`recipientStatus.${r.smsStatus}`) })}
                        </Badge>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
