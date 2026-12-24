"use client";

import { MicOff, MonitorUp, Signal, SignalLow, SignalMedium, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { RefObject } from "react";
import type { QualityReading } from "@/lib/call-quality";

/** Each side's state, sent to the other over the call's data channel. */
export interface PeerState {
  mic: boolean;
  /** Its camera is on and being sent. */
  cam: boolean;
  screen: boolean;
  /** It asked for audio only: no video either way (a screen it shares still goes). */
  audioOnly: boolean;
  quality: QualityReading["quality"] | null;
}

export interface DeviceLists {
  mics: MediaDeviceInfo[];
  cams: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
}

export const pill =
  "inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1 text-xs font-semibold text-white";

const BARS = { good: Signal, fair: SignalMedium, poor: SignalLow } as const;
const TONE = { good: "text-emerald-300", fair: "text-amber-300", poor: "text-red-300" } as const;

/** Signal bars and a word for this side's connection; the numbers on hover. */
export function QualityBadge({ reading }: { reading: QualityReading }) {
  const t = useTranslations("call");
  const Bars = BARS[reading.quality];
  const details = t("qualityDetails", {
    rtt: reading.rttMs ?? "—",
    loss: reading.lossPercent,
    kbps: reading.kbpsIn,
  });
  return (
    <span className={pill} title={details} data-quality={reading.quality}>
      <Bars aria-hidden className={`size-4 ${TONE[reading.quality]}`} />
      {t(`quality.${reading.quality}`)}
      <span className="sr-only">. {details}</span>
    </span>
  );
}

/** What the other side is doing that this side can't see: muted, sharing, audio only, a weak line. */
export function RemoteNotes({ name, state }: { name: string; state: PeerState | null }) {
  const t = useTranslations("call");
  if (!state) return null;
  return (
    <>
      {!state.mic && (
        <span className={pill} data-remote="muted">
          <MicOff aria-hidden className="size-3.5" />
          {t("theyMuted", { name })}
        </span>
      )}
      {state.screen && (
        <span className={pill} data-remote="sharing">
          <MonitorUp aria-hidden className="size-3.5" />
          {t("theyAreSharing", { name })}
        </span>
      )}
      {state.audioOnly && !state.screen && (
        <span className={pill} data-remote="audio-only">
          {t("theyAudioOnly", { name })}
        </span>
      )}
      {state.quality === "poor" && (
        <span className={pill} data-remote="weak">
          <SignalLow aria-hidden className="size-3.5 text-red-300" />
          {t("theirQualityPoor", { name })}
        </span>
      )}
    </>
  );
}

const select =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Which microphone, camera and speaker the call uses. */
export function DeviceSettings({
  devices,
  chosen,
  showCamera,
  canPickSpeaker,
  onPick,
  onClose,
  panelRef,
}: {
  devices: DeviceLists;
  chosen: { mic: string; cam: string; speaker: string };
  showCamera: boolean;
  canPickSpeaker: boolean;
  onPick: (kind: "mic" | "cam" | "speaker", deviceId: string) => void;
  onClose: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
}) {
  const t = useTranslations("call");
  const label = (d: MediaDeviceInfo, i: number) => d.label || `${t("defaultDevice")} ${i + 1}`;
  const field = (kind: "mic" | "cam" | "speaker", title: string, list: MediaDeviceInfo[]) => (
    <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-label">
      {title}
      <select
        className={select}
        value={chosen[kind]}
        onChange={(e) => onPick(kind, e.target.value)}
        data-device={kind}
      >
        {list.length === 0 && <option value="">{t("defaultDevice")}</option>}
        {list.map((d, i) => (
          <option key={d.deviceId || i} value={d.deviceId}>
            {label(d, i)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t("settings")}
      className="flex w-full max-w-md flex-col gap-3 self-center rounded-xl border border-border bg-surface p-4 shadow-lg"
    >
      <div className="flex items-center justify-between">
        <b className="text-sm text-text">{t("settings")}</b>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("close")}
          className="tap-target inline-flex size-8 items-center justify-center rounded-full text-text-muted hover:bg-surface-muted"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {field("mic", t("microphone"), devices.mics)}
      {showCamera && field("cam", t("camera"), devices.cams)}
      {canPickSpeaker && field("speaker", t("speaker"), devices.speakers)}
    </div>
  );
}
