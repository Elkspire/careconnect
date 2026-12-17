"use client";

import type { DashboardWidget, DashboardWidgetSetting } from "@careconnect/validation";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ToggleSwitch } from "@/components/ui/toggle-switch";

const moveClasses =
  "tap-target inline-flex items-center justify-center rounded-md border border-border text-text-muted transition hover:border-primary-500 hover:text-primary-700 disabled:opacity-30";

/**
 * Show, hide and reorder the dashboard's widgets, inside the Customise
 * dialog's form. Widgets this person can't use at this branch aren't
 * listed, but keep their setting for branches where they can.
 */
export function WidgetPicker({
  initial,
  available,
}: {
  initial: DashboardWidgetSetting[];
  available: DashboardWidget[];
}) {
  const t = useTranslations("clinic.dashboard");
  const [widgets, setWidgets] = useState(initial);
  const [announcement, setAnnouncement] = useState("");
  const listed = widgets.filter((w) => available.includes(w.widget));

  const toggle = (widget: DashboardWidget) =>
    setWidgets((all) => all.map((w) => (w.widget === widget ? { ...w, visible: !w.visible } : w)));

  /** Trades places with the next one listed, past any that aren't. */
  const move = (index: number, by: 1 | -1) => {
    const a = listed[index]!;
    const b = listed[index + by]!;
    setWidgets((all) => all.map((w) => (w === a ? b : w === b ? a : w)));
    setAnnouncement(t("movedTo", { name: t(`widgets.${a.widget}`), position: index + by + 1 }));
  };

  return (
    <>
      <input type="hidden" name="widgets" value={JSON.stringify(widgets)} />
      <ul className="flex flex-col gap-2">
        {listed.map(({ widget, visible }, i) => {
          const name = t(`widgets.${widget}`);
          return (
            <li
              key={widget}
              data-widget-row={widget}
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
            >
              <span className={`flex-1 text-sm font-medium ${visible ? "text-text" : "text-text-muted"}`}>{name}</span>
              <button
                type="button"
                className={moveClasses}
                disabled={i === 0}
                onClick={() => move(i, -1)}
                aria-label={t("moveUp", { name })}
              >
                <ArrowUp aria-hidden className="size-4" />
              </button>
              <button
                type="button"
                className={moveClasses}
                disabled={i === listed.length - 1}
                onClick={() => move(i, 1)}
                aria-label={t("moveDown", { name })}
              >
                <ArrowDown aria-hidden className="size-4" />
              </button>
              <ToggleSwitch checked={visible} onChange={() => toggle(widget)} label={name} />
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );
}
