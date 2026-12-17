"use client";

import { useOptimistic, useTransition } from "react";

/** Ticks a task off, or reopens it, at once; goes back if it couldn't be saved. */
export function TaskCheckbox({
  done,
  label,
  action,
}: {
  done: boolean;
  label: string;
  action: (done: boolean) => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(done);
  return (
    <label className="-m-3 inline-flex shrink-0 cursor-pointer p-3">
      <input
        type="checkbox"
        checked={shown}
        aria-label={label}
        aria-busy={pending || undefined}
        onChange={(e) => {
          const next = e.target.checked;
          if (pending) return;
          startTransition(async () => {
            setShown(next);
            await action(next);
          });
        }}
        className="size-5 cursor-pointer accent-primary-700"
      />
    </label>
  );
}
