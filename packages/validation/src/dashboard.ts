import { z } from "zod";

/** The clinic dashboard's widgets, in the order a new user sees them. */
export const DASHBOARD_WIDGET = ["kpis", "alerts", "requests", "queue", "tasks", "risk"] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGET)[number];

export interface DashboardWidgetSetting {
  widget: DashboardWidget;
  visible: boolean;
}

export const saveDashboardSchema = z.object({
  widgets: z
    .array(z.object({ widget: z.enum(DASHBOARD_WIDGET), visible: z.boolean() }))
    .max(DASHBOARD_WIDGET.length)
    .refine((list) => new Set(list.map((w) => w.widget)).size === list.length, "Each widget once"),
});
export type SaveDashboardInput = z.infer<typeof saveDashboardSchema>;

/**
 * Every widget, in the saved order. One added to the app since it was saved
 * is shown at the end; one since removed from the app is dropped.
 */
export function dashboardWidgets(
  saved: ReadonlyArray<{ widget: string; visible: boolean }> = [],
): DashboardWidgetSetting[] {
  const known = saved.filter((s): s is DashboardWidgetSetting =>
    (DASHBOARD_WIDGET as readonly string[]).includes(s.widget),
  );
  return [
    ...known,
    ...DASHBOARD_WIDGET.filter((widget) => !known.some((s) => s.widget === widget)).map((widget) => ({
      widget,
      visible: true,
    })),
  ];
}
