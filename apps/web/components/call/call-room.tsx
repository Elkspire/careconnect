"use client";

import {
  AudioLines,
  ExternalLink,
  Loader2,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  Phone,
  PhoneOff,
  Settings,
  Video,
  VideoOff,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Link } from "@/i18n/navigation";
import type { CallSession, VideoSignal } from "@/lib/api/video";
import {
  rateConnection,
  readStats,
  steadyQuality,
  type CallQuality,
  type QualityReading,
  type StatsSample,
} from "@/lib/call-quality";
import { formatClinicTime } from "@/lib/format-time";
import { recordPath } from "@/lib/record-path";
import {
  callSessionAction,
  pollSignalsAction,
  sendSignalAction,
  type CallRefusal,
} from "@/app/[locale]/call-actions";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import {
  DeviceSettings,
  pill,
  QualityBadge,
  RemoteNotes,
  type DeviceLists,
  type PeerState,
} from "./call-parts";

/** How often to look for the other side's messages: quickly while connecting. */
const POLL_CONNECTING_MS = 1000;
const POLL_CONNECTED_MS = 2500;
/** Renew the call token this long before it runs out. */
const RENEW_BEFORE_MS = 60_000;
/** How often to read the connection's stats, and how many reads the bars smooth over. */
const STATS_MS = 2000;
const STEADY_READS = 2;
/** Weak this many reads in a row: suggest audio only. */
const WEAK_READS_TO_SUGGEST = 3;
/** The mic meter's refresh. */
const LEVEL_MS = 100;

/** How long to wait before renewing a token that runs out at `expiresAt`. */
function msUntilRenew(expiresAt: string): number {
  return Math.max(5_000, Date.parse(expiresAt) - Date.now() - RENEW_BEFORE_MS);
}

/** A clock for the stats' rates (not shown). */
function nowMs(): number {
  return performance.now();
}

type Phase = "ready" | "joining" | "in" | "left" | "error";
type Peer = "waiting" | "connecting" | "connected" | "reconnecting" | "left";
type Refusal = CallRefusal | "media";

const button =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50";
const primary = `${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`;
const secondary = `${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`;
const control =
  "tap-target relative inline-flex size-12 items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600";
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

/** The negotiation's round: answers and candidates from an older round are ignored. */
interface Round {
  n: number;
}

type SinkElement = HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> };

/**
 * The consult room: a video or audio visit's call, for its patient or its
 * doctor.
 *
 * Joining asks the API for the visit's short-lived token (the API decides
 * who may join, and when). With the sandbox provider the two browsers then
 * connect to each other directly: the doctor offers, the patient answers,
 * and the setup messages pass through the API. The token is renewed in the
 * call before it runs out. Nothing is recorded.
 *
 * Each side always has one audio and one video sender, so the camera, a
 * shared screen or nothing can be swapped in without setting the call up
 * again. Each side tells the other what it's doing (muted, sharing, audio
 * only, how its connection is) over a data channel.
 */
export function CallRoom({
  appointmentId,
  backHref,
  backLabel,
  clinicSlug,
}: {
  appointmentId: string;
  backHref: string;
  backLabel: string;
  /** The doctor's clinic: for the "Open record" link. */
  clinicSlug?: string;
}) {
  const t = useTranslations("call");
  const locale = useLocale();
  const [phase, setPhase] = useState<Phase>("ready");
  const [refusal, setRefusal] = useState<{ reason: Refusal; opensAt?: string } | null>(null);
  const [call, setCall] = useState<CallSession | null>(null);
  const [peer, setPeer] = useState<Peer>("waiting");
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [audioOnly, setAudioOnly] = useState(false);
  const [remoteState, setRemoteState] = useState<PeerState | null>(null);
  const [quality, setQuality] = useState<QualityReading | null>(null);
  const [suggestAudioOnly, setSuggestAudioOnly] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const [canPickSpeaker, setCanPickSpeaker] = useState(false);
  const [devices, setDevices] = useState<DeviceLists>({ mics: [], cams: [], speakers: [] });
  const [chosen, setChosen] = useState({ mic: "", cam: "", speaker: "" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const callRef = useRef<CallSession | null>(null);
  const tokenRef = useRef<string>("");
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const audioSender = useRef<RTCRtpSender | null>(null);
  const videoSender = useRef<RTCRtpSender | null>(null);
  const micTrack = useRef<MediaStreamTrack | null>(null);
  const camTrack = useRef<MediaStreamTrack | null>(null);
  const screenTrack = useRef<MediaStreamTrack | null>(null);
  const remoteStream = useRef<MediaStream | null>(null);
  // What the handlers need now, not as it was when they were made.
  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  const audioOnlyRef = useRef(false);
  const remoteRef = useRef<PeerState | null>(null);
  const qualityRef = useRef<CallQuality | null>(null);
  const chosenRef = useRef({ mic: "", cam: "", speaker: "" });
  const roundRef = useRef(0);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const cursorRef = useRef(0);
  const peerRef = useRef<Peer>("waiting");
  const stoppedRef = useRef(true);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const renewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statsTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const levelTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const statsPrev = useRef<StatsSample | null>(null);
  const recentQuality = useRef<CallQuality[]>([]);
  const weakReads = useRef(0);
  const suggestDismissed = useRef(false);
  const audioCtx = useRef<AudioContext | null>(null);
  const analyser = useRef<{ node: AnalyserNode; source: MediaStreamAudioSourceNode } | null>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<SinkElement>(null);
  const levelRing = useRef<HTMLSpanElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);

  const other = call ? (call.role === "doctor" ? call.visit.personName : call.visit.practitionerFullName) : "";

  const showPeer = (next: Peer) => {
    peerRef.current = next;
    setPeer(next);
  };

  /** The camera or the shared screen in the small preview; the other side in the big one. */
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
    if (remoteVideo.current && remoteVideo.current.srcObject !== remoteStream.current) {
      remoteVideo.current.srcObject = remoteStream.current;
      if (chosenRef.current.speaker) void remoteVideo.current.setSinkId?.(chosenRef.current.speaker).catch(() => undefined);
    }
  });

  const send = (kind: VideoSignal["kind"], payload?: unknown) =>
    sendSignalAction(tokenRef.current, payload === undefined ? { kind } : { kind, payload });

  /** This side's state, for the other side. */
  const sendState = () => {
    const dc = dcRef.current;
    if (dc?.readyState !== "open") return;
    const state: PeerState = {
      mic: micOnRef.current,
      cam: camTrack.current !== null && camOnRef.current && !audioOnlyRef.current,
      screen: screenTrack.current !== null,
      audioOnly: audioOnlyRef.current,
      quality: qualityRef.current,
    };
    dc.send(JSON.stringify(state));
  };

  /**
   * What goes out on the video sender: a shared screen always; the camera
   * unless it's off or either side asked for audio only; else nothing.
   */
  const applyVideo = async () => {
    const wanted =
      screenTrack.current ??
      (camOnRef.current && !audioOnlyRef.current && !remoteRef.current?.audioOnly ? camTrack.current : null);
    const sender = videoSender.current;
    if (sender && sender.track !== wanted) await sender.replaceTrack(wanted).catch(() => undefined);
  };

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
    await applyVideo();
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

  // ---- connection quality ----

  const startStats = () => {
    clearInterval(statsTimer.current);
    statsPrev.current = null;
    recentQuality.current = [];
    weakReads.current = 0;
    statsTimer.current = setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || peerRef.current !== "connected") return;
      const sample = readStats(await pc.getStats(), nowMs());
      const reading = rateConnection(statsPrev.current, sample);
      statsPrev.current = sample;
      recentQuality.current = [...recentQuality.current, reading.quality].slice(-STEADY_READS);
      const steady = steadyQuality(recentQuality.current);
      setQuality({ ...reading, quality: steady });
      weakReads.current = reading.quality === "poor" ? weakReads.current + 1 : 0;
      if (
        weakReads.current >= WEAK_READS_TO_SUGGEST &&
        !callRef.current?.audioOnly &&
        !audioOnlyRef.current &&
        !suggestDismissed.current
      ) {
        setSuggestAudioOnly(true);
      }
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
    if (kind === "speaker") {
      await remoteVideo.current?.setSinkId?.(deviceId).catch(() => undefined);
      return;
    }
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
      await audioSender.current?.replaceTrack(track);
      micTrack.current?.stop();
      micTrack.current = track;
      watchMic(track);
    } catch {
      setNotice(t("errors.media"));
    }
  };

  /** Stops everything this page started (media, connection, timers). */
  const stop = () => {
    stoppedRef.current = true;
    clearTimeout(pollTimer.current);
    clearTimeout(renewTimer.current);
    clearInterval(statsTimer.current);
    clearInterval(levelTimer.current);
    navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
    dcRef.current?.close();
    dcRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    for (const track of [micTrack, camTrack, screenTrack]) {
      track.current?.stop();
      track.current = null;
    }
    analyser.current?.source.disconnect();
    analyser.current = null;
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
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

  // ---- the connection ----

  /**
   * A fresh connection. The doctor (offering) makes the audio and video
   * senders; the patient takes the ones the offer brings (see "offer").
   */
  const newPeer = (offering: boolean): RTCPeerConnection => {
    dcRef.current?.close();
    pcRef.current?.close();
    const pc = new RTCPeerConnection({ iceServers: callRef.current?.iceServers ?? [] });
    pendingIce.current = [];
    remoteStream.current = new MediaStream();
    if (remoteVideo.current) remoteVideo.current.srcObject = remoteStream.current;
    remoteRef.current = null;
    setRemoteState(null);
    audioSender.current = null;
    videoSender.current = null;
    if (offering) {
      audioSender.current = pc.addTransceiver(micTrack.current ?? "audio", { direction: "sendrecv" }).sender;
      videoSender.current = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
      void applyVideo();
    }
    // Made the same way on both sides, so it needs no setting up of its own.
    const dc = pc.createDataChannel("state", { negotiated: true, id: 0 });
    dc.onopen = sendState;
    dc.onmessage = (e) => {
      try {
        const state = JSON.parse(String(e.data)) as PeerState;
        remoteRef.current = state;
        setRemoteState(state);
        void applyVideo();
      } catch {
        // Not ours.
      }
    };
    dcRef.current = dc;
    const n = roundRef.current;
    pc.onicecandidate = (e) => {
      if (e.candidate) void send("ice", { n, candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      remoteStream.current?.addTrack(e.track);
    };
    pc.onconnectionstatechange = () => {
      if (pc !== pcRef.current) return;
      const state = pc.connectionState;
      if (state === "connected") showPeer("connected");
      else if (state === "disconnected") showPeer("reconnecting");
      else if (state === "failed") {
        showPeer("reconnecting");
        // The doctor starts again; the patient waits for the new offer.
        if (callRef.current?.role === "doctor") void offer();
      }
    };
    pcRef.current = pc;
    return pc;
  };

  const flushIce = async (pc: RTCPeerConnection) => {
    for (const candidate of pendingIce.current.splice(0)) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  };

  /** The doctor's side: a fresh connection and its offer. */
  const offer = async () => {
    roundRef.current += 1;
    const n = roundRef.current;
    const pc = newPeer(true);
    showPeer("connecting");
    const description = await pc.createOffer();
    await pc.setLocalDescription(description);
    await send("offer", { n, sdp: { type: description.type, sdp: description.sdp } });
  };

  const handle = async (signal: VideoSignal) => {
    const role = callRef.current?.role;
    const payload = (signal.payload ?? {}) as Partial<Round> & {
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    switch (signal.kind) {
      case "hello":
        // Someone (re)joined: the doctor offers; the patient says it's here.
        if (role === "doctor") await offer();
        else await send("here");
        return;
      case "here":
        if (role === "doctor") await offer();
        return;
      case "offer": {
        if (role !== "patient" || !payload.sdp || typeof payload.n !== "number") return;
        roundRef.current = payload.n;
        const pc = newPeer(false);
        showPeer("connecting");
        await pc.setRemoteDescription(payload.sdp);
        // Send on the offer's own audio and video lines.
        for (const transceiver of pc.getTransceivers()) {
          transceiver.direction = "sendrecv";
          if (transceiver.receiver.track.kind === "audio") {
            audioSender.current = transceiver.sender;
            await transceiver.sender.replaceTrack(micTrack.current);
          } else {
            videoSender.current = transceiver.sender;
          }
        }
        await applyVideo();
        await flushIce(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await send("answer", { n: payload.n, sdp: { type: answer.type, sdp: answer.sdp } });
        return;
      }
      case "answer": {
        const pc = pcRef.current;
        if (role !== "doctor" || !pc || !payload.sdp || payload.n !== roundRef.current) return;
        if (pc.signalingState !== "have-local-offer") return;
        await pc.setRemoteDescription(payload.sdp);
        await flushIce(pc);
        return;
      }
      case "ice": {
        if (!payload.candidate || payload.n !== roundRef.current) return;
        const pc = pcRef.current;
        if (pc?.remoteDescription) await pc.addIceCandidate(payload.candidate).catch(() => undefined);
        else pendingIce.current.push(payload.candidate);
        return;
      }
      case "bye":
        dcRef.current?.close();
        dcRef.current = null;
        pcRef.current?.close();
        pcRef.current = null;
        remoteRef.current = null;
        setRemoteState(null);
        setQuality(null);
        showPeer("left");
        return;
    }
  };

  const poll = async () => {
    if (stoppedRef.current) return;
    const signals = await pollSignalsAction(tokenRef.current, cursorRef.current);
    if (stoppedRef.current) return;
    if (signals === null) {
      // The token ran out and couldn't be renewed: the call carries on, but
      // nobody new can join it.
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
    }
    pollTimer.current = setTimeout(
      () => void poll(),
      peerRef.current === "connected" ? POLL_CONNECTED_MS : POLL_CONNECTING_MS,
    );
  };

  const scheduleRenew = (expiresAt: string) => {
    clearTimeout(renewTimer.current);
    const wait = msUntilRenew(expiresAt);
    renewTimer.current = setTimeout(async () => {
      if (stoppedRef.current) return;
      const result = await callSessionAction(appointmentId, true);
      if (result.status === "ok") {
        tokenRef.current = result.call.token;
        scheduleRenew(result.call.expiresAt);
      } else {
        setNotice(t("closedToNew"));
      }
    }, wait);
  };

  const join = async () => {
    setPhase("joining");
    setRefusal(null);
    setNotice(null);
    const result = await callSessionAction(appointmentId);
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
    roundRef.current = 0;
    micOnRef.current = true;
    camOnRef.current = !session.audioOnly;
    audioOnlyRef.current = session.audioOnly;
    qualityRef.current = null;
    suggestDismissed.current = false;
    setCall(session);
    setMicOn(true);
    setCamOn(!session.audioOnly);
    setAudioOnly(session.audioOnly);
    setSharing(false);
    setQuality(null);
    setSuggestAudioOnly(false);
    setSettingsOpen(false);
    setCanShare(typeof navigator.mediaDevices.getDisplayMedia === "function");
    setCanPickSpeaker(typeof (HTMLMediaElement.prototype as Partial<SinkElement>).setSinkId === "function");
    choose({
      mic: micTrack.current?.getSettings().deviceId ?? "",
      cam: camTrack.current?.getSettings().deviceId ?? "",
      speaker: chosenRef.current.speaker,
    });
    void refreshDevices();
    navigator.mediaDevices.addEventListener?.("devicechange", refreshDevices);
    // The mic meter: started from the Join press, as browsers ask.
    try {
      audioCtx.current = new AudioContext();
      if (micTrack.current) watchMic(micTrack.current);
      startLevel();
    } catch {
      // No meter; the call works without it.
    }
    showPeer("waiting");
    const hello = await send("hello");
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

  const leave = () => {
    if (!stoppedRef.current) void send("bye");
    stop();
    remoteRef.current = null;
    setRemoteState(null);
    setPhase("left");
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
    await applyVideo();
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
    await applyVideo();
    showLocal();
    sendState();
  };

  // Escape closes the device settings.
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    settingsPanel.current?.querySelector("select")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen]);

  const back = (
    <Link href={backHref} className={`${secondary} no-underline`}>
      {backLabel}
    </Link>
  );

  if (phase === "ready" || phase === "joining") {
    return (
      <Card className="flex max-w-xl flex-col gap-4">
        <p className="text-sm text-text">{t("prejoin")}</p>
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
    const retry = refusal.reason !== "call_closed" && refusal.reason !== "not_a_call" && refusal.reason !== "gone";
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
          {back}
        </div>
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

  const status =
    peer === "connected"
      ? t("connected", { name: other })
      : peer === "connecting"
        ? t("connecting")
        : peer === "reconnecting"
          ? t("reconnecting", { name: other })
          : peer === "left"
            ? t("otherLeft", { name: other })
            : t("waitingFor", { name: other });
  // Their screen always shows; their camera unless this side is on audio only.
  const showRemoteVideo =
    peer === "connected" &&
    remoteState !== null &&
    (remoteState.screen || (remoteState.cam && !audioOnly && !remoteState.audioOnly));
  const showPreview = sharing || (!audioOnly && camOn && !call.audioOnly);

  return (
    <div className="flex flex-col gap-3" data-call-state={peer} data-audio-only={audioOnly ? "on" : "off"}>
      <div className="relative flex aspect-[4/3] max-h-[70vh] w-full items-center justify-center overflow-hidden rounded-xl bg-navy sm:aspect-video">
        {/* The other side's sound and pictures: always playing, shown when there's something to see. */}
        <video
          ref={remoteVideo}
          autoPlay
          playsInline
          data-remote-video={showRemoteVideo ? "shown" : "hidden"}
          className={`size-full object-contain ${showRemoteVideo ? "" : "hidden"}`}
        />
        {!showRemoteVideo && (
          <div className="flex flex-col items-center gap-3 px-4 text-center text-navy-fg">
            <span
              aria-hidden
              className="flex size-24 items-center justify-center rounded-full bg-primary-700 text-3xl font-bold text-text-on-primary"
            >
              {initials(other)}
            </span>
            <bdi className="text-lg font-semibold">{other}</bdi>
            {audioOnly && !call.audioOnly && <span className="text-sm text-navy-fg/80">{t("audioOnlyOn")}</span>}
          </div>
        )}
        <div className="absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <p role="status" aria-live="polite" className={pill}>
              {peer !== "connected" && peer !== "left" && (
                <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
              )}
              {status}
            </p>
            {peer === "connected" && <RemoteNotes name={other} state={remoteState} />}
          </div>
          {peer === "connected" && quality && <QualityBadge reading={quality} />}
        </div>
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
            className={`${control} ${camOn && !audioOnly ? controlOff : controlWarn} disabled:opacity-50`}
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
        <button
          type="button"
          onClick={() => setSettingsOpen((open) => !open)}
          aria-expanded={settingsOpen}
          aria-label={t("settings")}
          title={t("settings")}
          className={`${control} ${settingsOpen ? controlOn : controlOff}`}
        >
          <Settings aria-hidden className="size-5" />
        </button>
        <button
          type="button"
          onClick={leave}
          aria-label={t("leave")}
          title={t("leave")}
          className={`${control} bg-danger-fg text-white hover:opacity-90`}
        >
          <PhoneOff aria-hidden className="size-5" />
        </button>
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

      {settingsOpen && (
        <DeviceSettings
          devices={devices}
          chosen={chosen}
          showCamera={!call.audioOnly}
          canPickSpeaker={canPickSpeaker}
          onPick={(kind, id) => void pickDevice(kind, id)}
          onClose={() => setSettingsOpen(false)}
          panelRef={settingsPanel}
        />
      )}
    </div>
  );
}
