import { Captions } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { CallTranscript } from "@/lib/api/call-transcripts";
import { formatClinicDateTime, formatClinicTime } from "@/lib/format-time";
import { Card } from "@/components/ui/card";

/**
 * A visit's saved call transcripts: when, who agreed, and every line in the
 * order it was said. Reading them is on the audit trail (the API).
 */
export async function CallTranscripts({ transcripts }: { transcripts: CallTranscript[] }) {
  const [t, locale] = await Promise.all([getTranslations("call.transcript"), getLocale()]);
  return (
    <section className="mt-6" data-call-transcripts aria-label={t("savedHeading")}>
      <Card padding="lg">
        <div className="mb-3 flex items-center gap-2">
          <Captions aria-hidden className="size-4 text-primary-600" />
          <b className="font-semibold text-text">{t("savedHeading")}</b>
        </div>
        <div className="flex flex-col divide-y divide-border">
          {transcripts.map((tr) => (
            <details key={tr.id} className="py-3" data-transcript-id={tr.id} open={transcripts.length === 1}>
              <summary className="cursor-pointer text-sm">
                <span className="font-semibold text-text">
                  {tr.startedAt ? formatClinicDateTime(tr.startedAt, locale) : "—"}
                </span>{" "}
                <span className="text-text-muted">
                  · {t("savedLines", { count: tr.lines.length })} ·{" "}
                  {t("savedAgreed", { names: tr.consents.map((c) => c.personName).join(", ") })}
                </span>
              </summary>
              {tr.lines.length === 0 ? (
                <p className="mt-2 text-sm text-text-muted">{t("savedEmpty")}</p>
              ) : (
                <ol className="mt-3 flex flex-col gap-2">
                  {tr.lines.map((l) => (
                    <li key={l.id} className="text-sm">
                      <p className="text-xs text-text-muted">
                        <bdi className="font-semibold text-text">{l.speakerName}</bdi> {formatClinicTime(l.spokenAt, locale)}
                      </p>
                      <p lang={l.lang} dir={l.lang === "ur" ? "rtl" : "ltr"} className="break-words text-text">
                        {l.text ?? t("savedUnreadable")}
                      </p>
                      {l.translation && l.translationLang && (
                        <p
                          lang={l.translationLang}
                          dir={l.translationLang === "ur" ? "rtl" : "ltr"}
                          className="break-words text-text-muted"
                        >
                          {l.translation}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </details>
          ))}
        </div>
      </Card>
    </section>
  );
}
