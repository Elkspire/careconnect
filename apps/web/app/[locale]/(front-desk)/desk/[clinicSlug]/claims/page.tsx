import { ShieldCheck } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { listClaims } from "@/lib/api/billing";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";
import { ClaimsBoard } from "@/components/billing/claims-board";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { updateClaimAction } from "../../../../(clinic)/billing-actions";

/** Insurance claims: one per visit billed to a payer, tracked until it's paid. */
export default async function FrontDeskClaimsPage(props: PageProps<"/[locale]/desk/[clinicSlug]/claims">) {
  const { locale, clinicSlug } = await props.params;
  const [t, staffCtx] = await Promise.all([getTranslations("billing.claims"), resolveClinicStaffBySlug(clinicSlug)]);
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
  const claims = await listClaims(staffCtx.clinicId);
  return (
    <>
      <PageHeader icon={ShieldCheck} kicker={staffCtx.clinicName} title={t("heading")} description={t("prompt")} />
      <ClaimsBoard claims={claims} update={updateClaimAction.bind(null, locale, clinicSlug, staffCtx.clinicId)} />
    </>
  );
}
