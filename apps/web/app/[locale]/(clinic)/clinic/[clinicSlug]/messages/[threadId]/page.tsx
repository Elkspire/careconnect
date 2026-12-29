import { ArrowLeft, ExternalLink, FileImage, FileText } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  clinicChatEarlierAction,
  clinicChatUpdateAction,
  decideClinicChatAction,
  readClinicChatAction,
  sendClinicChatAction,
} from "@/app/[locale]/chat-actions";
import { AuditNotice } from "@/components/audit-notice";
import { ChatThreadView } from "@/components/chat/chat-thread";
import { ClinicMessages, inboxQuery } from "@/components/chat/clinic-messages";
import { Alert } from "@/components/ui/alert";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Link } from "@/i18n/navigation";
import { unlessRefused } from "@/lib/api/audit";
import { ApiError } from "@/lib/api/authedFetch";
import { getClinicChat } from "@/lib/api/chat";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { ageInYears } from "@/lib/patient-display";
import { recordPath } from "@/lib/record-path";
import { can } from "@/lib/staff-access";

/**
 * One conversation in the clinic's inbox, with who it's with beside it.
 * Opening it is on the audit trail; after that only what's new is fetched.
 */
export default async function ClinicConversationPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/messages/[threadId]">) {
  const [{ clinicSlug, threadId }, search] = await Promise.all([props.params, props.searchParams]);
  const [t, tc, tPatient, staffCtx] = await Promise.all([
    getTranslations("chat"),
    getTranslations("clinic"),
    getTranslations("patient"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();
  if (!can(staffCtx, "messagePatients")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }
  const { clinicId } = staffCtx;
  const thread = await unlessRefused(getClinicChat(clinicId, threadId)).catch((err: unknown) => {
    if (err instanceof ApiError && (err.status === 404 || err.status === 400)) notFound();
    throw err;
  });
  const { filter, q } = inboxQuery(search);
  const back = `/clinic/${clinicSlug}/messages${filter !== "all" || q ? `?${new URLSearchParams({ ...(filter !== "all" && { filter }), ...(q && { q }) })}` : ""}`;

  if (!thread) {
    return (
      <ClinicMessages clinicId={clinicId} clinicSlug={clinicSlug} clinicName={staffCtx.clinicName} filter={filter} q={q} selectedId={threadId}>
        <div className="2xl:col-span-2">
          <AuditNotice kind="refused" />
        </div>
      </ClinicMessages>
    );
  }

  const relationship = thread.relationship ? tPatient(`relationship.${thread.relationship}` as "relationship.son") : "";
  const age = ageInYears(thread.person?.dob ?? null);
  const files = thread.messages.filter((m) => m.file);
  const fileBase = `/clinic/${clinicSlug}/messages/${thread.id}/files`;

  return (
    <ClinicMessages clinicId={clinicId} clinicSlug={clinicSlug} clinicName={staffCtx.clinicName} filter={filter} q={q} selectedId={thread.id}>
      <div className="flex h-[min(78vh,52rem)] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
        <ChatThreadView
          side="staff"
          thread={thread}
          fileBase={fileBase}
          update={clinicChatUpdateAction.bind(null, clinicId, thread.id)}
          earlier={clinicChatEarlierAction.bind(null, clinicId, thread.id)}
          send={sendClinicChatAction.bind(null, clinicId, thread.id)}
          read={readClinicChatAction.bind(null, clinicId, thread.id)}
          decide={decideClinicChatAction.bind(null, clinicId, thread.id)}
          header={
            <header className="flex items-center gap-3 border-b border-border px-4 py-3">
              <Link href={back} className="tap-target -ms-2 rounded-md p-2 text-text-muted hover:bg-surface-muted lg:hidden" aria-label={t("allConversations")}>
                <ArrowLeft aria-hidden className="size-5 rtl:-scale-x-100" />
              </Link>
              <InitialsAvatar name={thread.accountHolderName} size="sm" />
              <div className="flex min-w-0 flex-col">
                <h2 className="truncate text-base font-semibold text-text">{thread.accountHolderName}</h2>
                <p className="truncate text-xs text-text-muted">
                  {thread.familyMemberId
                    ? t("caregiverFor", { name: thread.aboutName, relationship })
                    : t("patientChip")}
                  {thread.practitionerName && ` · ${t("addressedTo", { name: thread.practitionerName })}`}
                </p>
              </div>
            </header>
          }
        />
      </div>
      <aside aria-label={t("aboutPanel")} className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 shadow-sm lg:col-span-2 2xl:col-span-1" data-chat-person>
        <div className="flex flex-col items-center gap-2 text-center">
          <InitialsAvatar name={thread.aboutName} size="lg" />
          <p className="text-lg font-semibold text-text">{thread.aboutName}</p>
          <p className="text-sm text-text-muted">
            {[age !== null && t("age", { age }), thread.person?.gender && t(`gender.${thread.person.gender}`), thread.person?.mrn]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {thread.familyMemberId && (
            <p className="text-xs text-text-muted">{t("writtenBy", { name: thread.accountHolderName, relationship })}</p>
          )}
          {can(staffCtx, "viewRecords") && (
            <Link
              href={recordPath(clinicSlug, thread)}
              className="tap-target inline-flex items-center gap-1.5 text-sm font-semibold text-primary-700 no-underline hover:underline"
            >
              {t("openRecord")}
              <ExternalLink aria-hidden className="size-3.5" />
            </Link>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-text">{t("sharedFiles")}</h3>
          {files.length === 0 ? (
            <p className="text-sm text-text-muted">{t("noFiles")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {files.map((m) => (
                <li key={m.id}>
                  <a
                    href={`${fileBase}/${m.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="tap-target flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-text no-underline hover:bg-surface-muted"
                  >
                    {m.file!.mime === "application/pdf" ? (
                      <FileText aria-hidden className="size-4 shrink-0 text-primary-600" />
                    ) : (
                      <FileImage aria-hidden className="size-4 shrink-0 text-primary-600" />
                    )}
                    <span className="truncate">{m.file!.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </ClinicMessages>
  );
}
