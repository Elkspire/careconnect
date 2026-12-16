import { LockKeyhole } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { ClinicalNote } from "@/lib/api/clinical";
import { formatClinicDateTime } from "@/lib/format-time";
import { painText } from "@/lib/pain";
import { codesText, historyText } from "@/lib/visit-history";
import { BodyMap } from "./body-map";

/** A note to read, not change: it's signed, or the reader can't write notes. */
export async function NoteView({ note }: { note: ClinicalNote | null }) {
  const [t, tp, locale] = await Promise.all([
    getTranslations("visitNote"),
    getTranslations("visitNote.pain"),
    getLocale(),
  ]);
  const history = note ? historyText(t, note.history) : "";
  const sections = note
    ? [
        { label: t("historyHeading"), text: history },
        { label: t("examination"), text: note.notes },
        { label: t("diagnosis"), text: note.diagnosis },
        { label: t("codes.label"), text: codesText(note.diagnosisCodes) },
        {
          label: t("pain.heading"),
          text: note.painPoints
            .map((p) => [painText(tp, [p], t("listSeparator")), p.note && `\u2068${p.note}\u2069`].filter(Boolean).join(" · "))
            .join("\n"),
        },
      ].filter((s) => s.text)
    : [];
  return (
    <Card padding="lg" className="mt-6">
      {note?.signedAt ? (
        <p className="mb-4 flex items-start gap-2 text-sm font-semibold text-text">
          <LockKeyhole aria-hidden className="mt-0.5 size-4 shrink-0 text-primary-600" />
          {note.signedByName
            ? t("signedBy", { name: note.signedByName, date: formatClinicDateTime(note.signedAt, locale) })
            : t("signedAt", { date: formatClinicDateTime(note.signedAt, locale) })}
        </p>
      ) : (
        note && (
          <div className="mb-4">
            <Badge tone="orange">{t("draft")}</Badge>
          </div>
        )
      )}
      {sections.length === 0 ? (
        <p className="text-sm text-text-muted">{t("nothingYet")}</p>
      ) : (
        <dl data-testid="note-view" className="flex flex-col gap-4">
          {sections.map((s) => (
            <div key={s.label}>
              <dt className="text-xs font-semibold text-text-label">{s.label}</dt>
              <dd dir="auto" className="mt-1 whitespace-pre-wrap text-sm text-text">
                {s.text}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {note && note.painPoints.length > 0 && (
        <div className="mt-4">
          <BodyMap scores={Object.fromEntries(note.painPoints.map((p) => [p.site, p.score]))} />
        </div>
      )}
    </Card>
  );
}
