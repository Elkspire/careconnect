import { Receipt } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ApiError } from "@/lib/api/authedFetch";
import { getBillingDesk, getBillingSettings, openInvoice, type Invoice } from "@/lib/api/billing";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";
import { BillingScreen } from "@/components/billing/billing-screen";
import { LiveQueue } from "@/components/live-queue";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import {
  addInvoiceItemAction,
  cancelPaymentRequestAction,
  loadInvoiceAction,
  paymentRequestStatusAction,
  refundPaymentAction,
  removeInvoiceItemAction,
  requestWalletPaymentAction,
  sendReceiptAction,
  settleInvoiceAction,
  updateInvoiceAction,
} from "../../../../(clinic)/billing-actions";

/**
 * The front desk's Billing screen: patients the doctor has finished with
 * (and anyone paying in advance), their invoice, and today's payments.
 * ?visit= picks whose invoice is open; otherwise the first in line.
 */
export default async function FrontDeskBillingPage(props: PageProps<"/[locale]/desk/[clinicSlug]/billing">) {
  const [{ locale, clinicSlug }, { visit }] = await Promise.all([props.params, props.searchParams]);
  const [t, staffCtx] = await Promise.all([getTranslations("billing.desk"), resolveClinicStaffBySlug(clinicSlug)]);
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
  const [desk, settings] = await Promise.all([getBillingDesk(clinicId), getBillingSettings(clinicId)]);
  // A bill sent to a patient's app is picked only when asked for.
  const selected =
    desk.toCollect.find((v) => v.appointmentId === visit) ??
    desk.inApp.find((v) => v.appointmentId === visit) ??
    desk.toCollect[0] ??
    null;

  // Opened on first look (the API keeps one per visit). The patient may
  // have left a moment ago: then there's nothing to open.
  let invoice: Invoice | null = null;
  if (selected) {
    try {
      invoice = await openInvoice(clinicId, selected.appointmentId);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 404 || err.status === 409))) throw err;
    }
  }

  return (
    <>
      <PageHeader icon={Receipt} kicker={staffCtx.clinicName} title={t("heading")} />
      {desk.dayClosed && (
        <div className="mb-4">
          <Alert tone="warning" title={t("dayClosed")} />
        </div>
      )}
      <BillingScreen
        desk={desk}
        selectedId={selected?.appointmentId ?? null}
        invoice={invoice}
        services={settings.services}
        discounts={settings.discounts}
        basePath={`/desk/${clinicSlug}/billing`}
        actions={
          invoice
            ? {
                update: updateInvoiceAction.bind(null, locale, clinicSlug, clinicId, invoice.id),
                addItem: addInvoiceItemAction.bind(null, locale, clinicSlug, clinicId, invoice.id),
                removeItem: removeInvoiceItemAction.bind(null, locale, clinicSlug, clinicId, invoice.id),
                settle: settleInvoiceAction.bind(null, locale, clinicSlug, clinicId, invoice.id),
                requestPayment: requestWalletPaymentAction.bind(null, locale, clinicSlug, clinicId, invoice.id),
                cancelRequest: cancelPaymentRequestAction.bind(null, locale, clinicSlug, clinicId),
              }
            : null
        }
        loadInvoice={loadInvoiceAction.bind(null, clinicId)}
        checkRequest={paymentRequestStatusAction.bind(null, clinicId)}
        sendReceipt={sendReceiptAction.bind(null, clinicId)}
        refund={can(staffCtx, "issueRefunds") ? refundPaymentAction.bind(null, locale, clinicSlug, clinicId) : null}
      />
      <LiveQueue branchId={clinicId} />
    </>
  );
}
