import type { getTranslations } from "next-intl/server";
import type { ClinicAppointmentSummary, PatientTimeline } from "@/lib/api/clinic";
import { formatClinicDay, formatClinicTime } from "@/lib/format-time";
import { painText } from "@/lib/pain";
import { codesText, diagnosisTitle, historyText } from "@/lib/visit-history";
import { bloodPressure, readingFlag, type Ranges } from "@/lib/readings";
import type { BadgeTone } from "@/components/ui/badge";
import { statusTone } from "@/components/ui/status-badge";

export const TIMELINE_KINDS = ["visit", "note", "prescription", "record", "reading"] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

/** One entry, already worded: the server formats dates so the browser can't disagree. */
export interface TimelineItem {
  key: string;
  kind: TimelineKind;
  at: string;
  date: string;
  time: string;
  title: string;
  lines: string[];
  badge?: { label: string; tone: BadgeTone };
  /** Who wrote, prescribed or measured it. */
  by?: string;
  href?: { to: string; label: string };
  recordId?: string;
  /** A visit that didn't take place (cancelled, missed, never confirmed, or still "booked"): not "Recent activity". */
  didNotHappen?: boolean;
}

const joined = (parts: Array<string | null | undefined>) => parts.filter(Boolean).join(" · ");

/** Keeps "84 bpm" together in a right-to-left line, where the number would move to the next unit. */
const isolated = (text: string) => `\u2068${text}\u2069`;

/**
 * Visits, notes, prescriptions, records and readings as one list, newest
 * first. `timeline` is null for staff who may only see the visits.
 */
export function timelineItems({
  t,
  tn,
  tp,
  locale,
  clinicSlug,
  visits,
  timeline,
  ranges,
  canWriteNotes,
}: {
  t: Awaited<ReturnType<typeof getTranslations<never>>>;
  /** "visitNote": the note's history chips. */
  tn: Awaited<ReturnType<typeof getTranslations<"visitNote">>>;
  /** "visitNote.pain". */
  tp: Awaited<ReturnType<typeof getTranslations<"visitNote.pain">>>;
  locale: string;
  clinicSlug: string;
  visits: ClinicAppointmentSummary[];
  timeline: PatientTimeline | null;
  /** What each reading is judged by (lib/readings). */
  ranges: Ranges;
  canWriteNotes: boolean;
}): TimelineItem[] {
  const when = (at: string) => ({ at, date: formatClinicDay(at, locale), time: formatClinicTime(at, locale) });
  const notePage = (appointmentId: string) => `/clinic/${clinicSlug}/clinical-notes/${appointmentId}`;
  const by = (key: "writtenBy" | "prescribedBy" | "measuredBy", name: string | null) =>
    name ? t(`clinic.record.${key}`, { name }) : undefined;
  const noted = new Set(timeline?.notes.map((n) => n.appointmentId));

  const items: TimelineItem[] = [
    ...visits.map((v) => ({
      key: `visit-${v.appointmentId}`,
      kind: "visit" as const,
      ...when(v.scheduledStart),
      title: `${t(`visitTypes.${v.visitType}`)} · ${v.practitionerName}`,
      lines: [v.reason, v.fromMrn && t("clinic.duplicates.fromRecord", { mrn: v.fromMrn })].filter(
        (l): l is string => !!l,
      ),
      badge: { label: t(`patient.status.${v.status}`), tone: statusTone("appointment", v.status) },
      didNotHappen: v.status !== "checked_in" && v.status !== "completed",
      // A visit that has its note links to it from the note's own entry. A
      // merged record's note may be missing only because this person can't see it.
      href:
        timeline &&
        canWriteNotes &&
        !v.fromMrn &&
        !noted.has(v.appointmentId) &&
        (v.status === "checked_in" || v.status === "completed")
          ? { to: notePage(v.appointmentId), label: t("clinic.record.writeNote") }
          : undefined,
    })),
    ...(timeline?.notes ?? []).map((n) => ({
      key: `note-${n.appointmentId}`,
      kind: "note" as const,
      ...when(n.at),
      title: diagnosisTitle(n) || t("clinic.record.noDiagnosis"),
      lines: [
        ...codesText(n.diagnosisCodes).split("\n"),
        historyText(tn, n.history),
        painText(tp, n.painPoints, tn("listSeparator")),
        n.excerpt,
      ].filter(Boolean),
      badge: n.signed ? undefined : { label: tn("draft"), tone: "orange" as const },
      by: by("writtenBy", n.authorName),
      href: { to: notePage(n.appointmentId), label: t("clinic.record.openNote") },
    })),
    ...(timeline?.prescriptions ?? []).map((p) => ({
      key: `prescription-${p.appointmentId}`,
      kind: "prescription" as const,
      ...when(p.at),
      title: t("clinic.record.medicines", { count: p.items.length }),
      lines: p.items.map((i) => joined([i.drugName, i.dosage, i.frequency, i.duration])),
      badge: p.awaitingCosign
        ? { label: t("clinic.record.awaitingCosign"), tone: "orange" as const }
        : undefined,
      by: by("prescribedBy", p.prescribedByName),
      href: { to: notePage(p.appointmentId), label: t("clinic.record.openPrescription") },
    })),
    ...(timeline?.records ?? []).map((r) => ({
      key: `record-${r.id}`,
      kind: "record" as const,
      ...when(r.createdAt),
      title: r.fileName,
      lines: [
        joined([
          t(`vault.types.${r.recordType}`),
          t(r.source === "clinic_push" ? "clinic.record.addedByClinic" : "clinic.record.addedByPatient"),
        ]),
      ],
      recordId: r.id,
    })),
    ...(timeline?.readings ?? []).map((r) => {
      const flag = readingFlag(ranges, r);
      const bp = bloodPressure(r);
      return {
        key: `reading-${r.appointmentId}`,
        kind: "reading" as const,
        ...when(r.at),
        title: joined([
          bp && t("clinic.record.bpValue", { value: bp }),
          r.pulseBpm !== null && t("clinic.record.pulseValue", { value: r.pulseBpm }),
          r.weightKg !== null && t("clinic.record.weightValue", { value: Number(r.weightKg) }),
          r.glucoseMgDl !== null && t("clinic.record.glucoseValue", { value: r.glucoseMgDl }),
          r.spo2Percent !== null && t("clinic.record.spo2Value", { value: r.spo2Percent }),
          r.temperatureF !== null && t("clinic.record.temperatureValue", { value: Number(r.temperatureF) }),
        ].map((part) => (part ? isolated(part) : null))),
        lines: [],
        badge: flag ? { label: t(`clinic.record.flags.${flag}`), tone: flag === "high" ? ("red" as const) : ("orange" as const) } : undefined,
        by: by("measuredBy", r.recordedByName),
      };
    }),
  ];
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
