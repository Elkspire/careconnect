import { CalendarPlus } from "lucide-react";
import type { VisitType } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import { formatFee } from "@/lib/format-fee";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getAvailability } from "@/lib/api/booking";
import { getPractitionerProfile } from "@/lib/api/directory";
import { listFamilyMembers } from "@/lib/api/patients";
import { clinicTodayIso, formatClinicTime } from "@/lib/format-time";
import { PageHeader } from "@/components/ui/page-header";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { BookingDatePicker } from "@/components/booking-date-picker";
import { createAppointmentAction, joinWaitlistAction } from "../../../../actions";
import { SubmitButton } from "@/components/ui/submit-button";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

export default async function BookAppointmentPage(
  props: PageProps<"/[locale]/patient/book/[practitionerSlug]/[clinicSlug]">,
) {
  const { locale, practitionerSlug, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const today = clinicTodayIso();
  const date = typeof sp.date === "string" && sp.date ? sp.date : today;

  const [t, tVisit, profile] = await Promise.all([
    getTranslations("patient"),
    getTranslations("visitTypes"),
    getPractitionerProfile(practitionerSlug),
  ]);

  // Slugs are the public-facing identifier, but the API's booking endpoints
  // still key on the real practitioner/clinic UUIDs — resolve them here,
  // server-side, before making any booking call.
  const clinic = profile?.clinics.find((c) => c.slug === clinicSlug);
  if (!profile || !clinic) {
    notFound();
  }
  const practitionerId = profile.id;
  const clinicId = clinic.id;
  // What this doctor offers here, each at its own fee; the URL's ?type
  // picks one, else the first.
  const offered = clinic.visitTypes ?? [];
  const visitType: VisitType | undefined =
    offered.find((v) => v.visitType === sp.type)?.visitType ?? offered[0]?.visitType;
  const bookingPath = `/patient/book/${practitionerSlug}/${clinicSlug}`;

  const [days, familyMembers] = await Promise.all([
    visitType
      ? getAvailability({ practitionerId, clinicId, fromDate: date, toDate: date, visitType })
      : Promise.resolve([]),
    listFamilyMembers(),
  ]);
  const errorKey = (["unavailable", "address", "visitType"] as const).find((k) => k === sp.error);
  const action = createAppointmentAction.bind(null, locale, practitionerSlug, clinicSlug);
  const waitlistAction = joinWaitlistAction.bind(null, locale);
  const slots = days[0]?.slots ?? [];

  return (
    <div className="max-w-2xl">
      <PageHeader icon={CalendarPlus} kicker="CareConnect" title={t("bookingHeading")} />

      {errorKey && (
        <div className="mb-5">
          <Alert tone="danger" title={t(`bookingError.${errorKey}`)} />
        </div>
      )}

      {!visitType ? (
        <Alert tone="warning" title={t("noVisitTypes")} />
      ) : (
        <Card padding="lg">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
            {t("visitTypeLabel")}
          </h4>
          <div role="radiogroup" aria-label={t("visitTypeLabel")} className="mb-4 flex flex-wrap gap-2">
            {offered.map((v) => {
              const chosen = v.visitType === visitType;
              return (
                <Link
                  key={v.visitType}
                  href={`${bookingPath}?${new URLSearchParams({ date, type: v.visitType })}`}
                  replace
                  scroll={false}
                  role="radio"
                  aria-checked={chosen}
                  className={`tap-target flex flex-col rounded-md border px-3 py-2 text-sm transition ${
                    chosen
                      ? "border-primary-600 bg-primary-50 text-primary-800"
                      : "border-border bg-surface text-text hover:border-primary-500"
                  }`}
                >
                  <span className="font-semibold">{tVisit(v.visitType)}</span>
                  <span className="text-xs text-text-muted">{formatFee(v.fee, locale)}</span>
                </Link>
              );
            })}
          </div>

          {/* Choosing a date loads its times straight away (see
              BookingDatePicker). The GET form and its button only matter
              without JavaScript, so the button is in <noscript>. */}
          <form method="get" className="flex flex-wrap items-end gap-3">
            <BookingDatePicker
              label={t("pickDate")}
              loadingLabel={t("loadingSlots")}
              date={date}
              minDate={today}
              className={inputClasses}
              keep={{ type: visitType }}
            />
            <input type="hidden" name="type" value={visitType} />
            <noscript>
              <button
                type="submit"
                className="tap-target rounded-md border border-border px-4 py-2 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700"
              >
                {t("pickDate")}
              </button>
            </noscript>
          </form>

          <div className="my-4 border-t border-border" />

          {familyMembers.length > 0 && (
            <div className="mb-4">
              <FormField label={t("forFamilyMember")}>
                <select name="familyMemberId" form="booking-form" className={inputClasses}>
                  <option value="">{t("forSelf")}</option>
                  {familyMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
          )}

          <div className="mb-4">
            <FormField label={t("visitReasonLabel")} hint={t("visitReasonHint")}>
              <input
                type="text"
                name="reason"
                form="booking-form"
                maxLength={300}
                className={inputClasses}
              />
            </FormField>
          </div>

          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
            {t("availableSlots")}
          </h4>

          {
            // A single form covers both the slot grid and the waitlist
            // fallback, not two separate forms — the family-member select
            // above belongs to whichever action fires, and `formAction`
            // lets one submit button (Join waitlist) override the form's
            // default action without duplicating the family-member field.
          }
          <form id="booking-form" action={action}>
            <input type="hidden" name="practitionerId" value={practitionerId} />
            <input type="hidden" name="clinicId" value={clinicId} />
            <input type="hidden" name="requestedDate" value={date} />
            <input type="hidden" name="visitType" value={visitType} />
            {visitType === "home" && slots.length > 0 && (
              <div className="mb-4">
                <FormField label={t("homeAddressLabel")} hint={t("homeAddressHint")}>
                  <textarea
                    name="visitAddress"
                    required
                    maxLength={300}
                    rows={2}
                    className={inputClasses}
                  />
                </FormField>
              </div>
            )}
            {slots.length === 0 ? (
              <div>
                <p className="text-sm text-text-muted">{t("noSlots")}</p>
                <SubmitButton
                  formAction={waitlistAction}
                  className="tap-target mt-3 rounded-md border border-border px-4 py-2 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700"
                >
                  {t("joinWaitlist")}
                </SubmitButton>
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-2">
                {slots.map((slot) => (
                  <SubmitButton
                    key={slot.start}
                    name="scheduledStart"
                    value={slot.start}
                    className="tap-target rounded-md border border-border bg-surface py-2.5 text-sm font-medium text-text transition hover:border-primary-500 hover:bg-primary-50"
                  >
                    {formatClinicTime(slot.start, locale)}
                  </SubmitButton>
                ))}
              </div>
            )}
          </form>
        </Card>
      )}
    </div>
  );
}
