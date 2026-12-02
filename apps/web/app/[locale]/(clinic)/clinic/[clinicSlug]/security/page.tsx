import { LockKeyhole } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSecuritySettings } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { saveSecuritySettingsAction } from "../../../actions";
import { SecuritySettingsFields } from "@/components/security-settings-fields";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";

/**
 * The plan's Team & access → Security card: switches the owner sets for
 * the whole organisation. The API enforces them (masking happens before a
 * number leaves it); auto-lock runs in the staff shells (IdleSignOut).
 */
export default async function ClinicSecurityPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/security">,
) {
  const { locale, clinicSlug } = await props.params;
  const saved = (await props.searchParams).saved === "1";
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }

  const settings = await getSecuritySettings(staffCtx.clinicId);
  const action = saveSecuritySettingsAction.bind(null, locale, clinicSlug, staffCtx.clinicId);

  return (
    <div className="max-w-2xl">
      <PageHeader
        icon={LockKeyhole}
        kicker={staffCtx.clinicName}
        title={t("security.heading")}
        description={t("security.prompt")}
      />
      {saved && (
        <div className="mb-4">
          <Alert tone="success" title={t("security.saved")} />
        </div>
      )}
      <Card padding="lg">
        <form action={action} className="flex flex-col gap-4">
          <SecuritySettingsFields initial={settings} />
          <SubmitButton className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
            {t("security.save")}
          </SubmitButton>
        </form>
      </Card>
    </div>
  );
}
