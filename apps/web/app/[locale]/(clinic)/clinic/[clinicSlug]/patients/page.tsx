import { Download, Search, Star, UserPlus, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PATIENT_ACUITY, PATIENT_PAYER } from "@careconnect/shared-types";
import { patientListQuerySchema, type PatientListQuery } from "@careconnect/validation";
import { Link } from "@/i18n/navigation";
import { listClinicPatients, listDuplicates, patientListQuery, type ClinicPatient } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatClinicDate } from "@/lib/format-time";
import { ageInYears, isStaleVitals } from "@/lib/patient-display";
import { PageHeader } from "@/components/ui/page-header";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/overlay";
import { Alert } from "@/components/ui/alert";
import { AcuityBadge, PatientStatusBadge } from "@/components/patient-badges";
import { AddPatientFields } from "@/components/add-patient-fields";
import { DataQualityBanner } from "@/components/data-quality-banner";
import { PatientSidePanel } from "@/components/patient-side-panel";
import { addPatientAction, togglePatientFavoriteAction } from "../../../actions";
import { can } from "@/lib/staff-access";

/** The plan's tabs: by status, plus everyone with high acuity. */
const TABS = ["all", "current", "new", "discharged", "highPriority"] as const;
type Tab = (typeof TABS)[number];

const inTab = (p: ClinicPatient, tab: Tab) =>
  tab === "all" ? true : tab === "highPriority" ? p.acuity === "high" : p.status === tab;

const ACUITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };
const keyOf = (p: { patientId: string; familyMemberId: string | null }) => `${p.patientId}:${p.familyMemberId ?? ""}`;

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

export default async function ClinicPatientsPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients">,
) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const raw = Object.fromEntries(
    Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""),
  );
  // Anything malformed in the address (a hand-typed age) is just ignored.
  const parsed = patientListQuerySchema.safeParse(raw);
  const filters: PatientListQuery = parsed.success ? parsed.data : { q: raw.q?.slice(0, 100) };
  const tab: Tab = TABS.find((x) => x === filters.tab) ?? "all";
  const panelKey = typeof sp.panel === "string" ? sp.panel : undefined;

  const [t, staffCtx] = await Promise.all([getTranslations("clinic"), resolveClinicStaffBySlug(clinicSlug)]);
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
  const canAdd = can(staffCtx, "manageSchedule") || can(staffCtx, "editRecords");
  const canExport = can(staffCtx, "exportData");

  // Everything (for the data check and the filter choices), and what the
  // filters match before the tab (for the tab counts). Filtering happens in
  // the API, so the CSV export matches exactly.
  const { tab: _tab, ...withoutTab } = filters;
  void _tab;
  const filtered = Object.keys(withoutTab).length > 0;
  const [everyone, duplicates] = await Promise.all([
    listClinicPatients(staffCtx.clinicId),
    listDuplicates(staffCtx.clinicId),
  ]);
  const matching = filtered ? await listClinicPatients(staffCtx.clinicId, withoutTab) : everyone;
  const patients = matching.filter((p) => inTab(p, tab));

  const doctors = [
    ...new Map(
      everyone.filter((p) => p.primaryDoctorId).map((p) => [p.primaryDoctorId!, p.primaryDoctorName ?? "—"]),
    ),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  const cities = [...new Set(everyone.map((p) => p.city?.trim()).filter((c): c is string => !!c))].sort();
  const households = everyone
    .filter((p) => !p.familyMemberId)
    .map((p) => ({ patientId: p.patientId, fullName: p.fullName, mrn: p.mrn }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  const missingNationalId = everyone.filter((p) => !p.nationalId).length;
  const staleVitals = everyone.filter((p) => isStaleVitals(p)).length;

  const base = `/clinic/${clinicSlug}/patients`;
  const href = (changes: Partial<Record<keyof PatientListQuery | "panel", string | undefined>>) => {
    const next: Record<string, string | undefined> = {
      ...Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, v === undefined ? undefined : String(v)])),
      tab: tab === "all" ? undefined : tab,
      panel: panelKey,
      ...changes,
    };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) if (value) params.set(key, value);
    return params.size > 0 ? `${base}?${params}` : base;
  };
  const chip = (active: boolean) =>
    `tap-target inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-sm font-semibold no-underline transition ${
      active ? "border-primary-700 bg-primary-700 text-text-on-primary" : "border-border text-text hover:border-primary-500"
    }`;
  const toggleFavorite = togglePatientFavoriteAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const addPatient = addPatientAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const [panelPatientId, panelFamilyMemberId] = (panelKey ?? "").split(":");

  return (
    <div>
      <PageHeader
        icon={Users}
        kicker="CareConnect"
        title={t("patientsHeading")}
        description={t("patientList.prompt")}
      />

      {(duplicates.length > 0 || missingNationalId > 0 || staleVitals > 0) && (
        <DataQualityBanner
          storageKey={`careconnect.dataCheck.${clinicSlug}`}
          signature={`${duplicates.length}-${missingNationalId}-${staleVitals}`}
          message={t("patientList.dataCheck", {
            duplicates: duplicates.length,
            missing: missingNationalId,
            stale: staleVitals,
          })}
          reviewHref={`${base}/issues`}
          reviewLabel={t("patientList.reviewIssues")}
          dismissLabel={t("patientList.dismiss")}
        />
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
              <span className="ms-1 text-xs text-text-faint">{matching.filter((p) => inTab(p, x)).length}</span>
            </Link>
          );
        })}
      </nav>

      <Card padding="lg" className="mb-5">
        <form method="get" action={base} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end">
          {tab !== "all" && <input type="hidden" name="tab" value={tab} />}
          {filters.acuity && <input type="hidden" name="acuity" value={filters.acuity} />}
          {filters.favorites && <input type="hidden" name="favorites" value="1" />}
          <label className="sm:col-span-2 lg:col-span-1">
            <span className="mb-1 block text-sm font-medium text-text">{t("patientCare.searchLabel")}</span>
            <span className="relative block">
              <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" />
              <input
                type="search"
                name="q"
                defaultValue={filters.q ?? ""}
                placeholder={t("patientCare.searchPlaceholder")}
                className={`${inputClasses} ps-9`}
              />
            </span>
          </label>
          <label>
            <span className="mb-1 block text-sm font-medium text-text">{t("patientList.provider")}</span>
            <select name="doctorId" defaultValue={filters.doctorId ?? ""} className={inputClasses}>
              <option value="">{t("patientList.allProviders")}</option>
              {doctors.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-medium text-text">{t("patientCare.payerLabel")}</span>
            <select name="payer" defaultValue={filters.payer ?? ""} className={inputClasses}>
              <option value="">{t("patientList.allPayers")}</option>
              {PATIENT_PAYER.map((p) => (
                <option key={p} value={p}>
                  {t(`patientCare.payers.${p}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-sm font-medium text-text">{t("patientCare.cityLabel")}</span>
            <select name="city" defaultValue={filters.city ?? ""} className={inputClasses}>
              <option value="">{t("patientList.allCities")}</option>
              {cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="min-w-0">
            <legend className="mb-1 block text-sm font-medium text-text">{t("patientList.ageRange")}</legend>
            <span className="flex items-center gap-1.5">
              <input type="number" name="ageMin" min={0} max={130} defaultValue={filters.ageMin} aria-label={t("patientList.ageFrom")} className={`${inputClasses} w-20`} />
              <span aria-hidden>–</span>
              <input type="number" name="ageMax" min={0} max={130} defaultValue={filters.ageMax} aria-label={t("patientList.ageTo")} className={`${inputClasses} w-20`} />
            </span>
          </fieldset>
          <button
            type="submit"
            className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 lg:col-start-5"
          >
            {t("patientCare.search")}
          </button>
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="me-1 text-sm text-text-muted">{t("patientCare.acuityLabel")}</span>
          <Link href={href({ acuity: undefined })} className={chip(!filters.acuity)} aria-current={!filters.acuity ? "true" : undefined}>
            {t("patientCare.allAcuity")}
          </Link>
          {PATIENT_ACUITY.map((a) => (
            <Link key={a} href={href({ acuity: a })} className={chip(filters.acuity === a)} aria-current={filters.acuity === a ? "true" : undefined}>
              {t(`patientCare.acuity.${a}`)}
            </Link>
          ))}
          <span aria-hidden className="mx-1 h-5 w-px bg-border" />
          <Link
            href={href({ favorites: filters.favorites ? undefined : "1" })}
            className={chip(!!filters.favorites)}
            aria-current={filters.favorites ? "true" : undefined}
          >
            <Star aria-hidden className="size-3.5" />
            {t("patientList.favorites")}
          </Link>
          {(filtered || tab !== "all") && (
            <Link href={panelKey ? `${base}?panel=${panelKey}` : base} className="ms-auto text-sm font-semibold text-primary-700">
              {t("patientCare.clearFilters")}
            </Link>
          )}
        </div>
      </Card>

      <div className={panelKey ? "grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]" : ""}>
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-sm text-text-muted">
              <b className="text-text">{t("patientList.count", { count: patients.length })}</b>{" "}
              {filtered || tab !== "all" ? t("patientList.matchFilters") : ""} · {t("patientList.sortedByAcuity")}
            </p>
            {canExport && (
              <a
                href={`${base}/export${patientListQuery({ ...withoutTab, tab: tab === "all" ? undefined : tab })}`}
                download
                className="tap-target inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold text-text no-underline hover:border-primary-500"
              >
                <Download aria-hidden className="size-4" />
                {t("patientList.export")}
              </a>
            )}
            {canAdd && (
              <Modal
                trigger={
                  <>
                    <UserPlus aria-hidden className="size-4" />
                    {t("addPatient.title")}
                  </>
                }
                triggerVariant="primary"
                title={t("addPatient.title")}
                description={t("addPatient.prompt")}
                formAction={addPatient}
                submitLabel={t("addPatient.submit")}
                size="lg"
              >
                <AddPatientFields households={households} />
              </Modal>
            )}
          </div>

          <DataTable
            caption={t("patientsHeading")}
            initialSort={{ key: "acuity", direction: "ascending" }}
            empty={<EmptyState icon={Users} title={everyone.length === 0 ? t("noAppointmentsToday") : t("patientCare.noMatches")} />}
            columns={[
              { key: "star", header: "" },
              { key: "name", header: t("patientLabel"), sortable: true },
              { key: "mrn", header: t("patientCare.mrnLabel"), sortable: true },
              { key: "acuity", header: t("patientCare.acuityLabel"), sortable: true },
              { key: "status", header: t("patientCare.statusLabel"), sortable: true },
              { key: "doctor", header: t("patientCare.primaryDoctorLabel"), sortable: true },
              { key: "payer", header: t("patientCare.payerLabel"), sortable: true },
              { key: "lastVisit", header: t("lastVisitLabel"), sortable: true },
            ]}
            rows={patients.map((p) => {
              const age = ageInYears(p.dob);
              const details = [
                age !== null ? t("patientCare.ageShort", { age }) : null,
                p.gender ? t(`patientCare.genderShort.${p.gender}` as "patientCare.genderShort.male") : null,
                p.city,
              ].filter(Boolean);
              const selected = panelKey === keyOf(p);
              return {
                key: keyOf(p),
                sortValues: {
                  name: p.fullName,
                  mrn: p.mrn,
                  // Unset sorts after low; then most recent visit first among equals.
                  acuity:
                    (p.acuity ? ACUITY_RANK[p.acuity]! : 3) * 1e13 -
                    (p.lastVisit ? new Date(p.lastVisit).getTime() / 1e3 : 0),
                  status: p.status,
                  doctor: p.primaryDoctorName,
                  payer: p.payer,
                  lastVisit: p.lastVisit ? new Date(p.lastVisit) : null,
                },
                cells: {
                  star: (
                    <form action={toggleFavorite}>
                      <input type="hidden" name="subject" value={keyOf(p)} />
                      <input type="hidden" name="favorite" value={p.favorite ? "0" : "1"} />
                      <button
                        type="submit"
                        aria-label={p.favorite ? t("patientList.unstar", { name: p.fullName }) : t("patientList.star", { name: p.fullName })}
                        aria-pressed={p.favorite}
                        className="tap-target inline-flex items-center justify-center rounded-md p-1 text-text-faint hover:text-warning-fg"
                      >
                        <Star aria-hidden className={`size-4 ${p.favorite ? "fill-warning-fg text-warning-fg" : ""}`} />
                      </button>
                    </form>
                  ),
                  name: (
                    <Link
                      href={href({ panel: keyOf(p) })}
                      aria-current={selected ? "true" : undefined}
                      className={`flex items-center gap-3 no-underline hover:text-primary-700 ${selected ? "text-primary-700" : "text-text"}`}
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
                  acuity: p.acuity ? <AcuityBadge acuity={p.acuity} short /> : <span className="text-text-faint">—</span>,
                  status: <PatientStatusBadge status={p.status} />,
                  doctor: p.primaryDoctorName ?? <span className="text-text-faint">—</span>,
                  payer: p.payer ? t(`patientCare.payers.${p.payer}`) : <span className="text-text-faint">—</span>,
                  lastVisit: p.lastVisit ? (
                    <span className="whitespace-nowrap">{formatClinicDate(p.lastVisit, locale)}</span>
                  ) : (
                    <span className="text-xs text-text-muted">{t("patientList.notSeenYet")}</span>
                  ),
                },
              };
            })}
          />
        </div>

        {panelKey && panelPatientId && (
          <aside aria-label={t("panel.heading")}>
            <PatientSidePanel
              locale={locale}
              clinicSlug={clinicSlug}
              clinicId={staffCtx.clinicId}
              patientId={panelPatientId}
              familyMemberId={panelFamilyMemberId || null}
              closeHref={href({ panel: undefined })}
              canViewClinical={can(staffCtx, "viewRecords")}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
