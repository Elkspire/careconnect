import { CalendarDays, Inbox } from "lucide-react";
import type { getTranslations } from "next-intl/server";
import type { RescheduleModal } from "@/components/schedule/schedule-modals";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { SubmitButton } from "@/components/ui/submit-button";
import { intlLocale } from "@/i18n/routing";
import type { AppointmentRequest } from "@/lib/api/clinic";

const primaryButtonClasses =
  "tap-target inline-flex items-center justify-center gap-1.5 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800";
const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

type T = Awaited<ReturnType<typeof getTranslations<"clinic.schedule">>>;

/** Decline (with an optional reason) and Accept, for one request. */
export function RequestButtons({
  t,
  id,
  name,
  accept,
  decline,
  returnTo,
}: {
  t: T;
  id: string;
  name: string;
  accept: (formData: FormData) => Promise<void>;
  decline: Parameters<typeof RescheduleModal>[0]["action"];
  returnTo: string;
}) {
  return (
    <>
      <div>
        <Modal
          trigger={t("decline")}
          triggerVariant="secondary"
          title={t("declineTitle", { name })}
          description={t("declineHint")}
          formAction={decline}
          submitLabel={t("decline")}
          submitTone="danger"
        >
          <input type="hidden" name="appointmentId" value={id} />
          <FormField label={t("declineReasonLabel")}>
            <textarea name="reason" rows={3} maxLength={300} placeholder={t("declineReasonPlaceholder")} className={inputClasses} />
          </FormField>
        </Modal>
      </div>
      <form action={accept}>
        <input type="hidden" name="appointmentId" value={id} />
        <input type="hidden" name="returnTo" value={returnTo} />
        <SubmitButton className={primaryButtonClasses}>{t("accept")}</SubmitButton>
      </form>
    </>
  );
}

/** Patients' booking requests waiting for an answer: on the Schedule and the dashboard. */
export function RequestsCard({
  t,
  locale,
  requests,
  accept,
  decline,
  returnTo,
  anyApproval,
  title = t("pendingRequests"),
  className,
}: {
  t: T;
  locale: string;
  requests: AppointmentRequest[];
  accept: (formData: FormData) => Promise<void>;
  decline: Parameters<typeof RescheduleModal>[0]["action"];
  returnTo: string;
  anyApproval: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <Card padding="md" className={className}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{title}</h2>
        {requests.length > 0 && <Badge tone="orange">{requests.length}</Badge>}
      </div>
      {requests.length === 0 ? (
        <div className="flex flex-col items-center gap-1 py-4 text-center">
          <Inbox aria-hidden className="size-6 text-text-faint" />
          <p className="text-sm text-text-muted">{t("noRequests")}</p>
          {!anyApproval && <p className="text-xs text-text-faint">{t("noRequestsHint")}</p>}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {requests.map((r) => (
            <li key={r.id} className="rounded-lg border border-border p-3">
              <div className="flex items-start justify-between gap-2">
                <b className="text-sm font-bold text-text">{r.patientFullName}</b>
                <span className="text-xs text-text-faint">{r.mrn}</span>
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-text-muted">
                <CalendarDays aria-hidden className="size-3.5" />
                {new Date(r.scheduledStart).toLocaleString(intlLocale(locale), {
                  timeZone: "Asia/Karachi",
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "numeric",
                  minute: "2-digit",
                })}
                {" · "}
                {r.practitionerFullName}
              </p>
              {r.reason && <p className="mt-1.5 text-sm text-text">{r.reason}</p>}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <RequestButtons t={t} id={r.id} name={r.patientFullName} accept={accept} decline={decline} returnTo={returnTo} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
