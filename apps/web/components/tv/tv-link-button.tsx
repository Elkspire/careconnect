"use client";

import { useState, useTransition } from "react";
import { Copy, ExternalLink, LoaderCircle, Tv } from "lucide-react";
import { useTranslations } from "next-intl";
import { Alert } from "@/components/ui/alert";
import { Modal } from "@/components/ui/overlay";
import { TV_LANGUAGES, type TvLanguage } from "@/lib/tv-language";

const BUTTON =
  "tap-target inline-flex items-center justify-center gap-2 rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted disabled:cursor-wait disabled:opacity-80";

/** Today's "Waiting-room TV": pick the TV's language, then open or copy its link. */
export function TvLinkButton({
  getKeyAction,
  replaceKeyAction,
}: {
  /** Both return the link's key, or null if it failed. */
  getKeyAction: () => Promise<string | null>;
  replaceKeyAction: () => Promise<string | null>;
}) {
  const t = useTranslations("clinic.tvLink");
  const [open, setOpen] = useState(false);
  const [tvKey, setTvKey] = useState<string | null>(null);
  const [language, setLanguage] = useState<TvLanguage>("both");
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<"copied" | "replaced" | "failed">();
  const [pending, startTransition] = useTransition();

  const load = (action: () => Promise<string | null>, done?: "replaced") =>
    startTransition(async () => {
      const key = await action().catch(() => null);
      if (key) setTvKey(key);
      setNotice(key ? done : "failed");
      setConfirming(false);
    });

  const link = tvKey ? `${window.location.origin}/tv/${tvKey}?lang=${language}` : "";

  return (
    <>
      <button
        type="button"
        className={BUTTON}
        onClick={() => {
          setOpen(true);
          setNotice(undefined);
          setConfirming(false);
          // Asked for each time: another desk may have replaced it.
          setTvKey(null);
          load(getKeyAction);
        }}
      >
        <Tv aria-hidden className="size-4" />
        {t("button")}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={t("title")} description={t("description")}>
        <div className="flex flex-col gap-5">
          {notice === "failed" && <Alert tone="danger" title={t("failed")} />}
          {!tvKey && pending && (
            <p role="status" className="flex items-center gap-2 text-sm text-text-muted">
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
              {t("loading")}
            </p>
          )}
          {tvKey && (
            <>
              <fieldset>
                <legend className="mb-2 text-sm font-semibold text-text">{t("language")}</legend>
                <div className="flex flex-wrap gap-2">
                  {TV_LANGUAGES.map((option) => (
                    <label
                      key={option}
                      className="tap-target inline-flex cursor-pointer items-center gap-2 rounded-md border border-border-strong px-4 py-2 text-sm font-semibold text-text has-checked:border-primary-600 has-checked:bg-primary-50"
                    >
                      <input
                        type="radio"
                        name="tvLanguage"
                        value={option}
                        checked={language === option}
                        onChange={() => {
                          setLanguage(option);
                          setNotice(undefined);
                        }}
                        className="accent-primary-700"
                      />
                      <span className="font-urdu">{t(`languages.${option}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div>
                <label htmlFor="tv-link" className="mb-2 block text-sm font-semibold text-text">
                  {t("link")}
                </label>
                <input
                  id="tv-link"
                  readOnly
                  dir="ltr"
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                  className="tap-target w-full rounded-md border border-border-strong bg-surface-muted px-3 py-2 text-sm text-text"
                />
                <p className="mt-1.5 text-xs text-text-muted">{t("linkHint")}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <a
                    href={link}
                    target="_blank"
                    rel="noreferrer"
                    className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                  >
                    <ExternalLink aria-hidden className="size-4" />
                    {t("open")}
                  </a>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(link);
                        setNotice("copied");
                      } catch {
                        // Clipboard blocked: select it for a manual copy.
                        document.querySelector<HTMLInputElement>("#tv-link")?.focus();
                      }
                    }}
                  >
                    <Copy aria-hidden className="size-4" />
                    {t("copy")}
                  </button>
                  <span role="status" className="text-xs font-medium text-success-fg">
                    {(notice === "copied" || notice === "replaced") && t(notice)}
                  </span>
                </div>
              </div>

              <div className="border-t border-border pt-4">
                <p className="mb-2 text-xs text-text-muted">{t("replaceHint")}</p>
                {confirming ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => load(replaceKeyAction, "replaced")}
                      className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-danger-fg px-4 py-2 text-sm font-semibold text-surface transition hover:opacity-90 disabled:cursor-wait disabled:opacity-80"
                    >
                      {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
                      {t("replaceConfirm")}
                    </button>
                    <button type="button" disabled={pending} className={BUTTON} onClick={() => setConfirming(false)}>
                      {t("cancel")}
                    </button>
                  </div>
                ) : (
                  <button type="button" className={BUTTON} onClick={() => setConfirming(true)}>
                    {t("replace")}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
