import { ArrowLeft, MessageSquare } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  myChatEarlierAction,
  myChatUpdateAction,
  readMyChatAction,
  sendMyChatAction,
} from "@/app/[locale]/chat-actions";
import { ChatThreadView } from "@/components/chat/chat-thread";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Link } from "@/i18n/navigation";
import { ApiError } from "@/lib/api/authedFetch";
import { getMyChat } from "@/lib/api/chat";

/** One conversation with a clinic, for the patient (or the caregiver writing about a family member). */
export default async function ConversationPage(props: PageProps<"/[locale]/patient/messages/[threadId]">) {
  const [{ threadId }, search] = await Promise.all([props.params, props.searchParams]);
  const [t, tPatient] = await Promise.all([getTranslations("chat"), getTranslations("patient")]);
  const thread = await getMyChat(threadId).catch((err: unknown) => {
    if (err instanceof ApiError && (err.status === 404 || err.status === 400)) notFound();
    throw err;
  });
  const title = thread.practitionerName ?? thread.clinicName;

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Link
        href="/patient/messages"
        className="tap-target inline-flex items-center gap-1.5 self-start text-sm font-semibold text-primary-700 no-underline hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
        {t("allConversations")}
      </Link>
      {search.existing === "1" && <Alert tone="info" title={t("existingNotice")} />}
      <Card padding="sm" className="flex h-[min(75vh,48rem)] flex-col overflow-hidden p-0!">
        <ChatThreadView
          side="patient"
          thread={thread}
          fileBase={`/patient/messages/${thread.id}/files`}
          update={myChatUpdateAction.bind(null, thread.id)}
          earlier={myChatEarlierAction.bind(null, thread.id)}
          send={sendMyChatAction.bind(null, thread.id)}
          read={readMyChatAction.bind(null, thread.id)}
          newConversationHref="/patient/messages/new"
          header={
            <header className="flex items-center gap-3 border-b border-border px-4 py-3">
              <InitialsAvatar name={title} size="sm" />
              <div className="flex min-w-0 flex-col">
                <h1 className="flex items-center gap-2 truncate text-base font-semibold text-text">
                  <MessageSquare aria-hidden className="size-4 shrink-0 text-primary-600" />
                  {title}
                </h1>
                <p className="truncate text-xs text-text-muted">
                  {thread.practitionerName ? `${thread.clinicName} · ` : ""}
                  {thread.familyMemberId
                    ? t("aboutPerson", {
                        name: thread.aboutName,
                        relationship: tPatient(`relationship.${thread.relationship}` as "relationship.son"),
                      })
                    : t("aboutYou")}
                </p>
              </div>
            </header>
          }
        />
      </Card>
    </div>
  );
}
