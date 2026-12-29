"use client";

import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
  SCHEDULED_EMAIL_MAX_BODY,
  SCHEDULED_EMAIL_MAX_RECIPIENTS,
  SCHEDULED_EMAIL_MAX_SUBJECT,
  SCHEDULED_SMS_MAX_BODY,
} from "@careconnect/shared-types";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import type { EmailRecipientOption } from "@/lib/api/scheduled-emails";
import type { FormResult } from "@/lib/form-result";
import { EmailPreviewCard } from "./email-preview-card";

export interface EmailTemplate {
  key: string;
  label: string;
  subject: string;
  body: string;
}

type SendInput = { subject: string; body: string; patientIds: string[]; sendAt?: string; alsoSms?: boolean };

/** "YYYY-MM-DDTHH:mm" in Pakistan time (UTC+5, no daylight saving), `offsetMs` from now. */
function karachiLocal(offsetMs: number): string {
  return new Date(Date.now() + offsetMs + 5 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

/** Tomorrow at 9 in the morning, Pakistan time. */
function tomorrowMorning(): string {
  return `${karachiLocal(24 * 60 * 60 * 1000).slice(0, 10)}T09:00`;
}

const input = "w-full rounded-md border border-border bg-surface px-3 py-2 text-sm";
const button = "tap-target inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-semibold transition disabled:opacity-60";

/**
 * Screen 20's "Schedule an email": patients as chips, a starter template,
 * the message, when to send it, and a preview of what they will get.
 */
export function EmailComposer({
  clinicName,
  senderName,
  templates,
  searchAction,
  sendAction,
}: {
  clinicName: string;
  senderName: string;
  templates: EmailTemplate[];
  searchAction: (q: string) => Promise<EmailRecipientOption[]>;
  sendAction: (input: SendInput) => Promise<FormResult>;
}) {
  const t = useTranslations("clinic.scheduledEmails");
  const listId = useId();
  const [recipients, setRecipients] = useState<EmailRecipientOption[]>([]);
  const [query, setQuery] = useState("");
  // Results with the query they answer, so a slow reply never shows under a newer one.
  const [found, setFound] = useState<{ q: string; options: EmailRecipientOption[] }>({ q: "", options: [] });
  const [templateKey, setTemplateKey] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sendOn, setSendOn] = useState(tomorrowMorning);
  const [result, setResult] = useState<FormResult | null>(null);
  const [alsoSms, setAlsoSms] = useState(false);
  const [pending, startTransition] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);

  // Search as they type, a moment after they stop.
  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      searchAction(q)
        .catch(() => [])
        .then((options) => live && setFound({ q, options }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, searchAction]);
  const options = q.length >= 2 && found.q === q ? found.options : [];
  const searching = q.length >= 2 && found.q !== q;

  const chosen = new Set(recipients.map((r) => r.patientId));
  const add = (option: EmailRecipientOption) => {
    if (chosen.has(option.patientId) || recipients.length >= SCHEDULED_EMAIL_MAX_RECIPIENTS) return;
    setRecipients([...recipients, option]);
    setQuery("");
    searchRef.current?.focus();
  };
  const remove = (patientId: string) => setRecipients(recipients.filter((r) => r.patientId !== patientId));

  const pickTemplate = (key: string) => {
    setTemplateKey(key);
    const template = templates.find((tpl) => tpl.key === key);
    if (template) {
      setSubject(template.subject);
      setBody(template.body);
    }
  };

  // An SMS costs by length: a letter that also goes by SMS stays short.
  const tooLongForSms = alsoSms && body.trim().length > SCHEDULED_SMS_MAX_BODY;

  const problem = (later: boolean): string | null => {
    if (recipients.length === 0) return t("errors.noRecipients");
    if (!subject.trim() || !body.trim()) return t("errors.noMessage");
    if (later && !sendOn) return t("errors.noTime");
    if (tooLongForSms) return t("errors.tooLongForSms", { max: SCHEDULED_SMS_MAX_BODY });
    return null;
  };

  const submit = (later: boolean) => {
    const message = problem(later);
    if (message) {
      setResult({ status: "error", message });
      return;
    }
    setResult(null);
    startTransition(async () => {
      const outcome = await sendAction({
        subject: subject.trim(),
        body: body.trim(),
        patientIds: recipients.map((r) => r.patientId),
        ...(later && { sendAt: `${sendOn}:00+05:00` }),
        alsoSms,
      });
      setResult(outcome);
      if (outcome.status !== "error") {
        setRecipients([]);
        setTemplateKey("");
        setSubject("");
        setBody("");
        setSendOn(tomorrowMorning());
        setAlsoSms(false);
      }
    });
  };

  return (
    <Card as="section" padding="lg">
      <h2 className="mb-4 text-lg font-semibold text-text">{t("compose")}</h2>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${listId}-to`} className="text-sm font-medium text-text">
            {t("to")}
          </label>
          <div className="relative">
            <div className="flex min-h-11 flex-wrap items-center gap-2 rounded-md border border-border bg-surface px-2 py-1.5 focus-within:ring-2 focus-within:ring-primary-600">
              {recipients.map((r) => (
                <span
                  key={r.patientId}
                  className="inline-flex items-center gap-1 rounded-full bg-primary-50 px-2.5 py-1 text-xs font-semibold text-primary-900"
                >
                  {r.name}
                  {!r.email && <span className="font-normal text-text-muted">· {t("noEmail")}</span>}
                  <button
                    type="button"
                    onClick={() => remove(r.patientId)}
                    aria-label={t("remove", { name: r.name })}
                    className="rounded-full p-0.5 hover:bg-primary-100"
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </span>
              ))}
              <div className="flex min-w-48 flex-1 items-center gap-1.5">
                <Search aria-hidden className="size-4 shrink-0 text-text-muted" />
                <input
                  id={`${listId}-to`}
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (options[0]) add(options[0]);
                    } else if (e.key === "Backspace" && !query && recipients.length > 0) {
                      remove(recipients[recipients.length - 1]!.patientId);
                    }
                  }}
                  placeholder={t("searchPlaceholder")}
                  role="combobox"
                  aria-expanded={query.trim().length >= 2}
                  aria-controls={`${listId}-options`}
                  aria-autocomplete="list"
                  className="w-full bg-transparent py-1 text-sm outline-none"
                />
              </div>
            </div>
            {query.trim().length >= 2 && (
              <ul
                id={`${listId}-options`}
                role="listbox"
                className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border border-border bg-surface py-1 shadow-lg"
              >
                {options.length === 0 ? (
                  <li className="px-3 py-2 text-sm text-text-muted">{searching ? t("searching") : t("noMatches")}</li>
                ) : (
                  options.map((o) => (
                    <li key={o.patientId} role="option" aria-selected={chosen.has(o.patientId)}>
                      <button
                        type="button"
                        disabled={chosen.has(o.patientId)}
                        onClick={() => add(o)}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-start text-sm hover:bg-surface-muted disabled:opacity-50"
                      >
                        <span>
                          <b className="font-semibold text-text">{o.name}</b>
                          {o.mrn && <span className="text-text-muted"> · {o.mrn}</span>}
                        </span>
                        <span className="truncate text-xs text-text-muted">{o.email ?? t("noEmail")}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
          </div>
          <p className="text-xs text-text-muted">{t("toHint", { max: SCHEDULED_EMAIL_MAX_RECIPIENTS })}</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm font-medium text-text">
            {t("template")}
            <select value={templateKey} onChange={(e) => pickTemplate(e.target.value)} className={input}>
              <option value="">{t("templateBlank")}</option>
              {templates.map((tpl) => (
                <option key={tpl.key} value={tpl.key}>
                  {tpl.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium text-text">
            {t("sendOn")}
            <input
              type="datetime-local"
              value={sendOn}
              onChange={(e) => setSendOn(e.target.value)}
              className={input}
            />
            <span className="text-xs font-normal text-text-muted">{t("sendOnHint")}</span>
          </label>
        </div>

        <label className="flex flex-col gap-1 text-sm font-medium text-text">
          {t("subject")}
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={SCHEDULED_EMAIL_MAX_SUBJECT}
            className={input}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-text">
          {t("body")}
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={6}
            maxLength={SCHEDULED_EMAIL_MAX_BODY}
            className={input}
          />
          <span className="text-xs font-normal text-text-muted">{t("bodyHint", { name: "{name}" })}</span>
          {alsoSms && (
            <span className={`text-xs font-normal ${tooLongForSms ? "text-danger-fg" : "text-text-muted"}`} aria-live="polite">
              {t("smsLength", { count: body.trim().length, max: SCHEDULED_SMS_MAX_BODY })}
            </span>
          )}
        </label>

        <EmailPreviewCard
          clinicName={clinicName}
          subject={subject || t("subjectPlaceholder")}
          text={`${(body || t("bodyPlaceholder")).replaceAll("{name}", recipients[0]?.name ?? t("namePlaceholder"))}\n\n— ${senderName}, ${clinicName}`}
        />

        {result && <Alert tone={result.status === "error" ? "danger" : result.status} title={result.message} />}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <label className="me-auto flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              checked={alsoSms}
              onChange={(e) => setAlsoSms(e.target.checked)}
              className="size-4 rounded border-border-strong"
            />
            {t("alsoSms")}
          </label>
          <button
            type="button"
            disabled={pending || tooLongForSms}
            onClick={() => submit(false)}
            className={`${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`}
          >
            {t("sendNow")}
          </button>
          <button
            type="button"
            disabled={pending || tooLongForSms}
            onClick={() => submit(true)}
            className={`${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`}
          >
            {t("schedule")}
          </button>
        </div>
      </div>
    </Card>
  );
}
