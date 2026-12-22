import { ChevronRight, FlaskConical, Search } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/routing";
import { listMyLabReports } from "@/lib/api/labs";
import { getMyProfile, listFamilyMembers } from "@/lib/api/patients";
import { formatClinicDay } from "@/lib/format-time";
import { STATUS_TONE } from "@/lib/labs";
import { FamilySwitcher, isFor, selectionFrom } from "@/components/family-switcher";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs } from "@/components/ui/tabs";

/** Lab reports the patient's and their family's clinics have typed in, newest first. */
export default async function PatientLabsPage(props: PageProps<"/[locale]/patient/labs">) {
  const { locale } = await props.params;
  const sp = await props.searchParams;
  const [t, profile, family, reports] = await Promise.all([
    getTranslations("labs"),
    getMyProfile(),
    listFamilyMembers(),
    listMyLabReports(),
  ]);
  const selection = selectionFrom(sp.for, family);
  const query = typeof sp.q === "string" ? sp.q.trim() : "";
  const view = sp.view === "test" ? "test" : "date";
  const hrefFor = (v: string) => {
    const params = new URLSearchParams();
    if (sp.for === selection) params.set("for", selection);
    if (query) params.set("q", query);
    if (v === "test") params.set("view", "test");
    const s = params.toString();
    return `/patient/labs${s ? `?${s}` : ""}`;
  };
  const theirs = reports.filter((r) => isFor(selection, r));
  const shown = theirs.filter((r) =>
    [r.testName, r.labName, r.practiceName].some((text) => text?.toLowerCase().includes(query.toLowerCase())),
  );
  const monthOf = (day: string) =>
    new Date(`${day.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(intlLocale(locale), {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  // By date: a heading per month, newest first. By test: each test's reports together, newest first.
  const groups = new Map<string, typeof shown>();
  for (const r of shown) {
    const key = view === "test" ? r.testName.trim().toLowerCase() : r.reportedOn.slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const headingOf = (key: string, list: typeof shown) => (view === "test" ? list[0]!.testName : monthOf(key));

  return (
    <div className="max-w-3xl">
      <PageHeader icon={FlaskConical} kicker="CareConnect" title={t("heading")} />
      <FamilySwitcher path="/patient/labs" selection={selection} selfName={profile?.fullName} family={family} />
      {theirs.length > 0 && (
        <Tabs
          label={t("viewLabel")}
          active={view}
          items={[
            { key: "date", label: t("byDate"), href: hrefFor("date") },
            { key: "test", label: t("byTest"), href: hrefFor("test") },
          ]}
        />
      )}
      {theirs.length > 0 && (
        <form role="search" className="mb-4 flex gap-2">
          {sp.for === selection && <input type="hidden" name="for" value={selection} />}
          {view === "test" && <input type="hidden" name="view" value="test" />}
          <input
            type="search"
            name="q"
            defaultValue={query}
            aria-label={t("search")}
            placeholder={t("search")}
            className="tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
          />
          <button
            type="submit"
            aria-label={t("search")}
            className="tap-target inline-flex items-center justify-center rounded-md border border-border-strong bg-surface px-3 text-text hover:bg-surface-muted"
          >
            <Search aria-hidden className="size-4" />
          </button>
        </form>
      )}
      {shown.length === 0 ? (
        <Card padding="lg">
          <EmptyState
            icon={FlaskConical}
            title={query ? t("noMatch", { query }) : t("empty")}
            description={query ? undefined : t("emptyHint")}
            action={
              query ? undefined : (
                <Link href="/patient/vault" className="tap-target inline-flex items-center text-sm font-semibold text-primary-700">
                  {t("openVault")}
                </Link>
              )
            }
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-5">
          {[...groups].map(([key, list]) => (
            <section key={key}>
              <h2 dir="auto" className="mb-2 text-xs font-semibold tracking-wide text-text-muted uppercase rtl:text-right rtl:leading-loose">
                {headingOf(key, list)}
              </h2>
              <ul className="flex flex-col gap-3">
                {list.map((r) => (
                  <li key={r.id} data-report={r.testName}>
                    <Link href={`/patient/labs/${r.id}`} className="block no-underline">
                      <Card interactive>
                        <div className="flex items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <p dir="auto" className="font-semibold text-text rtl:text-right">
                              {r.testName}
                            </p>
                            <p className="mt-0.5 text-xs text-text-muted">
                              {[formatClinicDay(r.reportedOn, locale), r.labName ?? r.practiceName].join(" · ")}
                            </p>
                            {family.length > 0 && selection === "all" && <p className="mt-0.5 text-xs text-text-muted">{r.forName}</p>}
                          </div>
                          <Badge tone={STATUS_TONE[r.status]}>
                            {r.status === "review" ? t("outside", { count: r.outsideCount }) : t(`status.${r.status}`)}
                          </Badge>
                          <ChevronRight aria-hidden className="size-4 shrink-0 text-text-muted rtl:rotate-180" />
                        </div>
                      </Card>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
