import { UserCog } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { listClinicPatients, listPatientAssignments, listStaff } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import {
  assignPatientAction,
  inviteStaffAction,
  resetSecondStepAction,
  revokeStaffAction,
  unassignPatientAction,
} from "../../../actions";
import { StaffPermissionMatrix } from "@/components/staff-permission-matrix";
import { StaffInviteFields } from "@/components/staff-invite-fields";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { Modal } from "@/components/ui/overlay";
import { StatusBadge } from "@/components/ui/status-badge";
import { FormField } from "@/components/ui/form-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { can } from "@/lib/staff-access";
import { differencesFromDefault } from "@/lib/staff-permissions";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const secondaryButtonClasses =
  "tap-target rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text transition hover:border-danger-fg hover:text-danger-fg";
const primaryButtonClasses =
  "tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800";

const nameOf = (m: { fullName: string | null; email: string | null }) =>
  m.fullName ?? m.email ?? "";

export default async function ClinicStaffPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/staff">,
) {
  const { locale, clinicSlug } = await props.params;
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  const clinicId = staffCtx.clinicId;

  // Managing the team is the owner's alone (manageTeam is in no other
  // role's ceiling) — the API enforces this on every /staff route; this is
  // a second, independent check so nobody else's page even attempts the
  // fetch. Same pattern as clinical-notes.
  if (!can(staffCtx, "manageTeam")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }

  const [staff, patients, assignments] = await Promise.all([
    listStaff(clinicId),
    listClinicPatients(clinicId),
    listPatientAssignments(clinicId),
  ]);
  const invite = inviteStaffAction.bind(null, locale, clinicSlug, clinicId);
  const revoke = revokeStaffAction.bind(null, locale, clinicSlug, clinicId);
  const resetAuthenticator = resetSecondStepAction.bind(null, locale, clinicSlug, clinicId);
  const assign = assignPatientAction.bind(null, locale, clinicSlug, clinicId);
  const unassign = unassignPatientAction.bind(null, locale, clinicSlug, clinicId);
  const activeJuniorDoctors = staff.filter(
    (member) => member.role === "junior_doctor" && member.status === "active",
  );

  return (
    <div className="max-w-5xl">
      <PageHeader
        icon={UserCog}
        kicker="CareConnect"
        title={t("staffHeading")}
        actions={
          <Modal
            trigger={t("invite")}
            triggerVariant="primary"
            title={t("invite")}
            description={t("invitePrompt")}
            formAction={invite}
            submitLabel={t("invite")}
            size="lg"
          >
            <div className="flex flex-col gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t("emailLabel")} hint={t("inviteEmailHint")}>
                  <input
                    type="email"
                    name="email"
                    required
                    autoComplete="off"
                    placeholder="name@example.com"
                    className={inputClasses}
                  />
                </FormField>
                <FormField label={t("fullNameLabel")}>
                  <input type="text" name="fullName" required className={inputClasses} />
                </FormField>
              </div>
              <StaffInviteFields />
            </div>
          </Modal>
        }
      />

      <DataTable
        caption={t("staffHeading")}
        initialSort={{ key: "name", direction: "ascending" }}
        columns={[
          { key: "name", header: t("fullNameLabel"), sortable: true },
          { key: "role", header: t("roleLabel"), sortable: true },
          { key: "status", header: t("statusLabel"), sortable: true },
          { key: "action", header: "" },
        ]}
        rows={staff.map((member) => ({
          key: member.id,
          sortValues: {
            name: nameOf(member),
            role: t(`roles.${member.role}` as "roles.owner"),
            status: member.status,
          },
          cells: {
            name: (
              <>
                <b className="font-semibold">{nameOf(member)}</b>
                {(() => {
                  // Only what differs from the role's defaults.
                  const { turnedOff, turnedOn } = differencesFromDefault(member.role, member.revokedPermissions);
                  const list = (keys: string[]) =>
                    keys.map((p) => t(`permissions.${p}` as "permissions.viewRecords")).join(", ");
                  return (
                    <>
                      {turnedOff.length > 0 && (
                        <span className="mt-0.5 block text-xs text-text-faint">
                          {t("customPermissionsNote", { permissions: list(turnedOff) })}
                        </span>
                      )}
                      {turnedOn.length > 0 && (
                        <span className="mt-0.5 block text-xs text-text-faint">
                          {t("extraPermissionsNote", { permissions: list(turnedOn) })}
                        </span>
                      )}
                    </>
                  );
                })()}
              </>
            ),
            role: t(`roles.${member.role}` as "roles.owner"),
            status: (
              <StatusBadge
                kind="staff"
                status={member.status}
                label={t(`staffStatus.${member.status}` as "staffStatus.active")}
              />
            ),
            action: member.status === "active" && member.role !== "owner" && (
              <div className="flex flex-wrap justify-end gap-2">
                <Modal
                  trigger={t("resetSecondStep")}
                  triggerVariant="secondary"
                  title={t("resetSecondStepTitle", { name: nameOf(member) })}
                  description={t("resetSecondStepBody")}
                  formAction={resetAuthenticator}
                  submitLabel={t("resetSecondStep")}
                >
                  <input type="hidden" name="staffId" value={member.id} />
                </Modal>
                <Modal
                  trigger={t("revoke")}
                  triggerVariant="danger"
                  title={t("revokeConfirmTitle", { name: nameOf(member) })}
                  description={t("revokeConfirmBody")}
                  formAction={revoke}
                  submitLabel={t("revoke")}
                  submitTone="danger"
                >
                  <input type="hidden" name="staffId" value={member.id} />
                </Modal>
              </div>
            ),
          },
        }))}
      />

      <Card padding="lg" className="mt-6">
        <StaffPermissionMatrix />
      </Card>

      <Card padding="lg" className="mt-8">
        <h2 className="text-lg font-bold text-text">{t("assignmentsHeading")}</h2>
        <p className="mt-1 text-sm text-text-muted">{t("assignmentsPrompt")}</p>

        <div className="mt-4">
          {assignments.length === 0 ? (
            <EmptyState icon={UserCog} title={t("noAssignments")} />
          ) : (
            <DataTable
              caption={t("assignmentsHeading")}
              initialSort={{ key: "doctor", direction: "ascending" }}
              columns={[
                { key: "doctor", header: t("assignJuniorDoctorLabel"), sortable: true },
                { key: "patient", header: t("assignPatientLabel"), sortable: true },
                { key: "action", header: "" },
              ]}
              rows={assignments.map((a) => {
                const patient = a.familyMemberFullName
                  ? `${a.familyMemberFullName} (${t("familyMemberOfLabel", { name: a.patientFullName })})`
                  : a.patientFullName;
                return {
                  key: a.id,
                  sortValues: { doctor: a.juniorDoctorFullName, patient },
                  cells: {
                    doctor: a.juniorDoctorFullName,
                    patient,
                    action: (
                      <form action={unassign}>
                        <input type="hidden" name="assignmentId" value={a.id} />
                        <SubmitButton className={secondaryButtonClasses}>{t("unassign")}</SubmitButton>
                      </form>
                    ),
                  },
                };
              })}
            />
          )}
        </div>

        {activeJuniorDoctors.length === 0 ? (
          <p className="mt-4 text-sm text-text-muted">{t("noJuniorDoctors")}</p>
        ) : (
          <form action={assign} className="mt-4 flex flex-wrap items-end gap-3">
            <FormField label={t("assignJuniorDoctorLabel")}>
              <select name="juniorDoctorUserId" required className={inputClasses}>
                {activeJuniorDoctors.map((doc) => (
                  <option key={doc.userId} value={doc.userId}>
                    {doc.fullName ?? doc.email}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("assignPatientLabel")}>
              <select name="subject" required className={inputClasses}>
                {patients.map((p) => (
                  <option
                    key={`${p.patientId}:${p.familyMemberId ?? ""}`}
                    value={`${p.patientId}:${p.familyMemberId ?? ""}`}
                  >
                    {p.familyMemberId
                      ? `${p.fullName} (${t("familyMemberOfLabel", { name: p.guardianFullName ?? "" })})`
                      : p.fullName}
                  </option>
                ))}
              </select>
            </FormField>
            <SubmitButton className={primaryButtonClasses}>
              {t("assign")}
            </SubmitButton>
          </form>
        )}
      </Card>
    </div>
  );
}
