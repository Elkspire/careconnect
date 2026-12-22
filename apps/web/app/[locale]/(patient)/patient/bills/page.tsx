import { Wallet } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { getBillPayment, getMyBills } from "@/lib/api/bills";
import { getMyProfile } from "@/lib/api/patients";
import { formatFee } from "@/lib/format-fee";
import { BillsScreen } from "@/components/bills/bills-screen";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import {
  billPaymentStatusAction,
  cancelBillPaymentAction,
  payBillsAction,
  sehatCardAction,
} from "./actions";

/**
 * What the patient and their family owe, by person: a visit going on now,
 * or a bill the desk sent at the end of one. Paid here by JazzCash,
 * Easypaisa or card, or put on Sehat Card. ?payment= is where the card page
 * sends them back.
 */
export default async function PatientBillsPage(props: PageProps<"/[locale]/patient/bills">) {
  const [{ locale }, sp] = await Promise.all([props.params, props.searchParams]);
  const paymentId = typeof sp.payment === "string" ? sp.payment : null;
  const [t, tMethod, data, profile, returned] = await Promise.all([
    getTranslations("patient.bills"),
    getTranslations("billing.methods"),
    getMyBills(),
    getMyProfile(),
    paymentId ? getBillPayment(paymentId) : null,
  ]);

  return (
    <div className="max-w-3xl">
      <PageHeader icon={Wallet} kicker="CareConnect" title={t("pageHeading")} />
      {returned && returned.status !== "pending" && (
        <div className="mb-5" data-payment-result={returned.status}>
          {returned.status === "approved" ? (
            <Alert
              tone="success"
              title={t("paidDone", { amount: formatFee(returned.amount, locale) })}
              description={
                returned.cardLast4 ? t("paidCard", { last4: returned.cardLast4 }) : tMethod(returned.method)
              }
            />
          ) : (
            <Alert
              tone="warning"
              title={
                returned.status === "declined"
                  ? t("declined", { reason: returned.failureReason ?? "" })
                  : returned.status === "expired"
                    ? t("expired")
                    : returned.status === "cancelled"
                      ? t("cancelled")
                      : t("failed", { reason: returned.failureReason ?? "" })
              }
            />
          )}
        </div>
      )}
      <BillsScreen
        data={data}
        defaultMobile={profile?.phone ?? null}
        actions={{
          pay: payBillsAction.bind(null, locale),
          status: billPaymentStatusAction,
          cancel: cancelBillPaymentAction.bind(null, locale),
          sehatCard: sehatCardAction.bind(null, locale),
        }}
      />
    </div>
  );
}
