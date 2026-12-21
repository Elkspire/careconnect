import { CalendarCheck, CalendarClock, ClipboardList, FolderHeart, House, MapPin, Pill, Search, UserX, Users } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { intlLocale, type AppLocale } from "@/i18n/routing";
import { getMyProfile, getTodaysMedicines, listFamilyMembers } from "@/lib/api/patients";
import { listMyAppointments, type MyAppointment } from "@/lib/api/booking";
import { clinicTodayIso, formatClinicTime } from "@/lib/format-time";
import { InitialsAvatar } from "@/components/ui/avatar";
import { StatusBadge } from "@/components/ui/status-badge";
import { InstallApp } from "@/components/install-app";
import { listVaultRecords } from "@/lib/api/vault";
import { PushNotifications } from "@/components/push-notifications";
import { TodaysMedicines } from "@/components/todays-medicines";
import { PageHeader } from "@/components/ui/page-header";
import { StatGrid, StatTile } from "@/components/ui/stat-tile";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { FormField } from "@/components/ui/form-field";
import { saveProfileAction } from "../actions";
import { SubmitButton } from "@/components/ui/submit-button";
import { LanguageSelectField } from "@/components/language-select-field";

const UPCOMING_STATUSES = ["requested", "booked", "checked_in"];

/** Whose home it shows: everyone (the default with a family), "me", or one family member's id. */
type Selection = "all" | "me" | string;
const isFor = (selection: Selection, item: { familyMemberId: string | null }) =>
  selection === "all" || (selection === "me" ? !item.familyMemberId : item.familyMemberId === selection);

const pill = (active: boolean) =>
  `tap-target inline-flex shrink-0 items-center gap-2 rounded-full border py-1 ps-1 pe-3.5 text-sm font-semibold no-underline transition ${
    active ? "border-primary-700 bg-primary-700 text-text-on-primary" : "border-border bg-surface text-text hover:border-primary-500"
  }`;

export default async function PatientDashboardPage(props: PageProps<"/[locale]/patient">) {
  const { locale } = await props.params;
  const sp = await props.searchParams;
  const profileError = sp.profileError;
  const [t, tPre, tOnboarding, tAccount, tVisit, profile, familyMembers, appointments, records, medicines] = await Promise.all([
    getTranslations("patient"),
    getTranslations("preVisit"),
    getTranslations("onboarding"),
    getTranslations("account"),
    getTranslations("visitTypes"),
    getMyProfile(),
    listFamilyMembers(),
    listMyAppointments(),
    listVaultRecords(),
    getTodaysMedicines(),
  ]);
  const action = saveProfileAction.bind(null, locale);

  // The family switcher: an unknown id (a removed family member) shows everyone.
  const asked = typeof sp.for === "string" ? sp.for : undefined;
  const selection: Selection =
    asked === "me" || familyMembers.some((m) => m.id === asked) ? asked! : familyMembers.length > 0 ? "all" : "me";
  const memberName = new Map(familyMembers.map((m) => [m.id, m.fullName]));
  const whose = (item: { familyMemberId: string | null }) =>
    item.familyMemberId ? (memberName.get(item.familyMemberId) ?? t("forFamilyMember")) : (profile?.fullName ?? t("forSelf"));

  // A server component renders once per request, so "now" is this request.
  const now = new Date().getTime();
  const allUpcoming = appointments.filter((a) => UPCOMING_STATUSES.includes(a.status) && new Date(a.scheduledEnd).getTime() > now);
  const upcoming = allUpcoming
    .filter((a) => isFor(selection, a))
    .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart));
  const next = upcoming[0];
  const shownMedicines = medicines.filter((m) => isFor(selection, m));

  // "Today, 4:30 PM", "Tomorrow, …" or "Monday 21 Dec, …", in Pakistan time.
  const when = (appt: MyAppointment) => {
    const day = clinicTodayIso(new Date(appt.scheduledStart));
    const time = formatClinicTime(appt.scheduledStart, locale);
    if (day === clinicTodayIso()) return t("home.todayAt", { time });
    if (day === clinicTodayIso(new Date(now + 864e5))) return t("home.tomorrowAt", { time });
    const date = new Date(appt.scheduledStart).toLocaleDateString(intlLocale(locale), {
      timeZone: "Asia/Karachi",
      weekday: "long",
      day: "numeric",
      month: "short",
    });
    return t("home.dayAt", { date, time });
  };

  const people: { key: Selection; name: string; detail?: string }[] = [
    { key: "all", name: t("home.everyone") },
    { key: "me", name: profile?.fullName ?? t("forSelf"), detail: t("home.me") },
    ...familyMembers.map((m) => ({
      key: m.id,
      name: m.fullName,
      detail: t(`relationship.${m.relationship}` as "relationship.child"),
    })),
  ];

  return (
    <div>
      <PageHeader icon={House} kicker="CareConnect" title={t("homeHeading")} />

      {profile && familyMembers.length > 0 && (
        <nav aria-label={t("home.switcherLabel")} className="-mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-1">
          {people.map((person) => {
            const active = person.key === selection;
            return (
              <Link
                key={person.key}
                href={person.key === "all" ? "/patient" : `/patient?for=${person.key}`}
                aria-current={active ? "page" : undefined}
                className={pill(active)}
                data-person={person.key}
              >
                {person.key === "all" ? (
                  <span className={`inline-flex size-7 items-center justify-center rounded-full ${active ? "bg-white/20" : "bg-primary-50 text-primary-700"}`}>
                    <Users aria-hidden className="size-4" />
                  </span>
                ) : (
                  <InitialsAvatar name={person.name} size="sm" />
                )}
                <span className="whitespace-nowrap">
                  {person.name}
                  {person.detail && (
                    <span className={`ms-1.5 text-xs font-normal ${active ? "text-text-on-primary/80" : "text-text-muted"}`}>{person.detail}</span>
                  )}
                </span>
              </Link>
            );
          })}
        </nav>
      )}

      {profile && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
          <div data-next-appointment={next?.id ?? ""}>
          <Card as="section" padding="lg">
            <div className="mb-4 flex items-center gap-2">
              <CalendarClock aria-hidden className="size-5 text-primary-700" />
              <h2 className="text-base font-bold text-text">{t("home.nextAppointment")}</h2>
            </div>
            {next ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-display text-xl font-bold text-text">{when(next)}</p>
                  <StatusBadge kind="appointment" status={next.status} label={t(`status.${next.status}` as "status.booked")} />
                </div>
                <p className="text-sm font-semibold text-text">{next.practitionerFullName}</p>
                <p className="flex items-start gap-1.5 text-sm text-text-muted">
                  <MapPin aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {next.visitType === "home" && next.visitAddress
                      ? t("visitAt", { address: next.visitAddress })
                      : [next.clinicName, next.clinicArea, next.clinicCity].filter(Boolean).join(", ")}
                  </span>
                </p>
                <p className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                  <span className="rounded-full bg-primary-50 px-2 py-0.5 font-semibold text-primary-800">{tVisit(next.visitType)}</span>
                  {(selection === "all" || selection !== "me") && <span>{t("home.forWhom", { name: whose(next) })}</span>}
                </p>
                {next.status === "requested" && <p className="text-xs text-warning-fg">{t("awaitingConfirmation")}</p>}
                <Link
                  href={`/patient/appointments/${next.id}/form`}
                  className="tap-target mt-1 inline-flex w-fit items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm font-semibold text-primary-700 no-underline transition hover:border-primary-500"
                >
                  <ClipboardList aria-hidden className="size-4" />
                  {next.preVisitSentAt ? tPre("sentChange") : tPre("fill")}
                </Link>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3">
                  <Link href="/patient/appointments" className="text-sm font-semibold text-primary-700">
                    {upcoming.length > 1 ? t("home.moreUpcoming", { count: upcoming.length - 1 }) : t("home.allAppointments")}
                  </Link>
                  <Link href="/directory" className="text-sm font-semibold text-primary-700">
                    {t("home.bookAnother")}
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <p className="text-sm text-text-muted">
                  {selection === "all" || selection === "me" ? t("home.noUpcoming") : t("home.noUpcomingFor", { name: memberName.get(selection) ?? "" })}
                </p>
                <Link
                  href="/directory"
                  className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                >
                  <Search aria-hidden className="size-4" />
                  {t("findDoctor")}
                </Link>
              </div>
            )}
          </Card>
          </div>

          <div id="medicines" className="scroll-mt-24 [&>section]:mt-0">
            {shownMedicines.length > 0 ? (
              <TodaysMedicines locale={locale} medicines={shownMedicines} selfName={profile.fullName} />
            ) : (
              <Card as="section" padding="lg">
                <div className="mb-2 flex items-center gap-2">
                  <Pill aria-hidden className="size-5 text-primary-700" />
                  <h2 className="text-base font-bold text-text">{t("medicines.heading")}</h2>
                </div>
                <p className="text-sm text-text-muted">{t("home.noMedicines")}</p>
              </Card>
            )}
          </div>
        </div>
      )}

      <InstallApp />

      <div className="mt-6">
        <StatGrid>
          <StatTile icon={CalendarCheck} value={allUpcoming.length} label={t("appointmentsHeading")} />
          <StatTile icon={Users} value={familyMembers.length} label={t("familyMembersHeading")} />
          <StatTile icon={FolderHeart} value={records.length} label={t("vaultHeading")} />
        </StatGrid>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card padding="lg">
          {!profile && (
            <div className="mb-5">
              <Alert tone="warning" title={t("createProfilePrompt")} />
            </div>
          )}
          {profileError && (
            <div className="mb-5">
              <Alert
                tone="danger"
                title={
                  profileError === "nationalId"
                    ? t("nationalIdInvalid")
                    : profileError === "phone"
                      ? t("phoneInvalid")
                      : profileError === "email"
                        ? t("emailInvalid")
                        : t("profileSaveError")
                }
              />
            </div>
          )}
          {profile && (
            <p className="mb-4 text-sm text-text-muted">
              {t("mrnLabel")} <b className="font-semibold text-text">{profile.mrn}</b>
            </p>
          )}

          <form action={action} className="flex flex-col gap-4">
            <FormField label={t("fullNameLabel")}>
              <input
                type="text"
                name="fullName"
                required
                defaultValue={profile?.fullName}
                className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </FormField>
            <FormField label={t("mobileLabel")} hint={t("mobileHint")}>
              <input
                type="tel"
                name="phone"
                inputMode="tel"
                autoComplete="tel"
                placeholder="0300 1234567"
                defaultValue={profile?.phone ?? ""}
                className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </FormField>
            <FormField label={t("contactEmailLabel")} hint={t("contactEmailHint")}>
              <input
                type="email"
                name="email"
                autoComplete="email"
                placeholder="name@example.com"
                defaultValue={profile?.email ?? ""}
                className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </FormField>
            <FormField label={t("cnicLabel")} hint={t("cnicHint")}>
              <input
                type="text"
                name="nationalId"
                inputMode="numeric"
                autoComplete="off"
                placeholder="00000-0000000-0"
                defaultValue={profile?.nationalId ?? ""}
                className="tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </FormField>
            <LanguageSelectField
              name="preferredLanguage"
              label={t("preferredLanguageLabel")}
              // The site's current language, not the saved one: the two are
              // kept in sync (see saveLocaleAction), and this way Settings
              // can never disagree with the header.
              defaultValue={locale as AppLocale}
            />
            <SubmitButton
              className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
            >
              {t("saveProfile")}
            </SubmitButton>
          </form>
        </Card>

        <Card padding="lg">
          <h4 className="mb-3 text-sm font-semibold uppercase tracking-wide text-text-muted">
            {t("preferencesHeading")}
          </h4>
          <PushNotifications />
          <div className="mt-5 border-t border-border pt-4">
            <Link href="/account/delete" className="inline-flex items-center gap-1.5 text-sm font-medium text-text-muted transition hover:text-danger-fg">
              <UserX aria-hidden className="size-4" />
              {tAccount("link")}
            </Link>
          </div>
        </Card>
      </div>

      <Link
        href="/onboarding/practitioner"
        className="mt-6 inline-block text-xs font-medium text-text-muted hover:text-text"
      >
        {tOnboarding("becomeProviderLink")}
      </Link>
    </div>
  );
}
