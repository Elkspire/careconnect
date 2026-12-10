import { Activity, CalendarCheck, FileText, NotebookPen, Pill, type LucideIcon } from "lucide-react";
import type { BadgeTone } from "@/components/ui/badge";
import type { TimelineKind } from "./timeline-items";

/** Each kind's icon and colours, on the timeline and in "Recent activity". */
export const KIND_ICON: Record<TimelineKind, { icon: LucideIcon; square: string; tone: BadgeTone }> = {
  visit: { icon: CalendarCheck, square: "bg-primary-50 text-primary-900", tone: "teal" },
  note: { icon: NotebookPen, square: "bg-info-bg text-info-fg", tone: "blue" },
  prescription: { icon: Pill, square: "bg-purple-bg text-purple-fg", tone: "purple" },
  record: { icon: FileText, square: "bg-neutral-bg text-neutral-fg", tone: "gray" },
  reading: { icon: Activity, square: "bg-warning-bg text-warning-fg", tone: "orange" },
};
