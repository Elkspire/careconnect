import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { PrescriptionItem } from "@/lib/api/clinical";

/** A prescription to read, not to change. `warning` is said under the drug it's about. */
export function PrescriptionLines({
  items,
  warning,
}: {
  items: PrescriptionItem[];
  warning?: (item: PrescriptionItem) => ReactNode;
}) {
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface-muted px-3">
      {items.map((item, i) => {
        const warned = warning?.(item);
        return (
          <li key={i} className="py-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span>
                <b className="font-semibold text-text">
                  <bdi>{item.drugName}</bdi>
                </b>
                {item.instructions && <span className="ms-1.5 text-text-muted">{item.instructions}</span>}
              </span>
              <span className="text-text-muted">
                {[item.dosage, item.frequency, item.duration].filter(Boolean).map((part, j) => (
                  <span key={j}>
                    {j > 0 && " · "}
                    <bdi>{part}</bdi>
                  </span>
                ))}
              </span>
            </div>
            {item.directionsUr && (
              <p dir="rtl" lang="ur" className="font-urdu text-sm leading-loose text-text">
                {item.directionsUr}
              </p>
            )}
            {warned && (
              <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-danger-fg">
                <TriangleAlert aria-hidden className="size-4 shrink-0" />
                {warned}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
