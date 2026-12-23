"use client";

import { ExternalLink, Loader2, Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Link } from "@/i18n/navigation";
import type { CallSession, VideoSignal } from "@/lib/api/video";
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

/** How often to look for the other side's messages: quickly while connecting. */
const POLL_CONNECTING_MS = 1000;
const POLL_CONNECTED_MS = 2500;
/** Renew the call token this long before it runs out. */
const RENEW_BEFORE_MS = 60_000;

/** How long to wait before renewing a token that runs out at `expiresAt`. */
function msUntilRenew(expiresAt: string): number {
  return Math.max(5_000, Date.parse(expiresAt) - Date.now() - RENEW_BEFORE_MS);
}

type Phase = "ready" | "joining" | "in" | "left" | "error";
type Peer = "waiting" | "connecting" | "connected" | "reconnecting" | "left";
type Refusal = CallRefusal | "media";

const button =
  "tap-target inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50";
const primary = `${button} bg-primary-700 text-text-on-primary hover:bg-primary-800`;
const secondary = `${button} border border-border-strong bg-surface text-text hover:bg-surface-muted`;
const control =
  "tap-target inline-flex size-12 items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600";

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

/**
 * A video or audio visit's call, for its patient or its doctor.
 *
 * Joining asks the API for the visit's short-lived token (the API decides
 * who may join, and when). With the sandbox provider the two browsers then
 * connect to each other directly: the doctor offers, the patient answers,
 * and the setup messages pass through the API. The token is renewed in the
 * call before it runs out. Nothing is recorded.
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
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const callRef = useRef<CallSession | null>(null);
  const tokenRef = useRef<string>("");
  const localRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const roundRef = useRef(0);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const cursorRef = useRef(0);
  const peerRef = useRef<Peer>("waiting");
  const stoppedRef = useRef(true);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const renewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const remoteAudio = useRef<HTMLAudioElement>(null);

  const other = call ? (call.role === "doctor" ? call.visit.personName : call.visit.practitionerFullName) : "";

  const showPeer = (next: Peer) => {
    peerRef.current = next;
    setPeer(next);
  };

  // The camera preview and the other side's media, once their elements exist.
  useEffect(() => {
    if (localVideo.current && localRef.current) localVideo.current.srcObject = localRef.current;
  }, [phase, call]);
  useEffect(() => {
    if (remoteVideo.current) remoteVideo.current.srcObject = remote;
    if (remoteAudio.current) remoteAudio.current.srcObject = remote;
  }, [remote, phase]);

  const send = (kind: VideoSignal["kind"], payload?: unknown) =>
    sendSignalAction(tokenRef.current, payload === undefined ? { kind } : { kind, payload });

  /** Stops everything this page started (media, connection, timers). */
  const stop = () => {
    stoppedRef.current = true;
    clearTimeout(pollTimer.current);
    clearTimeout(renewTimer.current);
    pcRef.current?.close();
    pcRef.current = null;
    localRef.current?.getTracks().forEach((track) => track.stop());
    localRef.current = null;
  };
  useEffect(
    () => () => {
      if (!stoppedRef.current && tokenRef.current) void send("bye");
      stop();
    },
    // Only on leaving the page.
    [],
  );

  const newPeer = (): RTCPeerConnection => {
    pcRef.current?.close();
    const pc = new RTCPeerConnection({ iceServers: callRef.current?.iceServers ?? [] });
    pendingIce.current = [];
    const local = localRef.current;
    local?.getTracks().forEach((track) => pc.addTrack(track, local));
    const n = roundRef.current;
    pc.onicecandidate = (e) => {
      if (e.candidate) void send("ice", { n, candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => setRemote(e.streams[0] ?? new MediaStream([e.track]));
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
    const pc = newPeer();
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
        const pc = newPeer();
        showPeer("connecting");
        await pc.setRemoteDescription(payload.sdp);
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
        pcRef.current?.close();
        pcRef.current = null;
        setRemote(null);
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
    try {
      localRef.current = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: session.audioOnly ? false : { width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch {
      setRefusal({ reason: "media" });
      setPhase("error");
      return;
    }
    callRef.current = session;
    tokenRef.current = session.token;
    roundRef.current = 0;
    setCall(session);
    setMicOn(true);
    setCamOn(!session.audioOnly);
    showPeer("waiting");
    setRemote(null);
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
    void poll();
  };

  const leave = () => {
    if (!stoppedRef.current) void send("bye");
    stop();
    setRemote(null);
    setPhase("left");
  };

  const toggleMic = () => {
    const on = !micOn;
    localRef.current?.getAudioTracks().forEach((track) => (track.enabled = on));
    setMicOn(on);
  };
  const toggleCam = () => {
    const on = !camOn;
    localRef.current?.getVideoTracks().forEach((track) => (track.enabled = on));
    setCamOn(on);
  };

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
  const showRemoteVideo = !call.audioOnly && remote !== null && peer === "connected";

  return (
    <div className="flex flex-col gap-3" data-call-state={peer}>
      <div className="relative flex aspect-[4/3] max-h-[70vh] w-full items-center justify-center overflow-hidden rounded-xl bg-navy sm:aspect-video">
        {/* The other side's sound: from the video element, or this for audio. */}
        {call.audioOnly ? (
          <audio ref={remoteAudio} autoPlay />
        ) : (
          <video
            ref={remoteVideo}
            autoPlay
            playsInline
            className={`size-full object-contain ${showRemoteVideo ? "" : "hidden"}`}
          />
        )}
        {!showRemoteVideo && (
          <div className="flex flex-col items-center gap-3 px-4 text-center text-navy-fg">
            <span
              aria-hidden
              className="flex size-24 items-center justify-center rounded-full bg-primary-700 text-3xl font-bold text-text-on-primary"
            >
              {initials(other)}
            </span>
            <bdi className="text-lg font-semibold">{other}</bdi>
          </div>
        )}
        <p
          role="status"
          aria-live="polite"
          className="absolute start-3 top-3 inline-flex items-center gap-2 rounded-full bg-black/55 px-3 py-1 text-xs font-semibold text-white"
        >
          {peer !== "connected" && peer !== "left" && (
            <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          )}
          {status}
        </p>
        {!call.audioOnly && (
          <video
            ref={localVideo}
            autoPlay
            playsInline
            muted
            aria-label={t("you")}
            className={`absolute bottom-3 end-3 aspect-video w-28 rounded-lg border border-white/30 bg-black object-cover shadow-lg sm:w-44 ${
              camOn ? "" : "invisible"
            }`}
            style={{ transform: "scaleX(-1)" }}
          />
        )}
      </div>

      {notice && <Alert tone="warning" title={notice} />}

      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={toggleMic}
          aria-pressed={!micOn}
          aria-label={micOn ? t("mute") : t("unmute")}
          title={micOn ? t("mute") : t("unmute")}
          className={`${control} ${micOn ? "bg-surface-muted text-text hover:bg-border" : "bg-danger-bg text-danger-fg"}`}
        >
          {micOn ? <Mic aria-hidden className="size-5" /> : <MicOff aria-hidden className="size-5" />}
        </button>
        {!call.audioOnly && (
          <button
            type="button"
            onClick={toggleCam}
            aria-pressed={!camOn}
            aria-label={camOn ? t("cameraOff") : t("cameraOn")}
            title={camOn ? t("cameraOff") : t("cameraOn")}
            className={`${control} ${camOn ? "bg-surface-muted text-text hover:bg-border" : "bg-danger-bg text-danger-fg"}`}
          >
            {camOn ? <Video aria-hidden className="size-5" /> : <VideoOff aria-hidden className="size-5" />}
          </button>
        )}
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
    </div>
  );
}
