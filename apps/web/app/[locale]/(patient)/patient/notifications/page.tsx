import { Bell } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { listMyNotifications } from "@/lib/api/notifications";
import { Link } from "@/i18n/navigation";
import { formatClinicTime } from "@/lib/format-time";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * A "book again" message ends in those words and the link, spelled out for
 * SMS. Here the words themselves are the link, in the message's own language.
 * A visit summary's link is on its own line, and gets words of its own.
 */
function NotificationMessage({
  message,
  bookAgain,
  openSummary,
}: {
  message: string;
  bookAgain: string;
  openSummary: string;
}) {
  const summary =
    /^([^]*?)\s*https?:\/\/[^/\s]+(?:\/(?:en|ur-Latn|ur))?(\/patient\/visits\/[0-9a-f-]+)$/.exec(message);
  if (summary) {
    return (
      <p className="mt-1 text-sm text-text-muted">
        {summary[1]}{" "}
        <Link
          href={summary[2]!}
          className="inline-block py-2 font-semibold text-primary-700 underline hover:text-primary-800"
        >
          {openSummary}
        </Link>
      </p>
    );
  }
  const match =
    /^([^]*?)(Book again|دوبارہ بک کریں|dobara book karein)?[:\s]*https?:\/\/[^/\s]+(?:\/(?:en|ur-Latn|ur))?(\/patient\/book\/[^/\s]+\/[^/\s]+)$/.exec(
      message,
    );
  return (
    <p className="mt-1 text-sm text-text-muted">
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
  const [t, notifications] = await Promise.all([
    getTranslations("notifications"),
    listMyNotifications(),
  ]);

  return (
    <div className="max-w-2xl">
      <PageHeader icon={Bell} kicker="CareConnect" title={t("heading")} />
      {notifications.length === 0 ? (
        <EmptyState icon={Bell} title={t("empty")} />
      ) : (
        <Card>
          <div className="flex flex-col divide-y divide-border">
            {notifications.map((n) => (
              <div key={n.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-3">
                  <b className="font-semibold capitalize text-text">
                    {n.eventType.replaceAll("_", " ")}
                  </b>
                  <span className="text-xs text-text-muted">
                    {formatClinicTime(n.createdAt, locale)}
                  </span>
                </div>
                {n.message && (
                  <NotificationMessage
                    message={n.message}
                    bookAgain={t("bookAgain")}
                    openSummary={t("openSummary")}
                  />
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
