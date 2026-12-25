"use client";

import { CALL_MAX_GUESTS } from "@careconnect/shared-types";
import { Check, Copy, Loader2, MicOff, MonitorUp, Signal, SignalLow, SignalMedium, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type FormEvent, type RefObject } from "react";
import type { CallGuest } from "@/lib/api/video";
import type { QualityReading } from "@/lib/call-quality";
import type { InviteResult } from "@/app/[locale]/call-actions";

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

const input =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const smallPrimary =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:opacity-50";

/**
 * Caregivers: who's invited or in the call, and texting someone new a link.
 * In the sandbox (no email service) the link is shown to copy instead.
 */
export function InvitePanel({
  guests,
  inCall,
  onInvite,
  onRemove,
  onClose,
  panelRef,
}: {
  guests: CallGuest[];
  /** Identities of the people connected in the call now. */
  inCall: string[];
  onInvite: (input: { fullName: string; email: string }) => Promise<InviteResult>;
  onRemove: (guest: CallGuest) => Promise<void>;
  onClose: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
}) {
  const t = useTranslations("call");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const full = guests.length >= CALL_MAX_GUESTS;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    setLink(null);
    setCopied(false);
    const result = await onInvite({
      fullName: String(data.get("fullName") ?? ""),
      email: String(data.get("email") ?? ""),
    });
    setBusy(false);
    if (result.status === "error") {
      setError(t(`inviteErrors.${result.reason}`));
      return;
    }
    form.reset();
    setLink(result.link);
  };
  const copy = async () => {
    if (!link) return;
    await navigator.clipboard?.writeText(link).catch(() => undefined);
    setCopied(true);
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t("caregivers")}
      data-invite-panel
      className="flex w-full max-w-md flex-col gap-3 self-center rounded-xl border border-border bg-surface p-4 shadow-lg"
    >
      <div className="flex items-center justify-between">
        <b className="text-sm text-text">{t("caregivers")}</b>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("close")}
          className="tap-target inline-flex size-8 items-center justify-center rounded-full text-text-muted hover:bg-surface-muted"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <p className="text-xs text-text-muted">{t("caregiversHint", { max: CALL_MAX_GUESTS })}</p>

      {guests.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {guests.map((g) => (
            <li key={g.id} className="flex items-center gap-3 px-3 py-2" data-guest={g.fullName}>
              <div className="min-w-0 flex-1">
                <bdi className="block truncate text-sm font-semibold text-text">{g.fullName}</bdi>
                <span className="text-xs text-text-muted">
                  <bdi dir="ltr">{g.email}</bdi> ·{" "}
                  {inCall.includes(g.identity)
                    ? t("guestInCall")
                    : g.delivery?.status === "sent"
                      ? t("guestTextSent")
                      : t("guestTextNotSent")}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void onRemove(g)}
                aria-label={t("removeGuest", { name: g.fullName })}
                title={t("removeGuest", { name: g.fullName })}
                className="tap-target inline-flex size-9 items-center justify-center rounded-full text-danger-fg hover:bg-danger-bg"
              >
                <Trash2 aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {link && (
        <div className="flex flex-col gap-2 rounded-lg bg-surface-muted p-3" data-sandbox-link>
          <p className="text-xs text-text-muted">{t("sandboxLink")}</p>
          <div className="flex gap-2">
            <input readOnly value={link} dir="ltr" aria-label={t("sandboxLinkLabel")} className={`${input} font-mono text-xs`} />
            <button type="button" onClick={() => void copy()} className={smallPrimary}>
              {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
              {copied ? t("copied") : t("copyLink")}
            </button>
          </div>
        </div>
      )}

      {full ? (
        <p className="text-sm text-text-muted">{t("inviteErrors.too_many")}</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-label">
            {t("caregiverName")}
            <input name="fullName" required minLength={2} maxLength={80} autoComplete="off" className={input} />
          </label>
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-label">
            {t("caregiverEmail")}
            <input
              name="email"
              required
              type="email"
              inputMode="email"
              dir="ltr"
              placeholder="name@example.com"
              autoComplete="off"
              className={input}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-danger-fg">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className={`${smallPrimary} self-start`}>
            {busy && <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />}
            {busy ? t("sending") : t("sendLink")}
          </button>
        </form>
      )}
    </div>
  );
}

/** The question to the patient and caregivers: may the doctor record? */
export function RecordingPrompt({
  by,
  busy,
  onAnswer,
}: {
  by: string;
  busy: boolean;
  onAnswer: (allow: boolean) => void;
}) {
  const t = useTranslations("call");
  return (
    <div
      role="alertdialog"
      aria-labelledby="record-prompt-title"
      aria-describedby="record-prompt-body"
      data-record-prompt
      className="flex flex-col gap-3 rounded-xl border-2 border-red-300 bg-surface p-4 shadow-lg"
    >
      <b id="record-prompt-title" className="text-sm text-text">
        {t("recordPromptTitle", { name: by })}
      </b>
      <p id="record-prompt-body" className="text-sm text-text-muted">
        {t("recordPromptBody")}
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => onAnswer(true)} className={smallPrimary}>
          {t("recordAllow")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAnswer(false)}
          className="tap-target inline-flex items-center justify-center rounded-lg border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text hover:bg-surface-muted disabled:opacity-50"
        >
          {t("recordDeny")}
        </button>
      </div>
    </div>
  );
}

/** The red dot everyone sees while a recording is on. */
export function RecordingBadge() {
  const t = useTranslations("call");
  return (
    <span className={pill} data-recording="on">
      <span aria-hidden className="size-2.5 rounded-full bg-red-500 motion-safe:animate-pulse" />
      {t("recordOn")}
    </span>
  );
}
