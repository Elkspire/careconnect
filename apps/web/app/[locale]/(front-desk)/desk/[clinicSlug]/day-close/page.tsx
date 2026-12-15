import { LockKeyhole } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ApiError } from "@/lib/api/authedFetch";
import { getDayClose, listClaims } from "@/lib/api/billing";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { OPEN_CLAIMS } from "@/lib/open-claims";
import { can } from "@/lib/staff-access";
import { DayCloseScreen } from "@/components/billing/day-close-screen";
import { LiveQueue } from "@/components/live-queue";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { closeDayAction, reopenDayAction } from "../../../../(clinic)/billing-actions";

/**
 * Day close: the day's collections by method, and the cash that should be
 * in the drawer against the cash counted. ?date= for a day that was
 * forgotten; today otherwise.
 */
export default async function FrontDeskDayClosePage(props: PageProps<"/[locale]/desk/[clinicSlug]/day-close">) {
  const [{ locale, clinicSlug }, { date }] = await Promise.all([props.params, props.searchParams]);
  const [t, staffCtx] = await Promise.all([getTranslations("billing.dayClose"), resolveClinicStaffBySlug(clinicSlug)]);
  if (!staffCtx) {
    notFound();
  }
  if (!can(staffCtx, "billingPayments")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("noAccess")} />
      </div>
    );
  }
  const clinicId = staffCtx.clinicId;
  const [day, claims] = await Promise.all([
    getDayClose(clinicId, typeof date === "string" ? date : undefined).catch((err: unknown) => {
      // An edited link, or one from over a month ago.
      if (err instanceof ApiError && err.status === 400) notFound();
      throw err;
    }),
    listClaims(clinicId),
  ]);
  return (
    <>
      <PageHeader icon={LockKeyhole} kicker={staffCtx.clinicName} title={t("heading")} description={t("prompt")} />
      <DayCloseScreen
        key={day.date}
        day={day}
        openClaims={claims.filter((c) => OPEN_CLAIMS.includes(c.status))}
        basePath={`/desk/${clinicSlug}/day-close`}
        claimsPath={`/desk/${clinicSlug}/claims`}
        close={closeDayAction.bind(null, locale, clinicSlug, clinicId)}
        reopen={staffCtx.role === "owner" ? reopenDayAction.bind(null, locale, clinicSlug, clinicId, day.date) : null}
      />
      <LiveQueue branchId={clinicId} />
    </>
  );
}
