import { Wallet } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { getPrepayment, type Prepayment } from "@/lib/api/bills";
import { getMyProfile } from "@/lib/api/patients";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDateTime } from "@/lib/format-time";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { VisitPay } from "@/components/bills/visit-pay";
import {
  billPaymentStatusAction,
  cancelBillPaymentAction,
  prepayVisitAction,
} from "../../../bills/actions";

/** Still holding its slot: in time, or a payment is waiting for an answer. */
function stillHeld(visit: Prepayment): boolean {
  if (visit.status !== "awaiting_payment") return false;
  if (visit.payment?.status === "pending") return true;
  return visit.paymentDueAt !== null && Date.parse(visit.paymentDueAt) > Date.now();
}

/**
 * Paying for a visit whose doctor asks for payment as it's booked. The slot
 * is held for a few minutes; once paid it's booked (or sent to the clinic
 * to accept) and the patient goes on to their appointments. ?payment= is
 * where the card page sends them back.
 */
export default async function PayForVisitPage(
  props: PageProps<"/[locale]/patient/appointments/[appointmentId]/pay">,
) {
  const { locale, appointmentId } = await props.params;
  const [t, tVisit, visit, profile] = await Promise.all([
    getTranslations("patient.prepay"),
    getTranslations("visitTypes"),
    getPrepayment(appointmentId),
    getMyProfile(),
  ]);
  if (!visit) notFound();

  if (visit.status === "booked" || visit.status === "requested" || visit.status === "checked_in") {
    const query = new URLSearchParams({
      booked: visit.id,
      ...(visit.status === "requested" ? { requested: "1" } : {}),
    });
    redirect(`/${locale}/patient/appointments?${query}`);
  }

  const held = stillHeld(visit);
  const paidLate = visit.payment?.status === "approved";

  return (
    <div className="max-w-xl">
      <PageHeader icon={Wallet} kicker="CareConnect" title={t("pageHeading")} />
      <Card className="mb-5 flex flex-col gap-1 text-sm">
        <b className="text-base text-text">{formatClinicDateTime(visit.scheduledStart, locale)}</b>
        <span>
          <bdi>{visit.practitionerFullName}</bdi> · <bdi>{visit.clinicName}</bdi>
        </span>
        <span className="text-text-muted">
          {tVisit(visit.visitType as "in_clinic")} · <bdi>{visit.personName}</bdi>
        </span>
      </Card>
      {held && visit.onlineAvailable ? (
        <Card>
          <VisitPay
            visit={visit}
            defaultMobile={profile?.phone ?? null}
            actions={{
              pay: prepayVisitAction.bind(null, locale, visit.id),
              status: billPaymentStatusAction,
              cancel: cancelBillPaymentAction.bind(null, locale),
            }}
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-4" data-testid="prepay-closed">
          <Alert
            tone="warning"
            title={held ? t("onlineOff") : t("notHeld")}
            description={
              paidLate
                ? t("paidLateRefund", { amount: formatFee(visit.payment!.amount, locale) })
                : undefined
            }
          />
          <Link
            href="/patient/appointments"
            className="tap-target inline-flex w-fit items-center rounded-md border border-border px-4 py-2 text-sm font-semibold text-text no-underline transition hover:border-primary-500 hover:text-primary-700"
          >
            {t("toAppointments")}
          </Link>
        </div>
      )}
    </div>
  );
}
