import { Mail } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ScheduledEmailStatus } from "@careconnect/shared-types";
import { getMe, resolveClinicStaffBySlug } from "@/lib/api/me";
import { listScheduledEmails } from "@/lib/api/scheduled-emails";
import { can } from "@/lib/staff-access";
import { formatClinicDateTime } from "@/lib/format-time";
import {
  cancelScheduledEmailAction,
  getScheduledEmailAction,
  searchEmailRecipientsAction,
  sendScheduledEmailAction,
} from "../../../scheduled-email-actions";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { EmailComposer, type EmailTemplate } from "@/components/scheduled-emails/email-composer";
import { ScheduledEmailActions } from "@/components/scheduled-emails/scheduled-email-actions";

const TEMPLATE_KEYS = ["bpHome", "fasting", "dengue", "flu"] as const;

const STATUS_TONE: Record<ScheduledEmailStatus, BadgeTone> = {
  scheduled: "blue",
  sending: "orange",
  sent: "green",
  cancelled: "gray",
};

/** Screen 20: emails to the clinic's patients, now or later, with a preview and a way to cancel. */
export default async function ScheduledEmailsPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/scheduled-emails">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tClinic, staffCtx, me] = await Promise.all([
    getTranslations("clinic.scheduledEmails"),
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
    getMe(),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (!can(staffCtx, "messagePatients")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tClinic("accessDenied")} />
      </div>
    );
  }

  const { clinicId, clinicName } = staffCtx;
  const emails = await listScheduledEmails(clinicId);
  const templates: EmailTemplate[] = TEMPLATE_KEYS.map((key) => ({
    key,
    label: t(`templates.${key}.label`),
    subject: t(`templates.${key}.subject`),
    // Left as {name}: each patient's copy gets their own.
    body: t(`templates.${key}.body`, { name: "{name}" }),
  }));
  const senderName = me.practitioner?.fullName ?? staffCtx.staffName ?? t("staffFallback");

  return (
    <div>
      <PageHeader icon={Mail} kicker={clinicName} title={t("heading")} description={t("prompt")} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <EmailComposer
          clinicName={clinicName}
          senderName={senderName}
          templates={templates}
          searchAction={searchEmailRecipientsAction.bind(null, clinicId)}
          sendAction={sendScheduledEmailAction.bind(null, locale, clinicSlug, clinicId)}
        />
        <Card as="section" padding="lg">
          <h2 className="mb-4 text-lg font-semibold text-text">{t("listHeading")}</h2>
          {emails.length === 0 ? (
            <EmptyState icon={Mail} title={t("empty")} />
          ) : (
            <ul className="flex flex-col gap-3">
              {emails.map((e) => {
                const when = formatClinicDateTime(e.sendAt, locale);
                const who =
                  e.recipientCount > 1
                    ? t("toMany", { name: e.firstName ?? "", count: e.recipientCount - 1 })
                    : (e.firstName ?? "");
                return (
                  <li key={e.id} className="rounded-lg border border-border p-3">
                    <div className="flex items-start justify-between gap-3">
                      <b className="min-w-0 break-words font-semibold text-text">{e.subject}</b>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                        <Badge tone="teal">{t(e.sms > 0 ? "channelEmailSms" : "channelEmail")}</Badge>
                        <Badge tone={STATUS_TONE[e.status]} dot>
                          {t(`status.${e.status}`)}
                        </Badge>
                      </div>
                    </div>
                    <p className="mt-1 text-sm text-text-muted">
                      {who} · {when}
                    </p>
                    {e.failed > 0 && <p className="mt-1 text-xs text-danger-fg">{t("failedCount", { count: e.failed })}</p>}
                    <div className="mt-2">
                      <ScheduledEmailActions
                        clinicName={clinicName}
                        canCancel={e.status === "scheduled" || e.status === "sending"}
                        loadAction={getScheduledEmailAction.bind(null, clinicId, e.id)}
                        cancelAction={cancelScheduledEmailAction.bind(null, locale, clinicSlug, clinicId, e.id)}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
