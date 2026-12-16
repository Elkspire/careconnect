import { SlidersHorizontal } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AlertRulesEditor } from "@/components/alert-rules-editor";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { listAlertRules } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { deleteAlertRuleAction, saveAlertDefaultsAction, saveAlertRuleAction } from "../../../../actions";

/** What raises an alert at this practice, at every branch. The owner's to set. */
export default async function AlertRulesPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/alerts/rules">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tc, staffCtx] = await Promise.all([
    getTranslations("clinic.alertRules"),
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }
  const { clinicId } = staffCtx;
  const { outsideRange, rules } = await listAlertRules(clinicId);

  return (
    <div className="max-w-3xl">
      <Link
        href={`/clinic/${clinicSlug}/alerts`}
        className="inline-block py-2 text-sm font-semibold text-primary-700 hover:text-primary-800"
      >
        {t("back")}
      </Link>
      <PageHeader
        icon={SlidersHorizontal}
        kicker={staffCtx.clinicName}
        title={t("heading")}
        description={t("prompt")}
      />
      <AlertRulesEditor
        outsideRange={outsideRange}
        rules={rules}
        saveDefaults={saveAlertDefaultsAction.bind(null, locale, clinicSlug, clinicId)}
        saveRule={saveAlertRuleAction.bind(null, locale, clinicSlug, clinicId)}
        deleteRule={deleteAlertRuleAction.bind(null, locale, clinicSlug, clinicId)}
      />
    </div>
  );
}
