import type { ChatInboxFilter } from "@careconnect/validation";
import { CHAT_INBOX_FILTER } from "@careconnect/validation";
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { clinicInboxAction } from "@/app/[locale]/chat-actions";
import { ChatInbox } from "@/components/chat/chat-inbox";
import { PageHeader } from "@/components/ui/page-header";
import { listClinicChats } from "@/lib/api/chat";

/** The inbox's filter and search from the address, or the defaults. */
export function inboxQuery(search: Record<string, string | string[] | undefined>) {
  const raw = typeof search.filter === "string" ? search.filter : "all";
  const filter: ChatInboxFilter = (CHAT_INBOX_FILTER as readonly string[]).includes(raw) ? (raw as ChatInboxFilter) : "all";
  const q = typeof search.q === "string" ? search.q.trim().slice(0, 80) : "";
  return { filter, q };
}

/**
 * The clinic's Messages page: the inbox beside whatever is open (a
 * conversation and who it's with, or a prompt to pick one).
 */
export async function ClinicMessages({
  clinicId,
  clinicSlug,
  clinicName,
  filter,
  q,
  selectedId,
  children,
}: {
  clinicId: string;
  clinicSlug: string;
  clinicName: string;
  filter: ChatInboxFilter;
  q: string;
  selectedId?: string;
  children: ReactNode;
}) {
  const [t, items] = await Promise.all([
    getTranslations("chat"),
    listClinicChats(clinicId, { filter, ...(q && { q }) }),
  ]);
  return (
    <div className="flex flex-col">
      <PageHeader icon={MessageSquare} kicker={clinicName} title={t("heading")} description={t("clinicIntro")} />
      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] 2xl:grid-cols-[22rem_minmax(0,1fr)_18rem]">
        {/* On a phone, the list or the conversation: not both. */}
        <aside
          aria-label={t("inboxLabel")}
          className={`${selectedId ? "hidden lg:flex" : "flex"} max-h-[min(78vh,52rem)] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-sm lg:h-[min(78vh,52rem)]`}
        >
          <ChatInbox
            clinicId={clinicId}
            clinicSlug={clinicSlug}
            initial={items}
            filter={filter}
            q={q}
            selectedId={selectedId}
            load={clinicInboxAction.bind(null, clinicId)}
          />
        </aside>
        {children}
      </div>
    </div>
  );
}
