/** How a call's connection is doing, as the consult room shows it. */
export type CallQuality = "good" | "fair" | "poor";

/** What one read of the connection's stats says (counters are totals since it started). */
export interface StatsSample {
  /** ms since some fixed point (performance.now()). */
  at: number;
  /** Round trip on the connection in use, ms; null before it's measured. */
  rttMs: number | null;
  packetsReceived: number;
  packetsLost: number;
  bytesReceived: number;
}

export interface QualityReading {
  quality: CallQuality;
  rttMs: number | null;
  /** Of what should have arrived since the last read. */
  lossPercent: number;
  kbpsIn: number;
}

/** Past these it's fair; past the second ones, poor. */
const RTT_FAIR_MS = 300;
const RTT_POOR_MS = 600;
const LOSS_FAIR = 3;
const LOSS_POOR = 8;

/** Picks out the numbers that matter from a peer connection's getStats(). */
export function readStats(report: RTCStatsReport, at: number): StatsSample {
  let pairId: string | undefined;
  report.forEach((s: { type: string; selectedCandidatePairId?: string }) => {
    if (s.type === "transport" && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId;
  });
  let rttMs: number | null = null;
  let packetsReceived = 0;
  let packetsLost = 0;
  let bytesReceived = 0;
  report.forEach(
    (s: {
      type: string;
      id: string;
      state?: string;
      nominated?: boolean;
      currentRoundTripTime?: number;
      packetsReceived?: number;
      packetsLost?: number;
      bytesReceived?: number;
    }) => {
      if (s.type === "candidate-pair") {
        const inUse = pairId ? s.id === pairId : s.nominated && s.state === "succeeded";
        if (inUse && typeof s.currentRoundTripTime === "number") rttMs = Math.round(s.currentRoundTripTime * 1000);
      } else if (s.type === "inbound-rtp") {
        packetsReceived += s.packetsReceived ?? 0;
        packetsLost += Math.max(0, s.packetsLost ?? 0);
        bytesReceived += s.bytesReceived ?? 0;
      }
    },
  );
  return { at, rttMs, packetsReceived, packetsLost, bytesReceived };
}

/**
 * Rates the connection between two reads. Nothing arriving at all (while
 * connected) is poor: even a muted microphone or a camera that's off still
 * sends a little.
 */
export function rateConnection(prev: StatsSample | null, next: StatsSample): QualityReading {
  const received = prev ? next.packetsReceived - prev.packetsReceived : next.packetsReceived;
  const lost = prev ? next.packetsLost - prev.packetsLost : next.packetsLost;
  const seconds = prev ? (next.at - prev.at) / 1000 : 0;
  const bytes = prev ? next.bytesReceived - prev.bytesReceived : 0;
  const expected = received + Math.max(0, lost);
  const lossPercent = expected > 0 ? Math.round((Math.max(0, lost) / expected) * 1000) / 10 : 0;
  const kbpsIn = seconds > 0 ? Math.round((bytes * 8) / 1000 / seconds) : 0;
  const silent = prev !== null && received <= 0;
  const rtt = next.rttMs;
  const quality: CallQuality =
    silent || (rtt !== null && rtt > RTT_POOR_MS) || lossPercent > LOSS_POOR
      ? "poor"
      : (rtt !== null && rtt > RTT_FAIR_MS) || lossPercent > LOSS_FAIR
        ? "fair"
        : "good";
  return { quality, rttMs: rtt, lossPercent, kbpsIn };
}

const RANK: Record<CallQuality, number> = { good: 0, fair: 1, poor: 2 };

/** The worst of the last few readings, so one bad second doesn't flicker the bars. */
export function steadyQuality(recent: CallQuality[]): CallQuality {
  return recent.reduce<CallQuality>((worst, q) => (RANK[q] > RANK[worst] ? q : worst), "good");
}

/** The worst of several connections' ratings: how this side's line is doing overall. */
export function worstQuality(qualities: CallQuality[]): CallQuality {
  return steadyQuality(qualities);
}
