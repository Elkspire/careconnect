import { MoonStar } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getQuietHours } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { saveQuietHoursAction } from "../../../actions";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";

/** A branch's quiet hours: messages made then are sent when they end. The 2h reminder never waits. */
export default async function ClinicQuietHoursPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/quiet-hours">) {
    const { locale, clinicSlug } = await props.params;
    const saved = (await props.searchParams).saved === "1";
    const [t, staffCtx] = await Promise.all([getTranslations("clinic"), resolveClinicStaffBySlug(clinicSlug)]);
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

    const hours = await getQuietHours(staffCtx.clinicId);
    const action = saveQuietHoursAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
    const input = "rounded-md border border-border px-3 py-2 text-sm";

    return (
        <div className="max-w-2xl">
            <PageHeader icon={MoonStar} kicker={staffCtx.clinicName} title={t("quietHours.heading")} description={t("quietHours.prompt")} />
            {saved && (
                <div className="mb-4">
                    <Alert tone="success" title={t("quietHours.saved")} />
                </div>
            )}
            <Card padding="lg">
                <form action={action} className="flex flex-col gap-4">
                    <label className="flex items-center gap-2 text-sm font-medium">
                        <input type="checkbox" name="enabled" defaultChecked={hours.quietStart !== null} />
                        {t("quietHours.enabled")}
                    </label>
                    <div className="flex flex-wrap gap-4">
                        <label className="flex flex-col gap-1 text-sm">
                            {t("quietHours.start")}
                            <input type="time" name="quietStart" defaultValue={hours.quietStart ?? "22:00"} className={input} />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                            {t("quietHours.end")}
                            <input type="time" name="quietEnd" defaultValue={hours.quietEnd ?? "08:00"} className={input} />
                        </label>
                    </div>
                    <p className="text-sm text-text-muted">{t("quietHours.hint")}</p>
                    <SubmitButton className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">{t("quietHours.save")}</SubmitButton>
                </form>
            </Card>
        </div>
    );
}
