import { Search, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PATIENT_ACUITY, type PatientAcuity } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import { listClinicPatients, listDuplicates, type ClinicPatient } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatClinicDate } from "@/lib/format-time";
import { ageInYears, nationalIdKind } from "@/lib/patient-display";
import { PageHeader } from "@/components/ui/page-header";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { AcuityBadge, PatientStatusBadge } from "@/components/patient-badges";
import { can } from "@/lib/staff-access";
import { Alert } from "@/components/ui/alert";

/** The plan's tabs: by status, plus everyone with high acuity. */
const TABS = ["all", "current", "new", "discharged", "highPriority"] as const;
type Tab = (typeof TABS)[number];

const inTab = (p: ClinicPatient, tab: Tab) =>
  tab === "all" ? true : tab === "highPriority" ? p.acuity === "high" : p.status === tab;

const ACUITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

export default async function ClinicPatientsPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients">,
) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const one = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : undefined);
  const query = one("q")?.slice(0, 100) ?? "";
  const tab: Tab = TABS.find((x) => x === one("tab")) ?? "all";
  const acuity: PatientAcuity | undefined = PATIENT_ACUITY.find((x) => x === one("acuity"));

  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }

  if (!can(staffCtx, "viewRecords") && !can(staffCtx, "manageSchedule")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }
  // The search runs in the API, so a full CNIC still finds a masked one.
  const [found, duplicates] = await Promise.all([
    listClinicPatients(staffCtx.clinicId, query),
    listDuplicates(staffCtx.clinicId),
  ]);
  const missingNationalId = found.filter((p) => !p.nationalId).length;
  const patients = found.filter((p) => inTab(p, tab) && (!acuity || p.acuity === acuity));

  const base = `/clinic/${clinicSlug}/patients`;
  const href = (changes: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const next = { q: query || undefined, tab: tab === "all" ? undefined : tab, acuity, ...changes };
    for (const [key, value] of Object.entries(next)) if (value) params.set(key, value);
    return params.size > 0 ? `${base}?${params}` : base;
  };
  const chip = (active: boolean) =>
    `tap-target inline-flex items-center rounded-full border px-3.5 py-1 text-sm font-semibold no-underline transition ${
      active
        ? "border-primary-700 bg-primary-700 text-text-on-primary"
        : "border-border text-text hover:border-primary-500"
    }`;

  return (
    <div>
      <PageHeader icon={Users} kicker="CareConnect" title={t("patientsHeading")} />

      {!query && (duplicates.length > 0 || missingNationalId > 0) && (
        <div className="mb-5">
          <Alert
            tone="warning"
            title={t("duplicates.dataCheck", { duplicates: duplicates.length, missing: missingNationalId })}
            description={
              duplicates.length > 0 && (
                <Link href={`${base}/duplicates`} className="font-semibold underline">
                  {t("duplicates.review")}
                </Link>
              )
            }
          />
        </div>
      )}

      <nav aria-label={t("patientCare.tabsLabel")} className="mb-4 flex flex-wrap gap-x-6 gap-y-2 border-b border-border">
        {TABS.map((x) => {
          const active = x === tab;
          return (
            <Link
              key={x}
              href={href({ tab: x === "all" ? undefined : x })}
              aria-current={active ? "page" : undefined}
              className={`-mb-px border-b-2 pb-2.5 text-sm font-semibold no-underline ${
                active ? "border-primary-700 text-primary-700" : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              {t(`patientCare.tabs.${x}`)}{" "}
              <span className="ms-1 text-xs text-text-faint">{found.filter((p) => inTab(p, x)).length}</span>
            </Link>
          );
        })}
      </nav>

      <Card padding="lg" className="mb-5">
        <form method="get" action={base} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          {tab !== "all" && <input type="hidden" name="tab" value={tab} />}
          {acuity && <input type="hidden" name="acuity" value={acuity} />}
          <label className="flex-1">
            <span className="mb-1 block text-sm font-medium text-text">{t("patientCare.searchLabel")}</span>
            <span className="relative block">
              <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" />
              <input
                type="search"
                name="q"
                defaultValue={query}
                placeholder={t("patientCare.searchPlaceholder")}
                className="tap-target w-full rounded-md border border-border-strong py-2 ps-9 pe-3 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </span>
          </label>
          <button
            type="submit"
            className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
          >
            {t("patientCare.search")}
          </button>
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="me-1 text-sm text-text-muted">{t("patientCare.acuityLabel")}</span>
          <Link href={href({ acuity: undefined })} className={chip(!acuity)} aria-current={!acuity ? "true" : undefined}>
            {t("patientCare.allAcuity")}
          </Link>
          {PATIENT_ACUITY.map((a) => (
            <Link key={a} href={href({ acuity: a })} className={chip(acuity === a)} aria-current={acuity === a ? "true" : undefined}>
              {t(`patientCare.acuity.${a}`)}
            </Link>
          ))}
          {(query || acuity || tab !== "all") && (
            <Link href={base} className="ms-auto text-sm font-semibold text-primary-700">
              {t("patientCare.clearFilters")}
            </Link>
          )}
        </div>
      </Card>

      {found.length === 0 && !query ? (
        <EmptyState icon={Users} title={t("noAppointmentsToday")} />
      ) : (
        <DataTable
          caption={t("patientsHeading")}
          initialSort={{ key: "acuity", direction: "ascending" }}
          empty={<EmptyState icon={Users} title={t("patientCare.noMatches")} />}
          columns={[
            { key: "name", header: t("patientLabel"), sortable: true },
            { key: "mrn", header: t("patientCare.mrnLabel"), sortable: true },
            { key: "nationalId", header: t("patientCare.nationalIdLabel") },
            { key: "acuity", header: t("patientCare.acuityLabel"), sortable: true },
            { key: "status", header: t("patientCare.statusLabel"), sortable: true },
            { key: "doctor", header: t("patientCare.primaryDoctorLabel"), sortable: true },
            { key: "phone", header: t("phoneLabel") },
            { key: "lastVisit", header: t("lastVisitLabel"), sortable: true },
          ]}
          rows={patients.map((p) => {
            const age = ageInYears(p.dob);
            const details = [
              age !== null ? t("patientCare.ageShort", { age }) : null,
              p.gender ? t(`patientCare.genderShort.${p.gender}` as "patientCare.genderShort.male") : null,
            ].filter(Boolean);
            return {
              key: `${p.patientId}-${p.familyMemberId ?? "self"}`,
              sortValues: {
                name: p.fullName,
                mrn: p.mrn,
                // Unset sorts after low, then most recent visit first among equals.
                acuity: (p.acuity ? ACUITY_RANK[p.acuity]! : 3) * 1e13 - new Date(p.lastVisit).getTime() / 1e3,
                status: p.status,
                doctor: p.primaryDoctorName,
                lastVisit: new Date(p.lastVisit),
              },
              cells: {
                name: (
                  <Link
                    href={
                      p.familyMemberId
                        ? `/clinic/${clinicSlug}/patients/${p.patientId}/family/${p.familyMemberId}`
                        : `/clinic/${clinicSlug}/patients/${p.patientId}`
                    }
                    className="flex items-center gap-3 text-text no-underline hover:text-primary-700"
                  >
                    <InitialsAvatar name={p.fullName} size="sm" />
                    <span className="min-w-0">
                      <b className="block font-semibold">{p.fullName}</b>
                      {details.length > 0 && <span className="block text-xs text-text-muted">{details.join(" · ")}</span>}
                      {p.guardianFullName && (
                        <span className="block text-xs font-medium text-primary-700">
                          {t("familyMemberOfLabel", { name: p.guardianFullName })}
                        </span>
                      )}
                    </span>
                  </Link>
                ),
                mrn: <span className="whitespace-nowrap font-medium">{p.mrn}</span>,
                nationalId: p.nationalId ? (
                  <span className="whitespace-nowrap text-text-muted">{p.nationalId}</span>
                ) : (
                  <span className="text-xs text-warning-fg">
                    {t(`patientCare.missing.${nationalIdKind(p.dob)}`)}
                  </span>
                ),
                acuity: p.acuity ? <AcuityBadge acuity={p.acuity} short /> : <span className="text-text-faint">—</span>,
                status: <PatientStatusBadge status={p.status} />,
                doctor: p.primaryDoctorName ?? <span className="text-text-faint">—</span>,
                phone: <span className="whitespace-nowrap text-text-muted">{p.phone ?? "—"}</span>,
                lastVisit: <span className="whitespace-nowrap">{formatClinicDate(p.lastVisit, locale)}</span>,
              },
            };
          })}
        />
      )}
    </div>
  );
}
