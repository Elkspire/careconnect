import { ClipboardList, Phone } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { getMyPreVisitForm, listMyAppointments } from "@/lib/api/booking";
import { getFamilyMemberMedicalSummary, getMyMedicalSummary } from "@/lib/api/medical-summary";
import { listFamilyMembers } from "@/lib/api/patients";
import { formatClinicDateTime } from "@/lib/format-time";
import { PRE_VISIT_STATUSES } from "@/lib/pre-visit";
import { Alert } from "@/components/ui/alert";
import { PageHeader } from "@/components/ui/page-header";
import { PreVisitForm } from "@/components/pre-visit/pre-visit-form";
import { savePreVisitFormAction } from "../../../../actions";

/** What the patient tells the doctor before the visit. */
export default async function PreVisitFormPage(
  props: PageProps<"/[locale]/patient/appointments/[appointmentId]/form">,
) {
  const { locale, appointmentId } = await props.params;
  const [t, appointments] = await Promise.all([getTranslations("preVisit"), listMyAppointments()]);
  const appt = appointments.find((a) => a.id === appointmentId);
  if (!appt) {
    notFound();
  }
  const open = PRE_VISIT_STATUSES.includes(appt.status);
  const [form, summary, familyMembers] = open
    ? await Promise.all([
        getMyPreVisitForm(appointmentId),
        appt.familyMemberId ? getFamilyMemberMedicalSummary(appt.familyMemberId) : getMyMedicalSummary(),
        appt.familyMemberId ? listFamilyMembers() : [],
      ])
    : [null, null, []];
  const memberName = familyMembers.find((m) => m.id === appt.familyMemberId)?.fullName;

  // Before it's first sent, it starts from what we already know.
  const initial = {
    symptoms: form?.symptoms ?? [],
    otherSymptoms: form ? (form.otherSymptoms ?? "") : (appt.reason ?? ""),
    seenBefore:
      form?.seenBefore ??
      appointments.some(
        (a) =>
          a.status === "completed" && a.practitionerId === appt.practitionerId && a.familyMemberId === appt.familyMemberId,
      ),
    discuss: form?.discuss ?? "",
    longTermConditions: form ? (form.longTermConditions ?? "") : (summary?.chronicConditions ?? []).join("\n").slice(0, 500),
    medicines: form ? (form.medicines ?? "") : (summary?.activeMedications ?? []).join("\n").slice(0, 1000),
    allergies: form ? (form.allergies ?? "") : (summary?.allergies ?? []).join("\n").slice(0, 500),
  };

  return (
    <div className="max-w-2xl">
      <PageHeader icon={ClipboardList} kicker="CareConnect" title={t("heading")} />
      <p className="mb-4 text-sm text-text-muted">
        {appt.practitionerFullName} · {formatClinicDateTime(appt.scheduledStart, locale)}
        {memberName && ` · ${t("forWhom", { name: memberName })}`}
      </p>
      {open ? (
        <>
          <p className="mb-4 flex items-start gap-2 text-sm text-text">
            <Phone aria-hidden className="mt-0.5 size-4 shrink-0 text-danger-fg" />
            <span>
              {t.rich("emergencyLine", {
                call: (chunks) => (
                  <a href="tel:1122" className="font-bold text-danger-fg">
                    {chunks}
                  </a>
                ),
              })}
            </span>
          </p>
          <PreVisitForm
            initial={initial}
            visitType={appt.visitType}
            save={savePreVisitFormAction.bind(null, locale, appointmentId)}
          />
        </>
      ) : (
        <>
          <Alert tone="info" title={t("closed")} />
          <Link href="/patient/appointments" className="mt-4 inline-block text-sm font-semibold text-primary-700">
            {t("done")}
          </Link>
        </>
      )}
    </div>
  );
}
