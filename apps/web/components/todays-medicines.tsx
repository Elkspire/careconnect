import { Check, Pill, TriangleAlert } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { TodaysMedicine } from "@/lib/api/patients";
import { formatClinicDay, formatClinicTime } from "@/lib/format-time";
import { adherenceBadge, scheduleText, slotName } from "@/lib/medicines";
import { clearMedicineSupplyAction, saveMedicineSupplyAction, setDoseTakenAction } from "@/app/[locale]/(patient)/actions";
import { Link } from "@/i18n/navigation";
import { MedicineSupplyModal } from "@/components/medicine-supply";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { SubmitButton } from "@/components/ui/submit-button";

const low = (m: TodaysMedicine) => m.supply?.status === "low" || m.supply?.status === "out";

/**
 * Home's "Today's medicines", and the Medicines page: each of today's doses, for the patient and
 * their family, to check off as they're taken. The clinic sees how many
 * were checked off as adherence on the record's Medications tab.
 */
export async function TodaysMedicines({
  locale,
  medicines,
  selfName,
  withSupply = false,
}: {
  locale: string;
  medicines: TodaysMedicine[];
  selfName: string | null;
  /** What's left of each, and counting it again. Off (Home): only which are running low. */
  withSupply?: boolean;
}) {
  const t = await getTranslations("patient.medicines");
  const tm = await getTranslations("medicines");
  const action = setDoseTakenAction.bind(null, locale);
  // The patient's own first, then each family member's.
  const people = [...new Map(medicines.map((m) => [m.familyMemberId ?? "", m.forName])).entries()];
  const showNames = people.length > 1 || people[0]?.[0] !== "";

  return (
    <Card as="section" padding="lg" className="mt-6">
      <div className="mb-4 flex items-center gap-2">
        <Pill aria-hidden className="size-5 text-primary-700" />
        <h2 className="text-base font-bold text-text">{t("heading")}</h2>
      </div>
      <div className="flex flex-col gap-5">
        {people.map(([key, forName]) => (
          <div key={key} data-medicines-for={forName}>
            {showNames && (
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-text-muted uppercase rtl:leading-loose">
                {key === "" ? (selfName ?? forName) : forName}
              </h3>
            )}
            <ul className="flex flex-col divide-y divide-border">
              {medicines
                .filter((m) => (m.familyMemberId ?? "") === key)
                .map((m) => {
                  const badge = adherenceBadge(tm, m.adherence);
                  return (
                    <li key={m.id} data-medicine={m.drugName} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p dir="auto" className="font-semibold text-text rtl:text-right">
                          {m.drugName}
                          {m.dose && (
                            <span className="font-normal text-text-muted">
                              {" · "}
                              <bdi dir="auto">{m.dose}</bdi>
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-text-muted rtl:leading-loose">
                          {[scheduleText(tm, locale, m), m.timing && tm(`timing.${m.timing}`), t("from", { practice: m.practiceName })]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        {m.adherence.status === "measured" && (
                          <p className="mt-1 text-xs text-text-muted">
                            {t("lastThirtyDays")} <Badge tone={badge.tone}>{badge.label}</Badge>
                          </p>
                        )}
                        {m.frequency !== "as_needed" && (withSupply || low(m)) && (
                          <div data-supply={m.supply?.status ?? "none"} className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
                            {low(m) && (
                              <Badge tone={m.supply!.status === "out" ? "red" : "orange"} icon={TriangleAlert}>
                                {m.supply!.status === "out" ? t("supply.out") : t("supply.lowFor", { count: m.supply!.daysLeft ?? 0 })}
                              </Badge>
                            )}
                            {!withSupply ? (
                              <Link href="/patient/medicines" className="font-semibold text-primary-700">
                                {t("supply.see")}
                              </Link>
                            ) : (
                              <>
                                {m.supply && (
                                  <span>
                                    {t("supply.left", { count: m.supply.unitsLeft })}
                                    {m.supply.status !== "out" && m.supply.runsOutOn
                                      ? ` · ${t("supply.until", { date: formatClinicDay(m.supply.runsOutOn, locale) })}`
                                      : m.supply.status === "covers_course"
                                        ? ` · ${t("supply.coversCourse")}`
                                        : ""}
                                  </span>
                                )}
                                <MedicineSupplyModal
                                  drugName={m.drugName}
                                  supply={m.supply}
                                  action={saveMedicineSupplyAction.bind(null, locale, m.id)}
                                />
                                {m.supply && (
                                  <form action={clearMedicineSupplyAction.bind(null, locale, m.id)}>
                                    <SubmitButton
                                      aria-label={t("supply.stopLabel", { name: m.drugName })}
                                      className="tap-target inline-flex items-center text-xs font-semibold text-text-muted hover:text-text"
                                    >
                                      {t("supply.stop")}
                                    </SubmitButton>
                                  </form>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {m.frequency === "as_needed" ? (
                          <span className="text-sm text-text-muted">{t("asNeeded")}</span>
                        ) : m.slots.length === 0 ? (
                          <span className="text-sm text-text-muted">{t("notToday")}</span>
                        ) : (
                          m.slots.map(({ slot, takenAt }) => {
                            const label = slotName(tm, m.timesPerDay ?? 1, slot);
                            return (
                              <form key={slot} action={action} data-slot={slot}>
                                <input type="hidden" name="medicationId" value={m.id} />
                                <input type="hidden" name="slot" value={slot} />
                                <input type="hidden" name="taken" value={takenAt ? "0" : "1"} />
                                {takenAt ? (
                                  <SubmitButton
                                    aria-label={t("undoLabel", { dose: label, time: formatClinicTime(takenAt, locale) })}
                                    className="tap-target inline-flex items-center gap-1.5 rounded-md border border-success-fg/30 bg-success-bg px-3 py-2 text-sm font-semibold text-success-fg"
                                  >
                                    <Check aria-hidden className="size-4" />
                                    {t("taken", { dose: label, time: formatClinicTime(takenAt, locale) })}
                                  </SubmitButton>
                                ) : (
                                  <SubmitButton className="tap-target inline-flex items-center rounded-md bg-primary-700 px-3 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
                                    {t("take", { dose: label })}
                                  </SubmitButton>
                                )}
                              </form>
                            );
                          })
                        )}
                      </div>
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}
