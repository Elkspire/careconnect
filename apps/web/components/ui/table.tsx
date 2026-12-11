import type { ReactNode } from "react";

/** Replaces .data-table — used sparingly for genuinely columnar desktop data. Wrap in TableScroll for mobile. Positioned, so screen-reader-only text in a cell scrolls with it instead of widening the page. */
export function TableScroll({ children }: { children: ReactNode }) {
  return <div className="relative overflow-x-auto rounded-lg border border-border bg-surface shadow-sm">{children}</div>;
}

export function Table({ children }: { children: ReactNode }) {
  return <table className="w-full border-collapse text-sm">{children}</table>;
}

export function Thead({ children }: { children: ReactNode }) {
  return <thead className="bg-surface-muted">{children}</thead>;
}

export function Tbody({ children }: { children: ReactNode }) {
  return <tbody>{children}</tbody>;
}

export function Tr({ children }: { children: ReactNode }) {
  return <tr className="border-b border-border last:border-b-0 hover:bg-surface-muted">{children}</tr>;
}

export function Th({ children }: { children: ReactNode }) {
  return (
    <th className="whitespace-nowrap border-b border-border bg-table-head px-3.5 py-2.5 text-start text-xs font-semibold text-text-muted">
      {children}
    </th>
  );
}

export function Td({ children }: { children: ReactNode }) {
  return <td className="px-4 py-3 align-middle text-text">{children}</td>;
}
