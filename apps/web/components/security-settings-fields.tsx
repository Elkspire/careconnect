"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import type { SecuritySettings } from "@/lib/api/clinic";

const KEYS = [
  "requireSecondStep",
  "maskPatientIdentifiers",
  "autoLockIdle",
  "recordingConsentPrompt",
] as const;

/**
 * The Security page's switches. Each posts "on" while switched on, so the
 * form's action reads them like checkboxes.
 */
export function SecuritySettingsFields({ initial }: { initial: SecuritySettings }) {
  const t = useTranslations("clinic.security");
  const [values, setValues] = useState(initial);

  return (
    <div className="flex flex-col gap-3">
      {KEYS.map((key) => (
        <div
          key={key}
          className="flex items-center gap-3 rounded-lg border border-border px-3 py-3"
        >
          <span className="min-w-0 flex-1">
            <b className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text">
              {t(`${key}.label`)}
              {/* No video consults yet: saved now, used once they exist. */}
              {key === "recordingConsentPrompt" && <Badge tone="gray">{t("notLiveYet")}</Badge>}
            </b>
            <span className="block text-xs text-text-muted">{t(`${key}.description`)}</span>
          </span>
          <ToggleSwitch
            checked={values[key]}
            onChange={() => setValues((v) => ({ ...v, [key]: !v[key] }))}
            label={t(`${key}.label`)}
          />
          {values[key] && <input type="hidden" name={key} value="on" />}
        </div>
      ))}
    </div>
  );
}
