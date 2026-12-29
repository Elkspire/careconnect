import { Bell, SlidersHorizontal } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { getNotificationPreferences, listMyNotifications } from "@/lib/api/notifications";
import { NotificationPreferencesForm } from "@/components/notification-preferences";
import { PushNotifications } from "@/components/push-notifications";
import { saveNotificationPreferencesAction } from "../../actions";
import { Link } from "@/i18n/navigation";
import { formatClinicDateTime } from "@/lib/format-time";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * A "book again" message ends in those words and the link, spelled out for
 * SMS. Here the words themselves are the link, in the message's own language.
 * A visit summary's, a lab report's and the medicines' links are on their own
 * line, and get words of their own.
 */
function NotificationMessage({
  message,
  bookAgain,
  open,
}: {
  message: string;
  bookAgain: string;
  open: Record<"visits" | "labs" | "medicines" | "messages" | "form", string>;
}) {
  const own =
    /^([^]*?)\s*https?:\/\/[^/\s]+(?:\/(?:en|ur-Latn|ur))?(\/patient\/(?:(visits|labs|medicines|messages)(?:\/[0-9a-f-]+)?|appointments\/[0-9a-f-]+\/(form)))$/.exec(
      message,
    );
  if (own) {
    return (
      <p className="mt-1 whitespace-pre-line text-sm text-text-muted">
        {own[1]}{" "}
        <Link
          href={own[2]!}
          className="inline-block py-2 font-semibold text-primary-700 underline hover:text-primary-800"
        >
          {open[(own[3] ?? own[4]) as keyof typeof open]}
        </Link>
      </p>
    );
  }
  const match =
    /^([^]*?)(Book again|دوبارہ بک کریں|dobara book karein)?[:\s]*https?:\/\/[^/\s]+(?:\/(?:en|ur-Latn|ur))?(\/patient\/book\/[^/\s]+\/[^/\s]+)$/.exec(
      message,
    );
  return (
    <p className="mt-1 whitespace-pre-line text-sm text-text-muted">
      {match ? match[1]!.trimEnd() : message}
      {match && (
        <>
          {" "}
          <Link
            href={match[3]!}
            className="inline-block py-2 font-semibold text-primary-700 underline hover:text-primary-800"
          >
            {match[2] ?? bookAgain}
          </Link>
        </>
      )}
    </p>
  );
}

export default async function PatientNotificationsPage(
  props: PageProps<"/[locale]/patient/notifications">,
) {
  const { locale } = await props.params;
  const [t, notifications, preferences] = await Promise.all([
    getTranslations("notifications"),
    listMyNotifications(),
    getNotificationPreferences(),
  ]);
  // "appointment.reminder.24h" is the key appointment_reminder_24h; one without words yet shows as it is.
  const title = (eventType: string) => {
    const key = `events.${eventType.replaceAll(".", "_")}` as "events.appointment_booked";
    return t.has(key) ? t(key) : eventType.replaceAll(/[._]/g, " ");
  };

  return (
    <div>
      <PageHeader icon={Bell} kicker="CareConnect" title={t("heading")} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      {notifications.length === 0 ? (
        <EmptyState icon={Bell} title={t("empty")} />
      ) : (
        <Card>
          <div className="flex flex-col divide-y divide-border">
            {notifications.map((n) => (
              <div key={n.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-3">
                  <b className="font-semibold text-text">{title(n.eventType)}</b>
                  <span className="shrink-0 text-xs text-text-muted">
                    {formatClinicDateTime(n.createdAt, locale)}
                  </span>
                </div>
                {n.message && (
                  <NotificationMessage
                    message={n.message}
                    bookAgain={t("bookAgain")}
                    open={{ visits: t("openSummary"), labs: t("openLab"), medicines: t("openMedicines"), messages: t("openMessages"), form: t("openForm") }}
                  />
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
      <div id="preferences" className="scroll-mt-24">
        <Card as="section" padding="lg">
          <h2 className="mb-4 flex items-center gap-2 text-base font-bold text-text">
            <SlidersHorizontal aria-hidden className="size-5 text-primary-700" />
            {t("preferences.heading")}
          </h2>
          <NotificationPreferencesForm
            initial={preferences}
            save={saveNotificationPreferencesAction.bind(null, locale)}
          />
          <div className="mt-2 border-t border-border pt-3">
            <PushNotifications />
          </div>
        </Card>
      </div>
      </div>
    </div>
  );
}
