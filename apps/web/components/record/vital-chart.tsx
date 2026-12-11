"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ReadingFlag, VitalTarget } from "@/lib/readings";

export interface ChartPoint {
  at: number;
  value: number;
  /** Already formatted on the server, so the browser can't disagree. */
  date: string;
  flag: ReadingFlag | null;
}

const HEIGHT = 176;
const M = { top: 12, right: 14, bottom: 26, left: 40 };

/** A round step that gives about `count` ticks over `span`. */
function niceStep(span: number, count = 4) {
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
}

/** Ticks and domain covering the readings and both ends of the target. */
function yScale(points: ChartPoint[], target: VitalTarget | null) {
  const values = [
    ...points.map((p) => p.value),
    ...[target?.low, target?.high].filter((v): v is number => v != null),
  ];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = hi > lo ? (hi - lo) * 0.12 : Math.max(Math.abs(hi) * 0.05, 1);
  lo -= pad;
  hi += pad;
  const step = niceStep(hi - lo);
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  if (ticks[ticks.length - 1]! < hi) ticks.push(ticks[ticks.length - 1]! + step);
  return { ticks, min: ticks[0]!, max: ticks[ticks.length - 1]! };
}

/**
 * One measure over time: a line through the readings, the target range
 * as a band behind it, and a tooltip on hover or arrow keys. Time runs
 * left to right in either language. The table under the charts has the
 * same readings for anyone who can't use this one.
 */
export function VitalChart({
  label,
  points,
  target,
  unit,
  flagLabels,
}: {
  /** What the chart shows, for screen readers. */
  label: string;
  /** Oldest first. */
  points: ChartPoint[];
  target: VitalTarget | null;
  unit: string;
  flagLabels: Record<"high" | "low", string>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { ticks, min, max } = yScale(points, target);
  const plotW = Math.max(width - M.left - M.right, 1);
  const plotH = HEIGHT - M.top - M.bottom;
  const first = points[0]!.at;
  const last = points[points.length - 1]!.at;
  const x = (at: number) => M.left + (last === first ? plotW / 2 : ((at - first) / (last - first)) * plotW);
  const y = (v: number) => M.top + (1 - (v - min) / (max - min)) * plotH;
  const band = target && {
    top: y(Math.min(target.high ?? max, max)),
    bottom: y(Math.max(target.low ?? min, min)),
  };
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");

  const nearest = (clientX: number) => {
    const left = box.current!.getBoundingClientRect().left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.at) - (clientX - left)) < Math.abs(x(points[best]!.at) - (clientX - left))) best = i;
    });
    return best;
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.min(Math.max((i ?? points.length - 1) + step, 0), points.length - 1));
  };
  const shown = active !== null ? points[active] : null;

  return (
    <div ref={box} dir="ltr" className="relative" style={{ height: HEIGHT }}>
      {width > 0 && (
        <svg
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={label}
          tabIndex={0}
          className="touch-pan-y rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600"
          onPointerMove={(e: PointerEvent) => setActive(nearest(e.clientX))}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive(points.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line x1={M.left} x2={width - M.right} y1={y(v)} y2={y(v)} className="stroke-table-line" />
              <text x={M.left - 6} y={y(v)} dy="0.32em" textAnchor="end" className="fill-text-muted text-[11px]">
                {v}
              </text>
            </g>
          ))}
          {band && band.bottom > band.top && (
            <g data-band>
              <rect
                x={M.left}
                width={plotW}
                y={band.top}
                height={band.bottom - band.top}
                className="fill-success-bg opacity-80"
              />
              {[target.high !== null && band.top, target.low !== null && band.bottom]
                .filter((v): v is number => v !== false)
                .map((v) => (
                  <line
                    key={v}
                    x1={M.left}
                    x2={width - M.right}
                    y1={v}
                    y2={v}
                    strokeDasharray="4 3"
                    className="stroke-success-fg opacity-60"
                  />
                ))}
            </g>
          )}
          {shown && (
            <line
              x1={x(shown.at)}
              x2={x(shown.at)}
              y1={M.top}
              y2={M.top + plotH}
              className="stroke-border-strong"
            />
          )}
          <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" className="stroke-primary-600" />
          {points.map((p, i) => {
            const out = p.flag === "high" || p.flag === "low";
            return (
              <circle
                key={i}
                cx={x(p.at)}
                cy={y(p.value)}
                r={i === active ? 6 : 4.5}
                strokeWidth={2}
                data-flag={p.flag ?? undefined}
                className={`stroke-surface ${out ? "fill-danger-fg" : "fill-primary-600"}`}
              />
            );
          })}
          <text x={M.left} y={HEIGHT - 6} className="fill-text-muted text-[11px]">
            {points[0]!.date}
          </text>
          {points.length > 1 && (
            <text x={width - M.right} y={HEIGHT - 6} textAnchor="end" className="fill-text-muted text-[11px]">
              {points[points.length - 1]!.date}
            </text>
          )}
        </svg>
      )}
      {shown && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-md"
          style={{
            left: Math.min(Math.max(x(shown.at), 60), width - 60),
            top: Math.max(y(shown.value) - 10, 44),
          }}
        >
          <p className="text-text-muted">{shown.date}</p>
          <p className="font-semibold text-text">
            {shown.value} {unit}
            {(shown.flag === "high" || shown.flag === "low") && (
              <span className="ms-1.5 font-semibold text-danger-fg">{flagLabels[shown.flag]}</span>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
