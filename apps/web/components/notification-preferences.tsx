"use client";

import type { NotificationPreferences } from "@careconnect/validation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ToggleSwitch } from "@/components/ui/toggle-switch";

const KINDS = ["appointmentReminders", "medicineReminders", "labResults"] as const;
const CHANNELS = ["sms", "whatsapp", "email"] as const;
/** What switching quiet hours on starts with. */
const NIGHT = { quietStart: "23:00", quietEnd: "07:00" };

const timeInput =
  "tap-target rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * What a patient is messaged about, and how. Each change is saved as it's
 * made; one that can't be is put back, with a word about it.
 */
export function NotificationPreferencesForm({
  initial,
  hasPhone,
  save,
}: {
  initial: NotificationPreferences;
  hasPhone: boolean;
  save: (prefs: NotificationPreferences) => Promise<boolean>;
}) {
  const t = useTranslations("notifications.preferences");
  const [prefs, setPrefs] = useState(initial);
  const [status, setStatus] = useState<"saved" | "failed" | "lastChannel">();
  // One save at a time, each with everything chosen so far, so an early one can't land last.
  const saved = useRef(initial);
  const queue = useRef(Promise.resolve());

  const change = (next: NotificationPreferences) => {
    if (!next.sms && !next.whatsapp && !next.email) return setStatus("lastChannel");
    setPrefs(next);
    setStatus(undefined);
    // Half-typed or no length: wait for the rest.
    if (next.quietStart !== null && (!next.quietStart || !next.quietEnd || next.quietStart === next.quietEnd)) return;
    queue.current = queue.current.then(async () => {
      const ok = await save(next).catch(() => false);
      if (ok) saved.current = next;
      else setPrefs(saved.current);
      setStatus(ok ? "saved" : "failed");
    });
  };

  const toggle = (key: (typeof KINDS)[number] | (typeof CHANNELS)[number], hint?: string) => (
    <div key={key} data-preference={key} className="flex min-h-12 items-center gap-3 py-1.5">
      <span className="text-sm text-text">
        {t(key)}
        {hint && <small className="block text-xs text-text-muted">{hint}</small>}
      </span>
      <div className="ms-auto">
        <ToggleSwitch checked={prefs[key]} onChange={() => change({ ...prefs, [key]: !prefs[key] })} label={t(key)} />
      </div>
    </div>
  );
  const heading = "mb-1 text-xs font-semibold tracking-wide text-text-muted uppercase rtl:leading-loose";

  return (
    <div className="flex flex-col gap-5">
      <section>
        <h3 className={heading}>{t("about")}</h3>
        {KINDS.map((key) => toggle(key, t(`hints.${key}`)))}
        <p className="mt-1 text-xs text-text-muted">{t("always")}</p>
      </section>
      <section>
        <h3 className={heading}>{t("how")}</h3>
        {CHANNELS.map((key) => toggle(key))}
        {!hasPhone && <p className="mt-1 text-xs text-warning-fg">{t("noPhone")}</p>}
      </section>
      <section>
        <h3 className={heading}>{t("quietHours")}</h3>
        <div data-preference="quiet" className="flex min-h-12 items-center gap-3 py-1.5">
          <span className="text-sm text-text">
            {t("quiet")}
            <small className="block text-xs text-text-muted">{t("quietHint")}</small>
          </span>
          <div className="ms-auto">
            <ToggleSwitch
              checked={prefs.quietStart !== null}
              onChange={() => change({ ...prefs, ...(prefs.quietStart === null ? NIGHT : { quietStart: null, quietEnd: null }) })}
              label={t("quiet")}
            />
          </div>
        </div>
        {prefs.quietStart !== null && (
          <div className="mt-2 flex flex-wrap gap-3">
            {(["quietStart", "quietEnd"] as const).map((key) => (
              <label key={key} className="text-xs font-semibold text-text-label">
                {t(key)}
                <input
                  type="time"
                  value={prefs[key] ?? ""}
                  onChange={(e) => change({ ...prefs, [key]: e.target.value })}
                  className={`mt-1 block ${timeInput}`}
                />
              </label>
            ))}
          </div>
        )}
      </section>
      <p role="status" className={`min-h-5 text-sm ${status === "saved" ? "text-success-fg" : "text-danger-fg"}`}>
        {status && t(`status.${status}`)}
      </p>
    </div>
  );
}
