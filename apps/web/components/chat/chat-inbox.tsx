"use client";

import type { ChatInboxFilter } from "@careconnect/validation";
import { Paperclip, Search } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import type { InboxChat, MyChat } from "@/lib/api/chat";
import { Link } from "@/i18n/navigation";
import { InitialsAvatar } from "@/components/ui/avatar";
import { useChatChannel } from "./use-chat-channel";

const TZ = "Asia/Karachi";
const FILTERS: ChatInboxFilter[] = ["all", "requests", "patients", "caregivers", "closed"];
/** The inbox's own filter and search, kept as people move around it. */
const query = (filter: ChatInboxFilter, q: string) => {
  const params = new URLSearchParams({ ...(filter !== "all" && { filter }), ...(q && { q }) }).toString();
  return params ? `?${params}` : "";
};
const todayKey = () => new Date(Date.now()).toLocaleDateString("en-CA", { timeZone: TZ });

/** Today's time, or the date for anything older. */
function useWhen() {
  const format = useFormatter();
  const [today] = useState(todayKey);
  return (iso: string) =>
    new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) === today
      ? format.dateTime(new Date(iso), { timeStyle: "short", timeZone: TZ })
      : format.dateTime(new Date(iso), { day: "numeric", month: "short", timeZone: TZ });
}

function Preview({ last, mineFrom }: { last: InboxChat["last"]; mineFrom: "patient" | "staff" }) {
  const t = useTranslations("chat");
  if (!last) return null;
  const text =
    last.kind !== "message"
      ? t(`listEvents.${last.kind}`)
      : `${last.from === mineFrom ? `${t("you")}: ` : ""}${last.text ?? ""}`;
  return (
    <span className="flex min-w-0 items-center gap-1 text-sm text-text-muted">
      {last.file && <Paperclip aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">{text}</span>
    </span>
  );
}

function StatusChip({ status }: { status: InboxChat["status"] }) {
  const t = useTranslations("chat");
  if (status === "open") return null;
  const tone =
    status === "requested" ? "bg-warning-bg text-warning-fg" : "bg-neutral-bg text-neutral-fg";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{t(`status.${status}`)}</span>;
}

/**
 * The clinic's shared inbox: requests first in mind (their own tab), then
 * patients and caregivers, live. Staff only see the names until they open
 * a conversation (on the audit trail).
 */
export function ChatInbox({
  clinicId,
  clinicSlug,
  initial,
  filter,
  q,
  selectedId,
  load,
}: {
  clinicId: string;
  clinicSlug: string;
  initial: InboxChat[];
  filter: ChatInboxFilter;
  q: string;
  selectedId?: string;
  load: (query: { filter: ChatInboxFilter; q?: string }) => Promise<InboxChat[] | null>;
}) {
  const t = useTranslations("chat");
  const tPatient = useTranslations("patient");
  const when = useWhen();
  const [items, setItems] = useState(initial);

  const refresh = useCallback(async () => {
    const next = await load({ filter, ...(q && { q }) });
    if (next) setItems(next);
  }, [load, filter, q]);
  useChatChannel(`chat-inbox:${clinicId}`, () => void refresh());

  const base = `/clinic/${clinicSlug}/messages`;

  return (
    <div className="flex min-h-0 flex-col" data-chat-inbox>
      <form action={base} className="border-b border-border p-3" role="search">
        {filter !== "all" && <input type="hidden" name="filter" value={filter} />}
        <label className="relative flex items-center">
          <Search aria-hidden className="pointer-events-none absolute start-3 size-4 text-text-muted" />
          <span className="sr-only">{t("searchLabel")}</span>
          <input
            name="q"
            defaultValue={q}
            placeholder={t("searchPlaceholder")}
            className="tap-target w-full rounded-lg border border-border-strong bg-surface py-2 ps-9 pe-3 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
          />
        </label>
      </form>
      <nav aria-label={t("filtersLabel")} className="flex flex-wrap gap-2 border-b border-border p-3">
        {FILTERS.map((f) => (
          <Link
            key={f}
            href={`${base}${query(f, q)}`}
            aria-current={f === filter ? "page" : undefined}
            className={`tap-target inline-flex items-center rounded-full border px-3 py-1 text-sm font-semibold no-underline ${
              f === filter
                ? "border-primary-700 bg-primary-700 text-white"
                : "border-border-strong bg-surface text-text hover:bg-surface-muted"
            }`}
          >
            {t(`filters.${f}`)}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <p className="p-6 text-center text-sm text-text-muted">{q ? t("noMatches") : t(`empty.${filter}`)}</p>
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
          {items.map((c) => {
            const caregiver = c.familyMemberId !== null;
            const selected = c.id === selectedId;
            return (
              <li key={c.id} data-inbox-item={c.id} data-status={c.status}>
                <Link
                  href={`${base}/${c.id}${query(filter, q)}`}
                  aria-current={selected ? "page" : undefined}
                  className={`flex gap-3 px-4 py-3 no-underline ${selected ? "bg-primary-50" : "hover:bg-surface-muted"}`}
                >
                  <InitialsAvatar name={c.accountHolderName} size="sm" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline gap-2">
                      <span className={`truncate text-sm text-text ${c.unread > 0 ? "font-bold" : "font-semibold"}`}>
                        {c.accountHolderName}
                      </span>
                      <span className="ms-auto shrink-0 text-xs text-text-muted">{when(c.lastMessageAt)}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                          caregiver ? "bg-purple-bg text-purple-fg" : "bg-primary-50 text-primary-900"
                        }`}
                      >
                        {caregiver ? t("caregiver") : t("patientChip")}
                      </span>
                      {caregiver && (
                        <span className="truncate text-xs text-text-muted">
                          {t("about", {
                            name: c.familyMemberName ?? "",
                            relationship: c.relationship
                              ? tPatient(`relationship.${c.relationship}` as "relationship.son")
                              : "",
                          })}
                        </span>
                      )}
                      <StatusChip status={c.status} />
                    </span>
                    <span className="flex items-center gap-2">
                      <Preview last={c.last} mineFrom="staff" />
                      {c.unread > 0 && (
                        <span className="ms-auto shrink-0 rounded-full bg-primary-700 px-2 py-0.5 text-xs font-bold text-white" data-unread>
                          <span className="sr-only">{t("unreadCount", { count: c.unread })}</span>
                          <span aria-hidden>{c.unread}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The patient's conversations with clinics, live. */
export function MyChats({
  userId,
  initial,
  load,
  selectedId,
}: {
  userId: string;
  initial: MyChat[];
  load: () => Promise<MyChat[] | null>;
  selectedId?: string;
}) {
  const t = useTranslations("chat");
  const when = useWhen();
  const [items, setItems] = useState(initial);
  const refresh = useCallback(async () => {
    const next = await load();
    if (next) setItems(next);
  }, [load]);
  useChatChannel(`chats:${userId}`, () => void refresh());

  if (items.length === 0) {
    return <p className="p-6 text-center text-sm text-text-muted">{t("noConversations")}</p>;
  }
  return (
    <ul className="divide-y divide-border" data-my-chats>
      {items.map((c) => {
        const title = c.practitionerName ?? c.clinicName;
        return (
          <li key={c.id} data-my-chat={c.id} data-status={c.status}>
            <Link
              href={`/patient/messages/${c.id}`}
              aria-current={c.id === selectedId ? "page" : undefined}
              className={`flex gap-3 px-4 py-3 no-underline ${c.id === selectedId ? "bg-primary-50" : "hover:bg-surface-muted"}`}
            >
              <InitialsAvatar name={title} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline gap-2">
                  <span className={`truncate text-sm text-text ${c.unread > 0 ? "font-bold" : "font-semibold"}`}>{title}</span>
                  <span className="ms-auto shrink-0 text-xs text-text-muted">{when(c.lastMessageAt)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
                  {c.practitionerName && <span>{c.clinicName}</span>}
                  {c.familyMemberName && <span>· {t("aboutShort", { name: c.familyMemberName })}</span>}
                  <StatusChip status={c.status} />
                </span>
                <span className="flex items-center gap-2">
                  <Preview last={c.last} mineFrom="patient" />
                  {c.unread > 0 && (
                    <span className="ms-auto shrink-0 rounded-full bg-primary-700 px-2 py-0.5 text-xs font-bold text-white" data-unread>
                      <span className="sr-only">{t("unreadCount", { count: c.unread })}</span>
                      <span aria-hidden>{c.unread}</span>
                    </span>
                  )}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
