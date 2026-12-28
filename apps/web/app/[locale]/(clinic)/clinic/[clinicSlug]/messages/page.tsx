import { MessageSquare } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ClinicMessages, inboxQuery } from "@/components/chat/clinic-messages";
import { Alert } from "@/components/ui/alert";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";

/** The clinic's secure chat inbox, for staff with "message patients". */
export default async function ClinicMessagesPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/messages">) {
  const [{ clinicSlug }, search] = await Promise.all([props.params, props.searchParams]);
  const [t, tc, staffCtx] = await Promise.all([
    getTranslations("chat"),
    getTranslations("clinic"),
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
  const { filter, q } = inboxQuery(search);
  return (
    <ClinicMessages clinicId={staffCtx.clinicId} clinicSlug={clinicSlug} clinicName={staffCtx.clinicName} filter={filter} q={q}>
      <div className="hidden h-[min(78vh,52rem)] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border-strong bg-surface p-8 text-center lg:flex 2xl:col-span-2">
        <MessageSquare aria-hidden className="size-8 text-primary-600" />
        <p className="text-sm font-semibold text-text">{t("pickConversation")}</p>
        <p className="max-w-sm text-sm text-text-muted">{t("pickConversationBody")}</p>
      </div>
    </ClinicMessages>
  );
}
