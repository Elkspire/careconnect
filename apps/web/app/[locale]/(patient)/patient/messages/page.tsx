import { MessageSquare, Plus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { myChatsAction } from "@/app/[locale]/chat-actions";
import { MyChats } from "@/components/chat/chat-inbox";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { listMyChats } from "@/lib/api/chat";
import { getMe } from "@/lib/api/me";

/** The patient's conversations with clinics, newest first, live. */
export default async function MessagesPage() {
  const [t, me, chats] = await Promise.all([getTranslations("chat"), getMe(), listMyChats()]);
  return (
    <div className="max-w-3xl">
      <PageHeader
        icon={MessageSquare}
        title={t("heading")}
        description={t("patientIntro")}
        actions={
          <Link
            href="/patient/messages/new"
            className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-primary-800"
          >
            <Plus aria-hidden className="size-4" />
            {t("newConversation")}
          </Link>
        }
      />
      <Card padding="sm" className="overflow-hidden p-0!">
        <MyChats userId={me.id} initial={chats} load={myChatsAction} />
      </Card>
    </div>
  );
}
