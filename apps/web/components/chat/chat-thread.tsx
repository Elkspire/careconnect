"use client";

import { CHAT_FILE_MAX_BYTES, CHAT_MAX_BODY, type ChatThreadStatus } from "@careconnect/shared-types";
import { FileImage, FileText, Loader2, LockKeyhole, Paperclip, SendHorizontal, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { EarlierResult, SendResult } from "@/app/[locale]/chat-actions";
import type { ChatMessage, ChatThread, ChatUpdate } from "@/lib/api/chat";
import { shrinkImage } from "@/lib/shrink-image";
import { Link } from "@/i18n/navigation";
import { useChatChannel } from "./use-chat-channel";

const TZ = "Asia/Karachi";
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
/** Today, in Pakistan: for the "Today" divider. */
const todayKey = () => new Date(Date.now()).toLocaleDateString("en-CA", { timeZone: TZ });
const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const NEAR_BOTTOM_PX = 120;
const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

type Decision = "accept" | "decline" | "close" | "reopen";

/**
 * One conversation, live, for the patient or the clinic. The page renders
 * it once from the API; after that a Realtime signal (or the tab coming
 * back) fetches only what's new, so typing, scrolling and a half-chosen
 * file are never lost to a reload.
 */
export function ChatThreadView({
  side,
  thread,
  fileBase,
  update,
  earlier,
  send,
  read,
  decide,
  newConversationHref,
  header,
}: {
  side: "patient" | "staff";
  thread: ChatThread;
  /** Where a message's file is served from: `${fileBase}/${messageId}`. */
  fileBase: string;
  update: (after: number) => Promise<ChatUpdate | null>;
  earlier: (before: number) => Promise<EarlierResult>;
  send: (form: FormData) => Promise<SendResult>;
  read: (upTo: number) => Promise<void>;
  /** The clinic's: accept, decline, close and reopen. */
  decide?: (action: Decision) => Promise<{ ok: true } | { ok: false; reason: "changed" | "already_open" | "generic" }>;
  /** The patient's, once this one is closed. */
  newConversationHref?: string;
  header?: ReactNode;
}) {
  const t = useTranslations("chat");
  const format = useFormatter();
  const [messages, setMessages] = useState<ChatMessage[]>(thread.messages);
  const [status, setStatus] = useState<ChatThreadStatus>(thread.status);
  const [readIds, setReadIds] = useState({ patient: thread.patientReadId, clinic: thread.clinicReadId });
  const [hasEarlier, setHasEarlier] = useState(thread.hasEarlier);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [today] = useState(todayKey);

  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const newest = useRef(thread.messages.at(-1)?.id ?? 0);
  const stickToBottom = useRef(true);
  const fetching = useRef(false);
  const again = useRef(false);
  const readSent = useRef(side === "patient" ? thread.patientReadId : thread.clinicReadId);

  const fetchNew = useCallback(async () => {
    if (fetching.current) {
      again.current = true;
      return;
    }
    fetching.current = true;
    try {
      do {
        again.current = false;
        const next = await update(newest.current);
        if (!next) break;
        setStatus(next.status);
        setReadIds({ patient: next.patientReadId, clinic: next.clinicReadId });
        if (next.messages.length) {
          newest.current = next.messages.at(-1)!.id;
          setMessages((all) => {
            const known = new Set(all.map((m) => m.id));
            return [...all, ...next.messages.filter((m) => !known.has(m.id))];
          });
        }
      } while (again.current);
    } finally {
      fetching.current = false;
    }
  }, [update]);

  useChatChannel(`chat:${thread.id}`, () => void fetchNew());

  // Keep to the newest message while the reader is down there.
  useEffect(() => {
    const list = listRef.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [messages]);

  // Seen: what the other side wrote, once it's on screen in a visible tab.
  useEffect(() => {
    const theirs = messages.filter((m) => m.from !== side).at(-1)?.id ?? 0;
    const markSeen = () => {
      if (document.visibilityState !== "visible" || theirs <= readSent.current) return;
      readSent.current = theirs;
      void read(theirs);
    };
    markSeen();
    document.addEventListener("visibilitychange", markSeen);
    return () => document.removeEventListener("visibilitychange", markSeen);
  }, [messages, side, read]);

  const onScroll = () => {
    const list = listRef.current;
    if (list) stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM_PX;
  };

  const showEarlier = async () => {
    const oldest = messages[0]?.id;
    if (!oldest) return;
    setLoadingEarlier(true);
    const list = listRef.current;
    const fromBottom = list ? list.scrollHeight - list.scrollTop : 0;
    const page = await earlier(oldest);
    setLoadingEarlier(false);
    if (!page) return;
    stickToBottom.current = false;
    setMessages((all) => [...page.messages, ...all]);
    setHasEarlier(page.hasEarlier);
    // Stay where the reader was, with the earlier messages above.
    requestAnimationFrame(() => {
      if (list) list.scrollTop = list.scrollHeight - fromBottom;
    });
  };

  const pickFile = async (picked: File | undefined) => {
    setProblem(null);
    if (!picked) return;
    const ready = await shrinkImage(picked, CHAT_FILE_MAX_BYTES);
    if (ready.size > CHAT_FILE_MAX_BYTES) {
      setProblem(t("errors.file_size"));
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setFile(ready);
  };

  const clearFile = () => {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (sending || (!text.trim() && !file)) return;
    setSending(true);
    setProblem(null);
    const form = new FormData();
    form.set("body", text);
    if (file) form.set("file", file, file.name);
    const result = await send(form);
    setSending(false);
    if (result.status === "error") {
      setProblem(t(`errors.${result.reason}`));
      if (result.reason === "closed" || result.reason === "not_accepted") void fetchNew();
      return;
    }
    setText("");
    clearFile();
    stickToBottom.current = true;
    await fetchNew();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter is a new line (Urdu and long messages); Ctrl or Cmd + Enter sends.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
  };

  const act = async (action: Decision) => {
    if (!decide) return;
    setDeciding(action);
    setProblem(null);
    const result = await decide(action);
    setDeciding(null);
    if (!result.ok) setProblem(t(`errors.decide_${result.reason}`));
    await fetchNew();
  };

  const otherRead = side === "patient" ? readIds.clinic : readIds.patient;
  const myLast = messages.filter((m) => m.from === side && m.kind === "message").at(-1);
  const canWrite = side === "patient" ? status === "requested" || status === "open" : status === "open";

  const dayLabel = (key: string, iso: string) =>
    key === today ? t("today") : format.dateTime(new Date(iso), { dateStyle: "medium", timeZone: TZ });

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={t("conversationLabel")}
      data-chat-thread={thread.id}
      data-chat-status={status}
    >
      {header}
      {side === "staff" && decide && (status === "open" || status === "closed") && (
        <div className="flex justify-end gap-2 border-b border-border px-4 py-2">
          {status === "open" ? (
            <button type="button" className={secondaryBtn} disabled={!!deciding} onClick={() => void act("close")}>
              {deciding === "close" && <Spinner />}
              {t("markClosed")}
            </button>
          ) : (
            <button type="button" className={secondaryBtn} disabled={!!deciding} onClick={() => void act("reopen")}>
              {deciding === "reopen" && <Spinner />}
              {t("reopen")}
            </button>
          )}
        </div>
      )}

      <div
        ref={listRef}
        onScroll={onScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        className="flex min-h-[18rem] flex-1 flex-col gap-3 overflow-y-auto bg-surface-muted/40 px-4 py-4"
      >
        <p className="mx-auto inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 text-xs text-text-muted shadow-sm">
          <LockKeyhole aria-hidden className="size-3.5" />
          {t("encryptedNote")}
        </p>
        {hasEarlier && (
          <button type="button" className={`${secondaryBtn} self-center`} onClick={() => void showEarlier()} disabled={loadingEarlier}>
            {loadingEarlier && <Spinner />}
            {t("showEarlier")}
          </button>
        )}
        {messages.map((m, i) => {
          const key = dayKey(m.createdAt);
          const prev = messages[i - 1];
          const divider =
            !prev || dayKey(prev.createdAt) !== key ? (
              <p className="self-center rounded-full bg-surface px-3 py-0.5 text-xs font-semibold text-text-muted shadow-sm">
                {dayLabel(key, m.createdAt)}
              </p>
            ) : null;
          const time = format.dateTime(new Date(m.createdAt), { timeStyle: "short", timeZone: TZ });
          if (m.kind !== "message") {
            return (
              <div key={m.id} className="flex flex-col items-center gap-3" data-message-id={m.id} data-kind={m.kind}>
                {divider}
                <p className="text-center text-xs text-text-muted">
                  {t(`events.${m.kind}`, { name: m.senderName })} · {time}
                </p>
              </div>
            );
          }
          const mine = m.from === side;
          const who = side === "patient" && mine ? t("you") : m.senderName;
          return (
            <div key={m.id} className="flex flex-col gap-3" data-message-id={m.id} data-from={m.from}>
              {divider}
              <div className={`flex max-w-[85%] flex-col gap-1 sm:max-w-[75%] ${mine ? "items-end self-end" : "items-start self-start"}`}>
                <div
                  className={`flex flex-col gap-2 rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-sm ${
                    mine ? "rounded-ee-md bg-primary-700 text-white" : "rounded-es-md border border-border bg-surface text-text"
                  }`}
                >
                  {m.unreadable ? (
                    <i className={mine ? "text-white/80" : "text-text-muted"}>{t("unreadable")}</i>
                  ) : (
                    m.body && (
                      <p dir="auto" className="break-words whitespace-pre-wrap">
                        {m.body}
                      </p>
                    )
                  )}
                  {m.file && (
                    <a
                      href={`${fileBase}/${m.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-file-link
                      className={`tap-target flex items-center gap-2.5 rounded-xl px-3 py-2 no-underline ${
                        mine ? "bg-white/15 text-white hover:bg-white/25" : "bg-surface-muted text-text hover:bg-primary-50"
                      }`}
                    >
                      {m.file.mime === "application/pdf" ? (
                        <FileText aria-hidden className="size-5 shrink-0" />
                      ) : (
                        <FileImage aria-hidden className="size-5 shrink-0" />
                      )}
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-semibold">{m.file.name}</span>
                        <span className={`text-xs ${mine ? "text-white/80" : "text-text-muted"}`}>
                          {sizeOf(m.file.size)} · {t("openFile")}
                        </span>
                      </span>
                    </a>
                  )}
                </div>
                <p className="text-xs text-text-muted">
                  {who} · {time}
                  {myLast?.id === m.id && otherRead >= m.id && (
                    <span data-read-receipt>
                      {" · "}
                      {t("read")}
                    </span>
                  )}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {problem && (
        <p role="alert" className="border-t border-border bg-danger-bg px-4 py-2 text-sm text-danger-fg">
          {problem}
        </p>
      )}

      {side === "staff" && status === "requested" ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3" data-chat-request>
          <p className="me-auto text-sm text-text-muted">{t("requestPrompt")}</p>
          <button type="button" className={dangerBtn} disabled={!!deciding} onClick={() => void act("decline")}>
            {deciding === "decline" && <Spinner />}
            {t("decline")}
          </button>
          <button type="button" className={primaryBtn} disabled={!!deciding} onClick={() => void act("accept")}>
            {deciding === "accept" && <Spinner />}
            {t("accept")}
          </button>
        </div>
      ) : canWrite ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 border-t border-border px-4 py-3" data-chat-composer>
          {side === "patient" && status === "requested" && (
            <p className="text-xs text-text-muted">{t("waitingForClinic")}</p>
          )}
          {file && (
            <div className="flex items-center gap-2 self-start rounded-lg bg-surface-muted px-3 py-1.5 text-sm" data-chosen-file>
              <Paperclip aria-hidden className="size-4" />
              <span className="max-w-[16rem] truncate">{file.name}</span>
              <span className="text-xs text-text-muted">{sizeOf(file.size)}</span>
              <button type="button" onClick={clearFile} className="tap-target -me-2 rounded p-1 hover:bg-surface" aria-label={t("removeFile", { name: file.name })}>
                <X aria-hidden className="size-4" />
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <label className="tap-target inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg p-2.5 text-text-muted hover:bg-surface-muted hover:text-text focus-within:outline-2 focus-within:outline-primary-600">
              <Paperclip aria-hidden className="size-5" />
              <span className="sr-only">{t("attach")}</span>
              <input
                ref={fileRef}
                type="file"
                accept={ACCEPT}
                className="sr-only"
                onChange={(e) => void pickFile(e.target.files?.[0])}
              />
            </label>
            <label className="flex min-w-0 flex-1 flex-col">
              <span className="sr-only">{t("messageLabel")}</span>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                maxLength={CHAT_MAX_BODY}
                rows={2}
                placeholder={t("placeholder")}
                className="w-full resize-y rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
              />
            </label>
            <button
              type="submit"
              disabled={sending || (!text.trim() && !file)}
              className="tap-target inline-flex shrink-0 items-center justify-center rounded-lg bg-primary-700 p-2.5 text-white hover:bg-primary-800 disabled:opacity-50"
              aria-label={t("send")}
            >
              {sending ? <Loader2 aria-hidden className="size-5 animate-spin motion-reduce:animate-none" /> : <SendHorizontal aria-hidden className="size-5 rtl:-scale-x-100" />}
            </button>
          </div>
          <p className="flex justify-between gap-3 text-xs text-text-muted">
            <span>{t("composerHint")}</span>
            {text.length > CHAT_MAX_BODY - 200 && (
              <span className="tabular-nums">
                {text.length}/{CHAT_MAX_BODY}
              </span>
            )}
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3" data-chat-ended>
          <p className="me-auto text-sm text-text-muted">
            {status === "declined" ? t(`declinedNote.${side}`) : t(`closedNote.${side}`)}
          </p>
          {side === "patient" && newConversationHref && (
            <Link href={newConversationHref} className={`${primaryBtn} no-underline`}>
              {t("newConversation")}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

const Spinner = () => <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />;
const primaryBtn =
  "tap-target inline-flex items-center gap-2 rounded-lg bg-primary-700 px-4 py-2 text-sm font-semibold text-white hover:bg-primary-800 disabled:opacity-50";
const secondaryBtn =
  "tap-target inline-flex items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text hover:bg-surface-muted disabled:opacity-50";
const dangerBtn =
  "tap-target inline-flex items-center gap-2 rounded-lg border border-danger-fg/40 bg-surface px-4 py-2 text-sm font-semibold text-danger-fg hover:bg-danger-bg disabled:opacity-50";
