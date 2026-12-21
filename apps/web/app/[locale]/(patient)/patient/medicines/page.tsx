import { Pill, PillBottle } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { getMyProfile, getTodaysMedicines, listFamilyMembers } from "@/lib/api/patients";
import { FamilySwitcher, isFor, selectionFrom } from "@/components/family-switcher";
import { TodaysMedicines } from "@/components/todays-medicines";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";

/** Every medicine the patient and their family are on: today's doses to take, and what's left of each. */
export default async function PatientMedicinesPage(props: PageProps<"/[locale]/patient/medicines">) {
  const { locale } = await props.params;
  const sp = await props.searchParams;
  const [t, tp, profile, family, medicines] = await Promise.all([
    getTranslations("patient.medicines"),
    getTranslations("patient"),
    getMyProfile(),
    listFamilyMembers(),
    getTodaysMedicines(),
  ]);
  const selection = selectionFrom(sp.for, family);
  const shown = medicines.filter((m) => isFor(selection, m));
  const low = shown.filter((m) => m.supply?.status === "low" || m.supply?.status === "out");
  const counted = shown.some((m) => m.supply);

  return (
    <div>
      <PageHeader icon={Pill} kicker="CareConnect" title={t("pageHeading")} />
      <FamilySwitcher path="/patient/medicines" selection={selection} selfName={profile?.fullName} family={family} />
      {low.length > 0 && (
        <div data-running-low={low.length}>
          <Alert
            tone="warning"
            title={t("supply.lowTitle", { count: low.length })}
            description={
              <ul>
                {low.map((m) => (
                  <li key={m.id}>
                    <bdi className="font-semibold">{m.drugName}</bdi>
                    {": "}
                    {m.supply!.status === "out" ? t("supply.out") : t("supply.lowFor", { count: m.supply!.daysLeft ?? 0 })}
                  </li>
                ))}
              </ul>
            }
          />
        </div>
      )}
      {shown.length > 0 ? (
        <TodaysMedicines locale={locale} medicines={shown} selfName={profile?.fullName ?? null} withSupply />
      ) : (
        <Card padding="lg">
          <EmptyState icon={PillBottle} title={tp("home.noMedicines")} />
        </Card>
      )}
      {shown.length > 0 && <p className="mt-4 max-w-2xl text-xs text-text-muted">{t(counted ? "supply.estimate" : "supply.explain")}</p>}
    </div>
  );
}
