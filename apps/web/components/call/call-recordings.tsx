"use client";

import { Loader2, Mic, Play } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { CallRecording } from "@/lib/api/video";
import { formatClinicDateTime } from "@/lib/format-time";
import { Card } from "@/components/ui/card";

const duration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * A visit's call recordings: when, how long, who agreed. Playing one asks
 * for a short-lived link, which is on the audit trail.
 */
export function CallRecordings({
  recordings,
  play,
}: {
  recordings: CallRecording[];
  play: (recordingId: string) => Promise<string | null>;
}) {
  const t = useTranslations("call");
  const locale = useLocale();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const open = async (id: string) => {
    setBusy(id);
    setFailed(null);
    const url = await play(id);
    setBusy(null);
    if (url) setUrls((all) => ({ ...all, [id]: url }));
    else setFailed(id);
  };

  return (
    <section className="mt-6" data-call-recordings aria-label={t("recordings")}>
      <Card padding="lg">
        <div className="mb-3 flex items-center gap-2">
          <Mic aria-hidden className="size-4 text-primary-600" />
          <b className="font-semibold text-text">{t("recordings")}</b>
        </div>
        <ul className="flex flex-col divide-y divide-border">
          {recordings.map((r) => {
            const agreed = r.consents.map((c) =>
              c.withdrawnAt ? t("recordingAgreedThenStopped", { name: c.personName }) : c.personName,
            );
            return (
              <li key={r.id} className="flex flex-col gap-2 py-3" data-recording-id={r.id}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-semibold text-text">
                    {formatClinicDateTime(r.startedAt ?? r.askedAt, locale)}
                  </span>
                  {r.durationSeconds !== null && (
                    <span className="text-text-muted tabular-nums">{duration(r.durationSeconds)}</span>
                  )}
                  {r.status !== "saved" && <span className="text-danger-fg">{t("recordingNotSaved")}</span>}
                </div>
                <p className="text-xs text-text-muted">{t("recordingAgreed", { names: agreed.join(", ") })}</p>
                {r.status === "saved" &&
                  (urls[r.id] ? (
                    // Sound only: nothing to caption.
                    <audio controls autoPlay src={urls[r.id]} className="w-full" data-recording-player />
                  ) : (
                    <button
                      type="button"
                      onClick={() => void open(r.id)}
                      disabled={busy === r.id}
                      className="tap-target inline-flex items-center gap-2 self-start rounded-lg border border-border-strong px-3 py-1.5 text-sm font-semibold text-text hover:bg-surface-muted disabled:opacity-50"
                    >
                      {busy === r.id ? (
                        <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
                      ) : (
                        <Play aria-hidden className="size-4" />
                      )}
                      {t("playRecording")}
                    </button>
                  ))}
                {failed === r.id && (
                  <p role="alert" className="text-sm text-danger-fg">
                    {t("playFailed")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </section>
  );
}
