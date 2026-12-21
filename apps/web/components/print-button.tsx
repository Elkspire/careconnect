"use client";

import { Printer } from "lucide-react";

export function PrintButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="tap-target inline-flex items-center gap-2 rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted"
    >
      <Printer aria-hidden className="size-4" />
      {label}
    </button>
  );
}
