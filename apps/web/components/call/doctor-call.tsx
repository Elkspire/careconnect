"use client";

import { ClipboardList, FileText, FlaskConical, NotebookPen, Pill, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { CallSessionResult } from "@/app/[locale]/call-actions";
import { NoteBridgeProvider } from "@/components/notes/note-bridge";
import { CallRoom } from "./call-room";

export type SideTab = "patient" | "labs" | "aiNotes" | "notes" | "prescription" | "summary";

const ICONS = {
  patient: ClipboardList,
  labs: FlaskConical,
  aiNotes: Sparkles,
  notes: NotebookPen,
  prescription: Pill,
  summary: FileText,
} as const;
const ORDER: SideTab[] = ["patient", "labs", "aiNotes", "notes", "prescription", "summary"];

/**
 * The doctor's side of a call: the call, and beside it the patient, the
 * drafted note, the note, the prescription and the visit summary, without
 * leaving the call. An accepted draft goes into the note, which then shows.
 * Ending the call opens the summary. Each panel stays mounted when another
 * is showing, so a half-typed note isn't lost by looking at the patient.
 */
export function DoctorCall({
  join,
  clinicSlug,
  backHref,
  backLabel,
  panels,
}: {
  join: (renew?: boolean) => Promise<CallSessionResult>;
  clinicSlug: string;
  backHref: string;
  backLabel: string;
  panels: Record<SideTab, ReactNode>;
}) {
  const t = useTranslations("call.panel");
  const router = useRouter();
  const [tab, setTab] = useState<SideTab>("patient");
  const tabRefs = useRef<Partial<Record<SideTab, HTMLButtonElement | null>>>({});
  const showNote = useCallback(() => setTab("notes"), []);

  // Arrow keys move between the tabs, as a tab list should.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const next = ORDER[(ORDER.indexOf(tab) + (rtl ? -step : step) + ORDER.length) % ORDER.length]!;
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <NoteBridgeProvider onAdded={showNote}>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <CallRoom
          join={join}
          clinicSlug={clinicSlug}
          backHref={backHref}
          backLabel={backLabel}
          onEnded={() => {
            setTab("summary");
            router.refresh();
          }}
          onRecordingSaved={() => router.refresh()}
        />
        <aside className="flex min-w-0 flex-col rounded-xl border border-border bg-surface shadow-sm" aria-label={t("label")}>
          <div role="tablist" aria-label={t("label")} onKeyDown={onKey} className="flex overflow-x-auto border-b border-border px-2">
            {ORDER.map((key) => {
              const Icon = ICONS[key];
              const current = key === tab;
              return (
                <button
                  key={key}
                  ref={(el) => {
                    tabRefs.current[key] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`call-tab-${key}`}
                  aria-selected={current}
                  aria-controls={`call-panel-${key}`}
                  tabIndex={current ? 0 : -1}
                  onClick={() => setTab(key)}
                  className={`tap-target inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-semibold whitespace-nowrap transition-colors ${
                    current ? "border-primary-600 text-primary-700" : "border-transparent text-text-muted hover:text-text"
                  }`}
                >
                  <Icon aria-hidden className="size-4" />
                  {t(key)}
                </button>
              );
            })}
          </div>
          {ORDER.map((key) => (
            <div
              key={key}
              role="tabpanel"
              id={`call-panel-${key}`}
              aria-labelledby={`call-tab-${key}`}
              hidden={key !== tab}
              className="max-h-[75vh] overflow-y-auto p-4 [&>*:first-child]:mt-0"
            >
              {panels[key]}
            </div>
          ))}
        </aside>
      </div>
    </NoteBridgeProvider>
  );
}
