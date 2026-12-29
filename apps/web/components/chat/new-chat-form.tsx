"use client";

import { CHAT_MAX_BODY } from "@careconnect/shared-types";
import { SendHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { startChatAction, type StartChatState } from "@/app/[locale]/chat-actions";
import { SubmitButton } from "@/components/ui/submit-button";

type Option = { value: string; label: string };

const field =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Who it's about, who it's to, and the first message. */
export function NewChatForm({ people, to }: { people: Option[]; to: Option[] }) {
  const t = useTranslations("chat");
  const [state, action] = useActionState<StartChatState, FormData>(startChatAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-5" data-new-chat>
      {state?.error && (
        <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
          {t(`startErrors.${state.error}`)}
        </p>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-text">{t("aboutLabel")}</span>
        <select name="about" className={field} defaultValue="">
          {people.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-text-muted">{t("aboutHint")}</span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-text">{t("toLabel")}</span>
        <select name="to" className={field} required defaultValue={to[0]?.value}>
          {to.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-text-muted">{t("toHint")}</span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-text">{t("firstMessageLabel")}</span>
        <textarea name="body" required maxLength={CHAT_MAX_BODY} rows={5} placeholder={t("placeholder")} className={field} />
        <span className="text-xs text-text-muted">{t("firstMessageHint")}</span>
      </label>
      <SubmitButton className="self-start">
        <SendHorizontal aria-hidden className="size-4 rtl:-scale-x-100" />
        {t("sendRequest")}
      </SubmitButton>
    </form>
  );
}
