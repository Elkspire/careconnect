"use client";

import type { CallRecordingMime, CallRole } from "@careconnect/shared-types";
import {
  AudioLines,
  Captions,
  CaptionsOff,
  Circle,
  ExternalLink,
  Languages,
  Loader2,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  Phone,
  PhoneOff,
  Settings,
  Square,
  UserPlus,
  Video,
  VideoOff,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Link } from "@/i18n/navigation";
import type { CallGuest, CallSession, VideoSignal } from "@/lib/api/video";
import {
  rateConnection,
  readStats,
  steadyQuality,
  worstQuality,
  type CallQuality,
  type QualityReading,
  type StatsSample,
} from "@/lib/call-quality";
import { formatClinicTime } from "@/lib/format-time";
import { recordPath } from "@/lib/record-path";
import {
  answerRecordingAction,
  askToRecordAction,
  callConnectedAction,
  cancelRecordingAction,
  endCallAction,
  finishRecordingAction,
  inviteGuestAction,
  listGuestsAction,
  pollSignalsAction,
  recordingUploadUrlAction,
  removeGuestAction,
  sendSignalAction,
  startRecordingAction,
  withdrawRecordingAction,
  type CallRefusal,
  type CallSessionResult,
} from "@/app/[locale]/call-actions";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import {
  DeviceSettings,
  InvitePanel,
  pill,
  QualityBadge,
  RecordingBadge,
  RecordingPrompt,
  RemoteNotes,
  type DeviceLists,
  type PeerState,
} from "./call-parts";
import { CaptionOverlay, TranscriptCard, TranscriptPrompt } from "./call-transcript";
import { useCallTranscript, type TxMessage } from "./use-call-transcript";

/** How often to look for messages: quickly while anyone is connecting. */
const POLL_CONNECTING_MS = 1000;
const POLL_CONNECTED_MS = 2500;
/** A connection that hasn't come back by itself after this is started again. */
const RECOVER_AFTER_MS = 10_000;
/** Renew the call token this long before it runs out. */
const RENEW_BEFORE_MS = 60_000;
/** Offline when the token was due: try renewing again this soon. */
const RENEW_RETRY_MS = 5_000;
/** How often to read the connections' stats, and how many reads the bars smooth over. */
const STATS_MS = 2000;
const STEADY_READS = 2;
/** Weak this many reads in a row: suggest audio only. */
const WEAK_READS_TO_SUGGEST = 3;
/** The mic meter's refresh. */
const LEVEL_MS = 100;
/** Recordings: sound only, at a rate that keeps an hour near 14 MB. */
const RECORD_BITS_PER_SECOND = 32_000;
const RECORD_SLICE_MS = 5000;

/** How long to wait before renewing a token that runs out at `expiresAt`. */
function msUntilRenew(expiresAt: string): number {
  return Math.max(5_000, Date.parse(expiresAt) - Date.now() - RENEW_BEFORE_MS);
}

/** A clock for rates and durations (not shown as a time of day). */
function nowMs(): number {
  return performance.now();
}

/** Whole minutes (at least one) since `start`, a Date.now() reading. */
function minutesSince(start: number): number {
  return Math.max(1, Math.round((Date.now() - start) / 60_000));
}
function epochMs(): number {
  return Date.now();
}

/** What this browser can record sound as, and the plain type to store it under. */
function recordingFormat(): { mimeType: string; stored: CallRecordingMime } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const options: [string, CallRecordingMime][] = [
    ["audio/webm;codecs=opus", "audio/webm"],
    ["audio/webm", "audio/webm"],
    ["audio/ogg;codecs=opus", "audio/ogg"],
    ["audio/mp4", "audio/mp4"],
  ];
  const found = options.find(([type]) => MediaRecorder.isTypeSupported(type));
  return found ? { mimeType: found[0], stored: found[1] } : null;
}

type Phase = "ready" | "joining" | "in" | "left" | "ended" | "removed" | "error";
type LinkState = "connecting" | "connected" | "reconnecting";
type Refusal = CallRefusal | "media";

/** Who offers to whom: the doctor to everyone, the patient to caregivers. */
const RANK: Record<CallRole, number> = { doctor: 3, patient: 2, caregiver: 1 };

interface Who {
  id: string;
  name: string;
  role: CallRole;
}
const outranks = (a: Who | { id: string; role: CallRole }, b: { id: string; role: CallRole }) =>
  RANK[a.role] > RANK[b.role] || (RANK[a.role] === RANK[b.role] && a.id > b.id);

/** One other person in the call, and this browser's connection to them. */
interface Conn extends Who {
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  /** The negotiation's round: answers and candidates from an older one are ignored. */
  round: number;
  pendingIce: RTCIceCandidateInit[];
  audioSender: RTCRtpSender | null;
  videoSender: RTCRtpSender | null;
  stream: MediaStream;
  state: PeerState | null;
  link: LinkState;
  statsPrev: StatsSample | null;
  recent: CallQuality[];
  reading: QualityReading | null;
  /** When it last stopped being connected (or was made). */
  since: number;
}

/** What the page shows of someone. */
export interface PeerView extends Who {
  link: LinkState;
  state: PeerState | null;
  reading: QualityReading | null;
  stream: MediaStream;
}

/** Between browsers in the call, on each connection's data channel. */
type DcMessage =
  | { type: "state"; state: PeerState }
  | { type: "rec-ask"; id: string }
  | { type: "rec-answer"; id: string; allow: boolean }
  | { type: "rec-on"; id: string }
  | { type: "rec-off"; id: string }
  | { type: "rec-stop"; id: string }
  | TxMessage;

/** Where a recording is, from this browser's side. */
type Rec =
  | { phase: "idle" }
  /** The doctor asked; these haven't answered yet. */
  | { phase: "asking"; id: string; waiting: string[] }
  /** The doctor asked this person. */
  | { phase: "asked"; id: string; by: string; busy: boolean }
  /** This person said yes; others still to answer. */
  | { phase: "agreed"; id: string }
  | { phase: "on"; id: string }
  | { phase: "saving" };

const button =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50";
const primary = `${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`;
const secondary = `${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`;
const danger = `${button} bg-danger-fg text-white hover:opacity-90`;
const control =
  "tap-target relative inline-flex size-12 items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 disabled:opacity-50";
const controlOff = "bg-surface-muted text-text hover:bg-border";
const controlOn = "bg-primary-700 text-text-on-primary hover:bg-primary-800";
const controlWarn = "bg-danger-bg text-danger-fg";

const initials = (name: string) =>
  name
    .replace(/^Dr\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();

type SinkElement = HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> };

/** Someone's sound and pictures, on whichever speaker was picked. */
function PeerMedia({
  stream,
  speaker,
  className,
  ...data
}: {
  stream: MediaStream;
  speaker: string;
  className: string;
} & Record<`data-${string}`, string>) {
  const ref = useRef<SinkElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.srcObject !== stream) el.srcObject = stream;
  }, [stream]);
  useEffect(() => {
    if (speaker) void ref.current?.setSinkId?.(speaker).catch(() => undefined);
  }, [speaker]);
  return <video ref={ref} autoPlay playsInline className={className} {...data} />;
}

/** Their screen always shows; their camera unless either side is on audio only. */
const showsVideo = (p: PeerView, audioOnly: boolean) =>
  p.link === "connected" &&
  p.state !== null &&
  (p.state.screen || (p.state.cam && !audioOnly && !p.state.audioOnly));

/** Who fills the big picture: someone sharing, else whoever was picked, else the visit's other side. */
function pickFocus(peers: PeerView[], pinned: string | null, me: CallRole): PeerView | null {
  return (
    peers.find((p) => p.state?.screen) ??
    peers.find((p) => p.id === pinned) ??
    peers.find((p) => (me === "doctor" ? p.role === "patient" : p.role === "doctor")) ??
    peers[0] ??
    null
  );
}

/**
 * The consult room: a video or audio visit's call, for its patient, its
 * doctor and any caregivers they emailed a link to.
 *
 * Joining asks the API for a short-lived token (the API decides who may
 * join, and when). With the sandbox provider each browser then connects to
 * every other directly: whoever ranks higher in each pair (doctor, patient,
 * caregiver) offers, and the setup messages pass through the API. The token
 * is renewed in the call before it runs out.
 *
 * Each connection always has one audio and one video sender, so the camera,
 * a shared screen or nothing can be swapped in without setting the call up
 * again. What each person is doing (muted, sharing, audio only, how their
 * connection is), and the questions about recording, go over a data channel
 * on each connection.
 *
 * Recording is the doctor's to ask for and is sound only. It starts only
 * once the patient and every caregiver in the call said yes (each answer is
 * kept by the API), stops if anyone asks or someone new joins, and goes from
 * the doctor's browser straight to storage.
 */
export function CallRoom({
  join: getSession,
  backHref,
  backLabel,
  endedHref,
  endedLabel,
  clinicSlug,
  guest = false,
  onEnded,
  onRecordingSaved,
}: {
  /** Joins (or, with `renew`, stays in) the call: a bound server action. */
  join: (renew?: boolean) => Promise<CallSessionResult>;
  backHref?: string;
  backLabel?: string;
  /** Where the patient goes once the doctor ends the call (their visit). */
  endedHref?: string;
  endedLabel?: string;
  /** The doctor's clinic: for the "Open record" link. */
  clinicSlug?: string;
  /** A caregiver, by an emailed link. */
  guest?: boolean;
  /** The doctor ended the call. */
  onEnded?: () => void;
  onRecordingSaved?: () => void;
}) {
  const t = useTranslations("call");
  const locale = useLocale();
  const [phase, setPhase] = useState<Phase>("ready");
  const [refusal, setRefusal] = useState<{ reason: Refusal; opensAt?: string } | null>(null);
  const [call, setCall] = useState<CallSession | null>(null);
  const [peers, setPeers] = useState<PeerView[]>([]);
  const [pinned, setPinned] = useState<string | null>(null);
  const [lastLeft, setLastLeft] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [audioOnly, setAudioOnly] = useState(false);
  const [quality, setQuality] = useState<QualityReading | null>(null);
  const [suggestAudioOnly, setSuggestAudioOnly] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const [canPickSpeaker, setCanPickSpeaker] = useState(false);
  const [devices, setDevices] = useState<DeviceLists>({ mics: [], cams: [], speakers: [] });
  const [chosen, setChosen] = useState({ mic: "", cam: "", speaker: "" });
  const [panel, setPanel] = useState<"settings" | "invite" | null>(null);
  const [guests, setGuests] = useState<CallGuest[]>([]);
  const [rec, setRec] = useState<Rec>({ phase: "idle" });
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ended, setEnded] = useState<{ byMe: boolean; minutes: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const callRef = useRef<CallSession | null>(null);
  const tokenRef = useRef<string>("");
  const conns = useRef(new Map<string, Conn>());
  const micTrack = useRef<MediaStreamTrack | null>(null);
  const camTrack = useRef<MediaStreamTrack | null>(null);
  const screenTrack = useRef<MediaStreamTrack | null>(null);
  // What the handlers need now, not as it was when they were made.
  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  const audioOnlyRef = useRef(false);
  const qualityRef = useRef<CallQuality | null>(null);
  const chosenRef = useRef({ mic: "", cam: "", speaker: "" });
  const recRef = useRef<Rec>({ phase: "idle" });
  const cursorRef = useRef(0);
  const stoppedRef = useRef(true);
  const connectedSent = useRef(false);
  const firstConnected = useRef<number | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const renewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statsTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const levelTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const weakReads = useRef(0);
  const suggestDismissed = useRef(false);
  const audioCtx = useRef<AudioContext | null>(null);
  const analyser = useRef<{ node: AnalyserNode; source: MediaStreamAudioSourceNode } | null>(null);
  const recorder = useRef<{
    media: MediaRecorder;
    chunks: Blob[];
    startedAt: number;
    stored: CallRecordingMime;
    dest: MediaStreamAudioDestinationNode;
    sources: MediaStreamAudioSourceNode[];
  } | null>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const levelRing = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const isDoctor = call?.role === "doctor";
  const expected = call
    ? call.role === "doctor"
      ? call.visit.personName
      : call.visit.practitionerFullName
    : "";

  /** The page's picture of everyone, from the connections. */
  const publish = () => {
    setPeers(
      [...conns.current.values()].map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        link: c.link,
        state: c.state,
        reading: c.reading,
        stream: c.stream,
      })),
    );
  };
  const showRec = (next: Rec) => {
    recRef.current = next;
    setRec(next);
  };

  /** The camera or the shared screen in the small preview. */
  const showLocal = () => {
    const el = localVideo.current;
    if (!el) return;
    const track = screenTrack.current ?? camTrack.current;
    const showing = el.srcObject instanceof MediaStream ? el.srcObject.getVideoTracks()[0] : undefined;
    if (showing === (track ?? undefined)) return;
    el.srcObject = track ? new MediaStream([track]) : null;
  };
  useEffect(() => {
    showLocal();
  });

  const send = (kind: VideoSignal["kind"], payload?: unknown, to?: string) =>
    sendSignalAction(tokenRef.current, { kind, ...(to && { to }), ...(payload !== undefined && { payload }) });

  const tell = (conn: Conn, message: DcMessage) => {
    if (conn.dc.readyState === "open") conn.dc.send(JSON.stringify(message));
  };
  const tellAll = (message: DcMessage) => conns.current.forEach((c) => tell(c, message));

  // The live transcript (captions), only with everyone's agreement.
  const transcript = useCallTranscript({
    me: call ? { id: call.identity, name: call.name, role: call.role } : null,
    locale,
    micOn,
    appointmentId: call?.visit.id ?? null,
    token: () => tokenRef.current,
    peers: () =>
      [...conns.current.values()].map((c) => ({ id: c.id, name: c.name, role: c.role, connected: c.link === "connected" })),
    tell: (peerId, message) => {
      const conn = conns.current.get(peerId);
      if (conn) tell(conn, message);
    },
    tellAll,
  });
  const askToTranscribe = async () => {
    setInfo(null);
    setNotice(null);
    const failed = await transcript.ask();
    if (failed) setNotice(t(`transcript.errors.${failed}`));
  };

  /** This side's state, for everyone else. */
  const myState = (): PeerState => ({
    mic: micOnRef.current,
    cam: camTrack.current !== null && camOnRef.current && !audioOnlyRef.current,
    screen: screenTrack.current !== null,
    audioOnly: audioOnlyRef.current,
    quality: qualityRef.current,
  });
  const sendState = () => tellAll({ type: "state", state: myState() });

  /**
   * What goes out on a connection's video sender: a shared screen always;
   * the camera unless it's off or either side asked for audio only; else nothing.
   */
  const applyVideo = async (conn: Conn) => {
    const wanted =
      screenTrack.current ??
      (camOnRef.current && !audioOnlyRef.current && !conn.state?.audioOnly ? camTrack.current : null);
    const sender = conn.videoSender;
    if (sender && sender.track !== wanted) await sender.replaceTrack(wanted).catch(() => undefined);
  };
  const applyVideoAll = () => Promise.all([...conns.current.values()].map(applyVideo));

  /** Turns the camera on or off to match what's wanted (off frees it, and its light). */
  const syncCamera = async () => {
    const want = !callRef.current?.audioOnly && camOnRef.current && !audioOnlyRef.current;
    if (want && !camTrack.current) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(chosenRef.current.cam ? { deviceId: { exact: chosenRef.current.cam } } : {}),
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        camTrack.current = stream.getVideoTracks()[0] ?? null;
      } catch {
        camOnRef.current = false;
        setCamOn(false);
        setNotice(t("errors.camera"));
      }
    } else if (!want && camTrack.current) {
      camTrack.current.stop();
      camTrack.current = null;
    }
    await applyVideoAll();
    showLocal();
    sendState();
  };

  // ---- the mic meter (drawn straight onto the ring, not through React) ----

  const watchMic = (track: MediaStreamTrack) => {
    const ctx = audioCtx.current;
    if (!ctx) return;
    analyser.current?.source.disconnect();
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const node = ctx.createAnalyser();
    node.fftSize = 512;
    source.connect(node);
    analyser.current = { node, source };
  };
  const startLevel = () => {
    clearInterval(levelTimer.current);
    const data = new Uint8Array(512);
    levelTimer.current = setInterval(() => {
      const a = analyser.current;
      const ring = levelRing.current;
      if (!a || !ring) return;
      a.node.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += (v - 128) * (v - 128);
      const level = micOnRef.current ? Math.min(1, Math.sqrt(sum / data.length) / 40) : 0;
      ring.style.opacity = String(level);
      ring.dataset.level = level > 0.05 ? "on" : "off";
    }, LEVEL_MS);
  };

  // ---- connection quality: each connection's, and the worst as this side's ----

  const startStats = () => {
    clearInterval(statsTimer.current);
    weakReads.current = 0;
    statsTimer.current = setInterval(async () => {
      const live = [...conns.current.values()].filter((c) => c.link === "connected");
      if (live.length === 0) return;
      for (const c of live) {
        const sample = readStats(await c.pc.getStats(), nowMs());
        const reading = rateConnection(c.statsPrev, sample);
        c.statsPrev = sample;
        c.recent = [...c.recent, reading.quality].slice(-STEADY_READS);
        c.reading = { ...reading, quality: steadyQuality(c.recent) };
      }
      const worst = live.reduce<Conn>(
        (a, b) => (worstQuality([a.reading!.quality, b.reading!.quality]) === b.reading!.quality ? b : a),
        live[0]!,
      );
      setQuality(worst.reading);
      publish();
      const rawWorst = worstQuality(live.map((c) => c.recent.at(-1) ?? "good"));
      weakReads.current = rawWorst === "poor" ? weakReads.current + 1 : 0;
      if (
        weakReads.current >= WEAK_READS_TO_SUGGEST &&
        !callRef.current?.audioOnly &&
        !audioOnlyRef.current &&
        !suggestDismissed.current
      ) {
        setSuggestAudioOnly(true);
      }
      const steady = worst.reading!.quality;
      if (steady !== qualityRef.current) {
        qualityRef.current = steady;
        sendState();
      }
    }, STATS_MS);
  };

  // ---- devices ----

  const refreshDevices = async () => {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    setDevices({
      mics: all.filter((d) => d.kind === "audioinput"),
      cams: all.filter((d) => d.kind === "videoinput"),
      speakers: all.filter((d) => d.kind === "audiooutput"),
    });
  };
  const choose = (next: { mic: string; cam: string; speaker: string }) => {
    chosenRef.current = next;
    setChosen(next);
  };

  const pickDevice = async (kind: "mic" | "cam" | "speaker", deviceId: string) => {
    choose({ ...chosenRef.current, [kind]: deviceId });
    // Each person's element follows the chosen speaker itself (PeerMedia).
    if (kind === "speaker") return;
    if (kind === "cam") {
      camTrack.current?.stop();
      camTrack.current = null;
      await syncCamera();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId } } });
      const track = stream.getAudioTracks()[0];
      if (!track) return;
      track.enabled = micOnRef.current;
      await Promise.all([...conns.current.values()].map((c) => c.audioSender?.replaceTrack(track)));
      micTrack.current?.stop();
      micTrack.current = track;
      watchMic(track);
      // A recording going on hears the new microphone too.
      const r = recorder.current;
      if (r && audioCtx.current) {
        const source = audioCtx.current.createMediaStreamSource(new MediaStream([track]));
        source.connect(r.dest);
        r.sources.push(source);
      }
    } catch {
      setNotice(t("errors.media"));
    }
  };

  // ---- recording (the doctor's browser records; everyone else is asked) ----

  const startRecorder = (id: string): boolean => {
    const ctx = audioCtx.current;
    const format = recordingFormat();
    if (!ctx || !format) return false;
    const dest = ctx.createMediaStreamDestination();
    const sources: MediaStreamAudioSourceNode[] = [];
    const tracks = [
      ...(micTrack.current ? [micTrack.current] : []),
      ...[...conns.current.values()].flatMap((c) => c.stream.getAudioTracks()),
    ];
    for (const track of tracks) {
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(dest);
      sources.push(source);
    }
    const media = new MediaRecorder(dest.stream, {
      mimeType: format.mimeType,
      audioBitsPerSecond: RECORD_BITS_PER_SECOND,
    });
    const chunks: Blob[] = [];
    media.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    media.start(RECORD_SLICE_MS);
    recorder.current = { media, chunks, startedAt: nowMs(), stored: format.stored, dest, sources };
    showRec({ phase: "on", id });
    tellAll({ type: "rec-on", id });
    return true;
  };

  /** Stops the recording and saves it: straight to storage, then the API checks it arrived. */
  const saveRecording = async (id: string, why?: string) => {
    const r = recorder.current;
    recorder.current = null;
    tellAll({ type: "rec-off", id });
    if (!r) {
      showRec({ phase: "idle" });
      return;
    }
    showRec({ phase: "saving" });
    const blob = await new Promise<Blob>((resolve) => {
      const done = () => resolve(new Blob(r.chunks, { type: r.stored }));
      if (r.media.state === "inactive") done();
      else {
        r.media.onstop = done;
        r.media.stop();
      }
    });
    const seconds = (nowMs() - r.startedAt) / 1000;
    r.sources.forEach((s) => s.disconnect());
    let saved = false;
    const url = await recordingUploadUrlAction(id, r.stored);
    if (url) {
      try {
        const res = await fetch(url, { method: "PUT", headers: { "content-type": r.stored }, body: blob });
        saved = res.ok && (await finishRecordingAction(id, seconds));
      } catch {
        saved = false;
      }
    }
    showRec({ phase: "idle" });
    if (saved) {
      setInfo(why ? `${why} ${t("recordSaved")}` : t("recordSaved"));
      onRecordingSaved?.();
    } else {
      setNotice(t("recordFailed"));
    }
  };

  /** The doctor asks everyone else in the call. */
  const askToRecord = async () => {
    const call = callRef.current;
    if (!call) return;
    const present = [...conns.current.values()].filter((c) => c.link === "connected");
    setInfo(null);
    setNotice(null);
    const result = await askToRecordAction(
      call.visit.id,
      present.map((c) => c.id),
    );
    if (result.status === "error") {
      setNotice(t(`recordErrors.${result.reason}`));
      return;
    }
    showRec({ phase: "asking", id: result.id, waiting: result.asked.map((a) => a.identity) });
    present.forEach((c) => tell(c, { type: "rec-ask", id: result.id }));
  };

  const stopAsking = async (why?: string) => {
    const r = recRef.current;
    if (r.phase !== "asking") return;
    showRec({ phase: "idle" });
    tellAll({ type: "rec-off", id: r.id });
    await cancelRecordingAction(r.id);
    if (why) setInfo(why);
  };

  /** The patient or a caregiver answers the doctor. */
  const answer = async (allow: boolean) => {
    const r = recRef.current;
    if (r.phase !== "asked") return;
    showRec({ ...r, busy: true });
    await answerRecordingAction(tokenRef.current, r.id, allow);
    const doctor = [...conns.current.values()].find((c) => c.role === "doctor");
    if (doctor) tell(doctor, { type: "rec-answer", id: r.id, allow });
    showRec(allow ? { phase: "agreed", id: r.id } : { phase: "idle" });
  };

  /** The patient or a caregiver stops a recording they agreed to. */
  const withdraw = async () => {
    const r = recRef.current;
    if (r.phase !== "on" || isDoctorNow()) return;
    await withdrawRecordingAction(tokenRef.current, r.id);
    const doctor = [...conns.current.values()].find((c) => c.role === "doctor");
    if (doctor) tell(doctor, { type: "rec-stop", id: r.id });
    showRec({ phase: "idle" });
    setInfo(t("recordYouStopped"));
  };

  const isDoctorNow = () => callRef.current?.role === "doctor";

  /** Someone new is in the call: they haven't agreed to anything. */
  const someoneJoined = (name: string) => {
    if (!isDoctorNow()) return;
    const txWas = transcript.someoneJoined();
    if (txWas) setInfo(t(txWas === "stopped" ? "transcript.stoppedJoined" : "transcript.cancelledJoined", { name }));
    const r = recRef.current;
    if (r.phase === "asking") void stopAsking(t("recordCancelledJoined", { name }));
    else if (r.phase === "on") void saveRecording(r.id, t("recordStoppedJoined", { name }));
  };

  const onMessage = (conn: Conn, message: DcMessage) => {
    if (message.type.startsWith("tx-")) {
      const outcome = transcript.onMessage(conn, message as TxMessage);
      if (outcome?.kind === "declined") setInfo(t("transcript.declined", { name: outcome.name }));
      if (outcome?.kind === "stopped") setInfo(t("transcript.stoppedBy", { name: outcome.name }));
      return;
    }
    const r = recRef.current;
    switch (message.type) {
      case "state":
        conn.state = message.state;
        void applyVideo(conn);
        publish();
        return;
      case "rec-ask":
        if (conn.role !== "doctor") return;
        setInfo(null);
        showRec({ phase: "asked", id: message.id, by: conn.name, busy: false });
        return;
      case "rec-answer": {
        if (r.phase !== "asking" || r.id !== message.id) return;
        if (!message.allow) {
          showRec({ phase: "idle" });
          tellAll({ type: "rec-off", id: r.id });
          setInfo(t("recordDeclined", { name: conn.name }));
          return;
        }
        const waiting = r.waiting.filter((w) => w !== conn.id);
        if (waiting.length > 0) {
          showRec({ ...r, waiting });
          return;
        }
        showRec({ ...r, waiting: [] });
        void startRecordingAction(r.id).then((ok) => {
          if (recRef.current.phase !== "asking") return;
          if (!ok || !startRecorder(r.id)) {
            showRec({ phase: "idle" });
            tellAll({ type: "rec-off", id: r.id });
            setNotice(t("recordFailed"));
          }
        });
        return;
      }
      case "rec-on":
        if (conn.role !== "doctor") return;
        showRec({ phase: "on", id: message.id });
        return;
      case "rec-off":
        if (conn.role !== "doctor") return;
        if (r.phase === "on") setInfo(t("recordStopped"));
        if (r.phase !== "idle") showRec({ phase: "idle" });
        return;
      case "rec-stop":
        if (r.phase === "on" && r.id === message.id && isDoctorNow()) {
          void saveRecording(r.id, t("recordWithdrawn", { name: conn.name }));
        }
        return;
    }
  };

  // ---- the connections ----

  /** Closes the connection to someone; `left` says so on the page. */
  const drop = (id: string, left: boolean) => {
    const conn = conns.current.get(id);
    if (!conn) return;
    conn.dc.close();
    conn.pc.close();
    conns.current.delete(id);
    if (pinned === id) setPinned(null);
    publish();
    if (left) {
      setLastLeft(conn.name);
      if (conns.current.size > 0) setInfo(t("someoneLeft", { name: conn.name }));
      const r = recRef.current;
      // They can't answer now.
      if (r.phase === "asking" && r.waiting.includes(id)) void stopAsking(t("recordCancelledLeft", { name: conn.name }));
      if (transcript.someoneLeft(id)) setInfo(t("transcript.cancelledLeft", { name: conn.name }));
    }
  };

  /**
   * A fresh connection to someone. The offering side makes the audio and
   * video senders; the other takes the ones the offer brings (see "offer").
   */
  const newConn = (who: Who, offering: boolean, round: number): Conn => {
    drop(who.id, false);
    const pc = new RTCPeerConnection({ iceServers: callRef.current?.iceServers ?? [] });
    // Made the same way on both sides, so it needs no setting up of its own.
    const dc = pc.createDataChannel("state", { negotiated: true, id: 0 });
    const conn: Conn = {
      ...who,
      pc,
      dc,
      round,
      pendingIce: [],
      audioSender: null,
      videoSender: null,
      stream: new MediaStream(),
      state: null,
      link: "connecting",
      since: epochMs(),
      statsPrev: null,
      recent: [],
      reading: null,
    };
    if (offering) {
      conn.audioSender = pc.addTransceiver(micTrack.current ?? "audio", { direction: "sendrecv" }).sender;
      conn.videoSender = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
      void applyVideo(conn);
    }
    dc.onopen = () => {
      tell(conn, { type: "state", state: myState() });
      transcript.greet(conn.id);
    };
    dc.onmessage = (e) => {
      try {
        onMessage(conn, JSON.parse(String(e.data)) as DcMessage);
      } catch {
        // Not ours.
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) void send("ice", { n: conn.round, candidate: e.candidate.toJSON() }, conn.id);
    };
    pc.ontrack = (e) => {
      conn.stream.addTrack(e.track);
    };
    pc.onconnectionstatechange = () => {
      if (conns.current.get(conn.id) !== conn) return;
      const state = pc.connectionState;
      if (state === "connected") {
        conn.link = "connected";
        firstConnected.current ??= epochMs();
        const call = callRef.current;
        if (call && call.role !== "caregiver" && !connectedSent.current) {
          connectedSent.current = true;
          void callConnectedAction(call.visit.id);
        }
      } else if (state === "disconnected") {
        conn.link = "reconnecting";
        conn.since = epochMs();
      } else if (state === "failed") {
        conn.link = "reconnecting";
        conn.since = epochMs();
        // The higher-ranked side starts again; the other waits for its offer.
        // Offline, the offer can fail: poll() tries again after a while.
        const me = callRef.current;
        if (me && outranks({ id: me.identity, role: me.role }, conn)) void offer(conn).catch(() => undefined);
      }
      publish();
    };
    conns.current.set(who.id, conn);
    publish();
    return conn;
  };

  const flushIce = async (conn: Conn) => {
    for (const candidate of conn.pendingIce.splice(0)) {
      await conn.pc.addIceCandidate(candidate).catch(() => undefined);
    }
  };

  /** This side offers to someone it outranks: a fresh connection and its offer. */
  const offer = async (who: Who) => {
    const round = (conns.current.get(who.id)?.round ?? 0) + 1;
    const conn = newConn(who, true, round);
    const description = await conn.pc.createOffer();
    await conn.pc.setLocalDescription(description);
    const me = callRef.current!;
    await send(
      "offer",
      { n: round, name: me.name, role: me.role, sdp: { type: description.type, sdp: description.sdp } },
      who.id,
    );
  };

  const handle = async (signal: VideoSignal) => {
    const me = callRef.current;
    if (!me) return;
    const payload = (signal.payload ?? {}) as {
      n?: number;
      name?: string;
      role?: CallRole;
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    const them: Who | null =
      payload.role && payload.name ? { id: signal.from, name: payload.name, role: payload.role } : null;
    const meWho = { id: me.identity, role: me.role };
    switch (signal.kind) {
      case "hello":
        // Someone (re)joined: say who this is, and offer if this side ranks higher.
        if (!them) return;
        drop(them.id, false);
        await send("here", { name: me.name, role: me.role }, them.id);
        someoneJoined(them.name);
        if (outranks(meWho, them)) await offer(them);
        return;
      case "here":
        if (them && outranks(meWho, them)) await offer(them);
        return;
      case "offer": {
        if (!them || !payload.sdp || typeof payload.n !== "number" || outranks(meWho, them)) return;
        const conn = newConn(them, false, payload.n);
        await conn.pc.setRemoteDescription(payload.sdp);
        // Send on the offer's own audio and video lines.
        for (const transceiver of conn.pc.getTransceivers()) {
          transceiver.direction = "sendrecv";
          if (transceiver.receiver.track.kind === "audio") {
            conn.audioSender = transceiver.sender;
            await transceiver.sender.replaceTrack(micTrack.current);
          } else {
            conn.videoSender = transceiver.sender;
          }
        }
        await applyVideo(conn);
        await flushIce(conn);
        const answer = await conn.pc.createAnswer();
        await conn.pc.setLocalDescription(answer);
        await send("answer", { n: payload.n, sdp: { type: answer.type, sdp: answer.sdp } }, them.id);
        return;
      }
      case "answer": {
        const conn = conns.current.get(signal.from);
        if (!conn || !payload.sdp || payload.n !== conn.round) return;
        if (conn.pc.signalingState !== "have-local-offer") return;
        await conn.pc.setRemoteDescription(payload.sdp);
        await flushIce(conn);
        return;
      }
      case "ice": {
        const conn = conns.current.get(signal.from);
        if (!conn || !payload.candidate || payload.n !== conn.round) return;
        if (conn.pc.remoteDescription) await conn.pc.addIceCandidate(payload.candidate).catch(() => undefined);
        else conn.pendingIce.push(payload.candidate);
        return;
      }
      case "bye":
        drop(signal.from, true);
        return;
      case "end":
        if (me.role === "doctor") return;
        stop();
        clearMessages();
        setEnded({ byMe: false, minutes: 0 });
        setPhase("ended");
        return;
      case "removed":
        stop();
        clearMessages();
        setPhase("removed");
        return;
    }
  };

  /** Stops everything this page started (media, connections, timers). */
  const stop = () => {
    stoppedRef.current = true;
    transcript.close();
    clearTimeout(pollTimer.current);
    clearTimeout(renewTimer.current);
    clearInterval(statsTimer.current);
    clearInterval(levelTimer.current);
    navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
    if (recorder.current?.media.state === "recording") recorder.current.media.stop();
    recorder.current = null;
    conns.current.forEach((c) => {
      c.dc.close();
      c.pc.close();
    });
    conns.current.clear();
    setPeers([]);
    for (const track of [micTrack, camTrack, screenTrack]) {
      track.current?.stop();
      track.current = null;
    }
    analyser.current?.source.disconnect();
    analyser.current = null;
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
    recRef.current = { phase: "idle" };
    setRec({ phase: "idle" });
  };
  useEffect(
    () => () => {
      if (!stoppedRef.current && tokenRef.current) void send("bye");
      stop();
    },
    // Only on leaving the page; stop() reads refs, so the first one will do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const poll = async () => {
    if (stoppedRef.current) return;
    let signals: Awaited<ReturnType<typeof pollSignalsAction>>;
    try {
      signals = await pollSignalsAction(tokenRef.current, cursorRef.current);
    } catch {
      // This browser is offline for a moment: keep polling, and catch up after.
      signals = [];
    }
    if (stoppedRef.current) return;
    if (signals === "removed") {
      // Taken out before the "removed" message arrived: same ending.
      stop();
      clearMessages();
      setPhase("removed");
      return;
    }
    if (signals === null) {
      // The token ran out and couldn't be renewed: the call carries on,
      // but nobody new can join it.
      setNotice(t("closedToNew"));
      return;
    }
    for (const signal of signals) {
      cursorRef.current = signal.id;
      try {
        await handle(signal);
      } catch {
        // A message that no longer fits (an old round): the next round fixes it.
      }
      if (stoppedRef.current) return;
    }
    // A connection that hasn't come back by itself: whoever offers starts it
    // again (also when the last offer was lost while offline).
    const me = callRef.current;
    if (me) {
      for (const conn of [...conns.current.values()]) {
        if (
          conn.link !== "connected" &&
          epochMs() - conn.since > RECOVER_AFTER_MS &&
          outranks({ id: me.identity, role: me.role }, conn)
        ) {
          conn.since = epochMs();
          try {
            await offer(conn);
          } catch {
            // Still offline: the next poll tries again.
          }
          if (stoppedRef.current) return;
        }
      }
    }
    const settling = [...conns.current.values()].some((c) => c.link !== "connected");
    pollTimer.current = setTimeout(() => void poll(), settling ? POLL_CONNECTING_MS : POLL_CONNECTED_MS);
  };

  const scheduleRenew = (expiresAt: string, wait = msUntilRenew(expiresAt)) => {
    clearTimeout(renewTimer.current);
    renewTimer.current = setTimeout(async () => {
      if (stoppedRef.current) return;
      let result: Awaited<ReturnType<typeof getSession>> | null = null;
      try {
        result = await getSession(true);
      } catch {
        // Offline right now: tried again below while the token still works.
      }
      if (stoppedRef.current) return;
      if (result?.status === "ok") {
        tokenRef.current = result.call.token;
        scheduleRenew(result.call.expiresAt);
      } else if (result === null && Date.parse(expiresAt) > epochMs()) {
        scheduleRenew(expiresAt, RENEW_RETRY_MS);
      } else {
        setNotice(t("closedToNew"));
      }
    }, wait);
  };

  const join = async () => {
    setPhase("joining");
    setRefusal(null);
    setNotice(null);
    setInfo(null);
    const result = await getSession();
    if (result.status === "error") {
      setRefusal({ reason: result.reason, opensAt: result.opensAt });
      setPhase("error");
      return;
    }
    const session = result.call;
    if (session.provider !== "sandbox") {
      // A real provider's client goes here.
      setRefusal({ reason: "video_not_set_up" });
      setPhase("error");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: chosenRef.current.mic ? { deviceId: { exact: chosenRef.current.mic } } : true,
        video: session.audioOnly
          ? false
          : {
              ...(chosenRef.current.cam ? { deviceId: { exact: chosenRef.current.cam } } : {}),
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
      });
    } catch {
      setRefusal({ reason: "media" });
      setPhase("error");
      return;
    }
    micTrack.current = stream.getAudioTracks()[0] ?? null;
    camTrack.current = stream.getVideoTracks()[0] ?? null;
    callRef.current = session;
    tokenRef.current = session.token;
    micOnRef.current = true;
    camOnRef.current = !session.audioOnly;
    audioOnlyRef.current = session.audioOnly;
    qualityRef.current = null;
    suggestDismissed.current = false;
    connectedSent.current = false;
    firstConnected.current = null;
    setCall(session);
    setMicOn(true);
    setCamOn(!session.audioOnly);
    setAudioOnly(session.audioOnly);
    setSharing(false);
    setQuality(null);
    setSuggestAudioOnly(false);
    setPanel(null);
    setConfirmEnd(false);
    setEnded(null);
    setLastLeft(null);
    setPinned(null);
    setCanShare(typeof navigator.mediaDevices.getDisplayMedia === "function");
    setCanPickSpeaker(typeof (HTMLMediaElement.prototype as Partial<SinkElement>).setSinkId === "function");
    choose({
      mic: micTrack.current?.getSettings().deviceId ?? "",
      cam: camTrack.current?.getSettings().deviceId ?? "",
      speaker: chosenRef.current.speaker,
    });
    void refreshDevices();
    navigator.mediaDevices.addEventListener?.("devicechange", refreshDevices);
    // The mic meter (and the doctor's recordings): started from the Join press, as browsers ask.
    try {
      audioCtx.current = new AudioContext();
      if (micTrack.current) watchMic(micTrack.current);
      startLevel();
    } catch {
      // No meter; the call works without it.
    }
    const hello = await send("hello", { name: session.name, role: session.role });
    if (!hello) {
      stop();
      setRefusal({ reason: "expired" });
      setPhase("error");
      return;
    }
    // Only what comes after this side's own hello matters.
    cursorRef.current = hello.id;
    stoppedRef.current = false;
    setPhase("in");
    scheduleRenew(session.expiresAt);
    startStats();
    void poll();
  };

  /** Notes from during the call ("X left") mean nothing on the ended card. */
  const clearMessages = () => {
    setInfo(null);
    setNotice(null);
  };

  const leave = () => {
    if (!stoppedRef.current) void send("bye");
    stop();
    setPhase("left");
  };

  /** The doctor ends the call for everyone (saving a recording first). */
  const endForEveryone = async () => {
    setConfirmEnd(false);
    const call = callRef.current;
    if (!call) return;
    // What happened during the call is over; only the recording's fate is news.
    clearMessages();
    const r = recRef.current;
    if (r.phase === "on") await saveRecording(r.id);
    else if (r.phase === "asking") await stopAsking();
    // The last lines are kept before the call (and with it the transcript) ends.
    await transcript.stop();
    await endCallAction(call.visit.id);
    const minutes = firstConnected.current ? minutesSince(firstConnected.current) : 0;
    stop();
    setEnded({ byMe: true, minutes });
    setPhase("ended");
    onEnded?.();
  };

  // ---- the controls ----

  const toggleMic = () => {
    const on = !micOnRef.current;
    micOnRef.current = on;
    if (micTrack.current) micTrack.current.enabled = on;
    setMicOn(on);
    sendState();
  };
  const toggleCam = () => {
    camOnRef.current = !camOnRef.current;
    setCamOn(camOnRef.current);
    void syncCamera();
  };
  const setAudioOnlyMode = (on: boolean) => {
    audioOnlyRef.current = on;
    setAudioOnly(on);
    setSuggestAudioOnly(false);
    if (on) suggestDismissed.current = true;
    void syncCamera();
  };

  const stopShare = async () => {
    screenTrack.current?.stop();
    screenTrack.current = null;
    setSharing(false);
    await applyVideoAll();
    showLocal();
    sendState();
  };
  const startShare = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
    } catch {
      return; // They changed their mind.
    }
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    track.contentHint = "detail";
    // The browser's own "Stop sharing" bar.
    track.onended = () => {
      if (screenTrack.current === track) void stopShare();
    };
    screenTrack.current = track;
    setSharing(true);
    await applyVideoAll();
    showLocal();
    sendState();
  };

  const refreshGuests = async () => {
    const call = callRef.current;
    if (!call || call.role === "caregiver") return;
    const list = await listGuestsAction(call.visit.id);
    if (list) setGuests(list);
  };
  const openPanel = (which: "settings" | "invite") => {
    setPanel((open) => (open === which ? null : which));
    if (which === "invite") void refreshGuests();
  };

  // Escape closes a panel.
  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanel(null);
    };
    window.addEventListener("keydown", onKey);
    panelRef.current?.querySelector<HTMLElement>("select, input")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);

  const back = backHref && backLabel && (
    <Link href={backHref} className={`${secondary} no-underline`}>
      {backLabel}
    </Link>
  );

  if (phase === "ready" || phase === "joining") {
    return (
      <Card className="flex max-w-xl flex-col gap-4">
        <p className="text-sm text-text">{guest ? t("guestPrejoin") : t("prejoin")}</p>
        <p className="text-xs text-text-muted">{t("sandboxNote")}</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={primary} disabled={phase === "joining"} onClick={() => void join()}>
            {phase === "joining" ? (
              <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Phone aria-hidden className="size-4" />
            )}
            {phase === "joining" ? t("joining") : t("join")}
          </button>
          {back}
        </div>
      </Card>
    );
  }

  if (phase === "error" && refusal) {
    const retry =
      refusal.reason !== "call_closed" &&
      refusal.reason !== "call_ended" &&
      refusal.reason !== "not_a_call" &&
      refusal.reason !== "gone";
    return (
      <div className="flex max-w-xl flex-col gap-4" data-call-refusal={refusal.reason}>
        <Alert
          tone={refusal.reason === "call_not_open" ? "info" : "warning"}
          title={
            refusal.reason === "call_not_open" && refusal.opensAt
              ? t("errors.call_not_open", { time: formatClinicTime(refusal.opensAt, locale) })
              : t(`errors.${refusal.reason === "call_not_open" ? "generic" : refusal.reason}`)
          }
        />
        <div className="flex flex-wrap gap-3">
          {retry && (
            <button type="button" className={primary} onClick={() => void join()}>
              {t("tryAgain")}
            </button>
          )}
          {refusal.reason === "call_ended" && endedHref && endedLabel && (
            <Link href={endedHref} className={`${primary} no-underline`}>
              {endedLabel}
            </Link>
          )}
          {back}
        </div>
      </div>
    );
  }

  if (phase === "ended" || phase === "removed") {
    const doctorName = call?.visit.practitionerFullName ?? "";
    return (
      <div className="max-w-xl" data-call-ended={phase === "removed" ? "removed" : ended?.byMe ? "by-me" : "by-doctor"}>
        <Card className="flex flex-col gap-4">
          <p role="status" className="text-sm font-semibold text-text">
            {phase === "removed"
              ? t("removedFromCall")
              : ended?.byMe
                ? ended.minutes > 0
                  ? t("youEndedAfter", { minutes: ended.minutes })
                  : t("youEnded")
                : t("theyEnded", { name: doctorName })}
          </p>
          {phase === "ended" && !ended?.byMe && call?.role === "patient" && (
            <p className="text-sm text-text-muted">{t("summaryNext")}</p>
          )}
          {info && <Alert tone="info" title={info} />}
          {notice && <Alert tone="warning" title={notice} />}
          <div className="flex flex-wrap gap-3">
            {ended?.byMe && (
              <button type="button" className={secondary} onClick={() => void join()}>
                {t("reopen")}
              </button>
            )}
            {phase === "ended" && !ended?.byMe && endedHref && endedLabel && (
              <Link href={endedHref} className={`${primary} no-underline`}>
                {endedLabel}
              </Link>
            )}
            {back}
          </div>
        </Card>
      </div>
    );
  }

  if (phase === "left" || !call) {
    return (
      <Card className="flex max-w-xl flex-col gap-4">
        <p role="status" className="text-sm font-semibold text-text">
          {t("youLeft")}
        </p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={primary} onClick={() => void join()}>
            {t("joinAgain")}
          </button>
          {back}
        </div>
      </Card>
    );
  }

  const focus = pickFocus(peers, pinned, call.role);
  const others = peers.filter((p) => p.id !== focus?.id);
  const callState = focus ? focus.link : lastLeft ? "left" : "waiting";
  const focusName = focus?.name ?? lastLeft ?? expected;
  const status =
    callState === "connected"
      ? t("connected", { name: focusName })
      : callState === "connecting"
        ? t("connecting")
        : callState === "reconnecting"
          ? t("reconnecting", { name: focusName })
          : callState === "left"
            ? t("otherLeft", { name: focusName })
            : t("waitingFor", { name: expected });
  const focusVideo = focus !== null && showsVideo(focus, audioOnly);
  const showPreview = sharing || (!audioOnly && camOn && !call.audioOnly);
  const connectedPeers = peers.filter((p) => p.link === "connected");
  const patientHere = connectedPeers.some((p) => p.role === "patient");
  const canInvite = call.role !== "caregiver";
  const canRecord = isDoctor && call.recordingAllowed && recordingFormat() !== null;
  const recordingOn = rec.phase === "on" || rec.phase === "saving";
  const caregiverNames = (ids: string[]) =>
    ids
      .map((id) => peers.find((p) => p.id === id)?.name ?? "")
      .filter(Boolean)
      .join(", ");

  return (
    <div
      className="flex flex-col gap-3"
      data-call-state={callState}
      data-audio-only={audioOnly ? "on" : "off"}
      data-peers={peers.length}
    >
      <div className="relative flex aspect-[4/3] max-h-[70vh] w-full items-center justify-center overflow-hidden rounded-xl bg-navy sm:aspect-video">
        {/* The focused person's sound and pictures: always playing, shown when there's something to see. */}
        {focus && (
          <PeerMedia
            key={focus.id}
            stream={focus.stream}
            speaker={chosen.speaker}
            data-remote-video={focusVideo ? "shown" : "hidden"}
            data-peer={focus.name}
            className={`size-full object-contain ${focusVideo ? "" : "hidden"}`}
          />
        )}
        {!focusVideo && (
          <div className="flex flex-col items-center gap-3 px-4 text-center text-navy-fg">
            <span
              aria-hidden
              className="flex size-24 items-center justify-center rounded-full bg-primary-700 text-3xl font-bold text-text-on-primary"
            >
              {initials(focusName)}
            </span>
            <bdi className="text-lg font-semibold">{focusName}</bdi>
            {focus?.role === "caregiver" && <span className="text-sm text-navy-fg/80">{t("caregiverTag")}</span>}
            {audioOnly && !call.audioOnly && <span className="text-sm text-navy-fg/80">{t("audioOnlyOn")}</span>}
          </div>
        )}
        <div className="absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <p role="status" aria-live="polite" className={pill}>
              {callState !== "connected" && callState !== "left" && (
                <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
              )}
              {status}
            </p>
            {recordingOn && <RecordingBadge />}
            {focus?.link === "connected" && <RemoteNotes name={focus.name} state={focus.state} />}
          </div>
          {connectedPeers.length > 0 && quality && <QualityBadge reading={quality} />}
        </div>

        {/* Everyone else: small, each with their own sound. Pick one to see them big. */}
        {others.length > 0 && (
          <div className="absolute bottom-3 start-3 flex max-w-[60%] flex-wrap gap-2">
            {others.map((p) => {
              const video = showsVideo(p, audioOnly);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPinned(p.id)}
                  title={t("showBig", { name: p.name })}
                  aria-label={t("showBig", { name: p.name })}
                  data-peer-tile={p.name}
                  data-peer-role={p.role}
                  data-peer-video={video ? "shown" : "hidden"}
                  className="relative flex aspect-video w-28 items-center justify-center overflow-hidden rounded-lg border border-white/30 bg-black/60 text-white shadow-lg sm:w-40"
                >
                  <PeerMedia
                    stream={p.stream}
                    speaker={chosen.speaker}
                    className={`size-full object-cover ${video ? "" : "hidden"}`}
                  />
                  {!video && (
                    <span aria-hidden className="text-lg font-bold">
                      {initials(p.name)}
                    </span>
                  )}
                  <span className="absolute inset-x-1 bottom-1 flex items-center gap-1 truncate rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold">
                    {p.state && !p.state.mic && <MicOff aria-hidden className="size-3 shrink-0" />}
                    <bdi className="truncate">{p.name}</bdi>
                    {p.link !== "connected" && <Loader2 aria-hidden className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <CaptionOverlay caption={transcript.caption} />

        <video
          ref={localVideo}
          autoPlay
          playsInline
          muted
          aria-label={sharing ? t("youAreSharing") : t("you")}
          className={`absolute bottom-3 end-3 aspect-video w-28 rounded-lg border border-white/30 bg-black shadow-lg sm:w-44 ${
            sharing ? "object-contain" : "object-cover"
          } ${showPreview ? "" : "invisible"}`}
          style={sharing ? undefined : { transform: "scaleX(-1)" }}
        />
      </div>

      {sharing && (
        <p role="status" className="flex flex-wrap items-center justify-center gap-3 text-sm text-text">
          <MonitorUp aria-hidden className="size-4 text-primary-700" />
          {t("youAreSharing")}
          <button type="button" onClick={() => void stopShare()} className="font-semibold text-primary-700 underline">
            {t("stopSharing")}
          </button>
        </p>
      )}

      {/* Recording: the question, and where it stands. */}
      {rec.phase === "asked" && <RecordingPrompt by={rec.by} busy={rec.busy} onAnswer={(allow) => void answer(allow)} />}
      {rec.phase === "agreed" && <Alert tone="info" title={t("recordWaiting")} />}
      {transcript.tx.phase === "asked" && (
        <TranscriptPrompt
          by={transcript.tx.by}
          busy={transcript.tx.busy}
          onAnswer={(allow) => void transcript.answer(allow)}
        />
      )}
      {rec.phase === "asking" && (
        <div role="status" className="flex flex-wrap items-center justify-center gap-3 text-sm text-text" data-record-asking>
          <Loader2 aria-hidden className="size-4 animate-spin text-primary-700 motion-reduce:animate-none" />
          {t("recordAsking", { names: caregiverNames(rec.waiting) || expected })}
          <button type="button" onClick={() => void stopAsking()} className="font-semibold text-primary-700 underline">
            {t("recordCancel")}
          </button>
        </div>
      )}
      {rec.phase === "on" && (
        <p role="status" className="flex flex-wrap items-center justify-center gap-3 text-sm text-text">
          <span aria-hidden className="size-2.5 rounded-full bg-red-500" />
          {isDoctor ? t("recordOnDoctor") : t("recordOnOthers")}
          <button
            type="button"
            onClick={() => void (isDoctor ? saveRecording(rec.id) : withdraw())}
            className="font-semibold text-primary-700 underline"
          >
            {t("recordStop")}
          </button>
        </p>
      )}
      {rec.phase === "saving" && isDoctor && (
        <p role="status" className="flex items-center justify-center gap-2 text-sm text-text-muted">
          <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          {t("recordSaving")}
        </p>
      )}

      {suggestAudioOnly && (
        <Alert
          tone="warning"
          title={t("weakSuggest")}
          description={
            <div className="mt-2 flex flex-wrap gap-3">
              <button type="button" className={primary} onClick={() => setAudioOnlyMode(true)}>
                {t("switchAudioOnly")}
              </button>
              <button
                type="button"
                className={secondary}
                onClick={() => {
                  suggestDismissed.current = true;
                  setSuggestAudioOnly(false);
                }}
              >
                {t("notNow")}
              </button>
            </div>
          }
        />
      )}
      {info && <Alert tone="info" title={info} />}
      {notice && <Alert tone="warning" title={notice} />}

      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={toggleMic}
          aria-pressed={!micOn}
          aria-label={micOn ? t("mute") : t("unmute")}
          title={micOn ? t("mute") : t("unmute")}
          className={`${control} ${micOn ? controlOff : controlWarn}`}
        >
          {/* Lights up as the microphone picks up sound. */}
          <span
            ref={levelRing}
            aria-hidden
            data-mic-level
            className="pointer-events-none absolute -inset-1 rounded-full border-[3px] border-emerald-500 opacity-0 transition-opacity duration-100"
          />
          {micOn ? <Mic aria-hidden className="size-5" /> : <MicOff aria-hidden className="size-5" />}
        </button>
        {!call.audioOnly && (
          <button
            type="button"
            onClick={toggleCam}
            disabled={audioOnly}
            aria-pressed={!camOn}
            aria-label={camOn ? t("cameraOff") : t("cameraOn")}
            title={camOn ? t("cameraOff") : t("cameraOn")}
            className={`${control} ${camOn && !audioOnly ? controlOff : controlWarn}`}
          >
            {camOn && !audioOnly ? <Video aria-hidden className="size-5" /> : <VideoOff aria-hidden className="size-5" />}
          </button>
        )}
        {canShare && (
          <button
            type="button"
            onClick={() => void (sharing ? stopShare() : startShare())}
            aria-pressed={sharing}
            aria-label={sharing ? t("stopSharing") : t("shareScreen")}
            title={sharing ? t("stopSharing") : t("shareScreen")}
            className={`${control} ${sharing ? controlOn : controlOff}`}
          >
            {sharing ? <MonitorX aria-hidden className="size-5" /> : <MonitorUp aria-hidden className="size-5" />}
          </button>
        )}
        {!call.audioOnly && (
          <button
            type="button"
            onClick={() => setAudioOnlyMode(!audioOnly)}
            aria-pressed={audioOnly}
            aria-label={audioOnly ? t("backToVideo") : t("audioOnly")}
            title={audioOnly ? t("backToVideo") : t("audioOnly")}
            className={`${control} ${audioOnly ? controlOn : controlOff}`}
          >
            <AudioLines aria-hidden className="size-5" />
          </button>
        )}
        {canInvite && (
          <button
            type="button"
            onClick={() => openPanel("invite")}
            aria-expanded={panel === "invite"}
            aria-label={t("addCaregiver")}
            title={t("addCaregiver")}
            className={`${control} ${panel === "invite" ? controlOn : controlOff}`}
          >
            <UserPlus aria-hidden className="size-5" />
          </button>
        )}
        {canRecord && (
          <button
            type="button"
            onClick={() =>
              void (rec.phase === "on"
                ? saveRecording(rec.id)
                : rec.phase === "asking"
                  ? stopAsking()
                  : askToRecord())
            }
            disabled={rec.phase === "saving" || (rec.phase === "idle" && !patientHere)}
            aria-pressed={rec.phase === "on"}
            aria-label={rec.phase === "on" ? t("recordStop") : rec.phase === "asking" ? t("recordCancel") : t("recordStart")}
            title={
              rec.phase === "idle" && !patientHere
                ? t("recordErrors.patient_not_here")
                : rec.phase === "on"
                  ? t("recordStop")
                  : rec.phase === "asking"
                    ? t("recordCancel")
                    : t("recordStart")
            }
            data-record-button={rec.phase}
            className={`${control} ${rec.phase === "on" ? "bg-red-600 text-white hover:bg-red-700" : controlOff}`}
          >
            {rec.phase === "on" ? (
              <Square aria-hidden className="size-4 fill-current" />
            ) : rec.phase === "asking" ? (
              <Loader2 aria-hidden className="size-5 animate-spin motion-reduce:animate-none" />
            ) : (
              <Circle aria-hidden className="size-5 fill-red-500 text-red-500" />
            )}
          </button>
        )}
        {transcript.tx.phase === "live" && (
          <button
            type="button"
            onClick={() => transcript.setCaptionsOn(!transcript.captionsOn)}
            aria-pressed={transcript.captionsOn}
            aria-label={transcript.captionsOn ? t("transcript.captionsOff") : t("transcript.captionsOn")}
            title={transcript.captionsOn ? t("transcript.captionsOff") : t("transcript.captionsOn")}
            data-captions-button
            className={`${control} ${transcript.captionsOn ? controlOn : controlOff}`}
          >
            {transcript.captionsOn ? <Captions aria-hidden className="size-5" /> : <CaptionsOff aria-hidden className="size-5" />}
          </button>
        )}
        <button
          type="button"
          onClick={() => transcript.setMyLang(transcript.lang === "ur" ? "en" : "ur")}
          aria-label={t("transcript.switchLanguage", { language: t(`transcript.languages.${transcript.lang}`) })}
          title={t("transcript.switchLanguage", { language: t(`transcript.languages.${transcript.lang}`) })}
          data-language-button={transcript.lang}
          className={`${control} ${controlOff}`}
        >
          <Languages aria-hidden className="size-5" />
          <span className="absolute -bottom-1 -end-1 rounded-full bg-primary-700 px-1 text-[10px] font-bold uppercase text-text-on-primary">
            {transcript.lang}
          </span>
        </button>
        <button
          type="button"
          onClick={() => openPanel("settings")}
          aria-expanded={panel === "settings"}
          aria-label={t("settings")}
          title={t("settings")}
          className={`${control} ${panel === "settings" ? controlOn : controlOff}`}
        >
          <Settings aria-hidden className="size-5" />
        </button>
        {isDoctor ? (
          <button type="button" onClick={() => setConfirmEnd(true)} className={`${danger} rounded-full`}>
            <PhoneOff aria-hidden className="size-5" />
            {t("endCall")}
          </button>
        ) : (
          <button
            type="button"
            onClick={leave}
            aria-label={t("leave")}
            title={t("leave")}
            className={`${control} bg-danger-fg text-white hover:opacity-90`}
          >
            <PhoneOff aria-hidden className="size-5" />
          </button>
        )}
        {call.record && clinicSlug && (
          <Link
            href={recordPath(clinicSlug, call.record)}
            target="_blank"
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary-700"
          >
            {t("openRecord")}
            <ExternalLink aria-hidden className="size-3.5" />
          </Link>
        )}
      </div>

      {confirmEnd && (
        <div role="alertdialog" aria-label={t("endConfirm")} className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-border bg-surface p-3 shadow-lg">
          <b className="text-sm text-text">{t("endConfirm")}</b>
          <button type="button" className={danger} onClick={() => void endForEveryone()}>
            {t("endCall")}
          </button>
          <button type="button" className={secondary} onClick={() => setConfirmEnd(false)}>
            {t("keepTalking")}
          </button>
        </div>
      )}

      <TranscriptCard
        tx={transcript.tx}
        entries={transcript.entries}
        myInterim={transcript.myInterim}
        lang={transcript.lang}
        onLang={transcript.setMyLang}
        speakers={connectedPeers.map((p) => ({ id: p.id, name: p.name, lang: transcript.langs[p.id] ?? null }))}
        supported={transcript.supported}
        listening={transcript.listening}
        micOn={micOn}
        micBlocked={transcript.micBlocked}
        canStart={patientHere}
        isDoctor={isDoctor}
        onStart={() => void askToTranscribe()}
        onStop={() => void transcript.stop()}
      />

      {panel === "settings" && (
        <DeviceSettings
          devices={devices}
          chosen={chosen}
          showCamera={!call.audioOnly}
          canPickSpeaker={canPickSpeaker}
          onPick={(kind, id) => void pickDevice(kind, id)}
          onClose={() => setPanel(null)}
          panelRef={panelRef}
        />
      )}
      {panel === "invite" && (
        <InvitePanel
          guests={guests}
          inCall={connectedPeers.map((p) => p.id)}
          onInvite={async (input) => {
            const result = await inviteGuestAction(call.visit.id, input);
            if (result.status === "ok") void refreshGuests();
            return result;
          }}
          onRemove={async (g) => {
            if (await removeGuestAction(call.visit.id, g.id)) {
              drop(g.identity, false);
              void refreshGuests();
            }
          }}
          onClose={() => setPanel(null)}
          panelRef={panelRef}
        />
      )}
    </div>
  );
}
