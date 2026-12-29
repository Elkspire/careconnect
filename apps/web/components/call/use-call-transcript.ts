"use client";

import { useEffect, useRef, useState } from "react";
import type { CallRole, TranscriptLanguage } from "@careconnect/shared-types";
import {
  answerTranscriptAction,
  askToTranscribeAction,
  cancelTranscriptAction,
  sendTranscriptLinesAction,
  startTranscriptAction,
  stopTranscriptAction,
} from "@/app/[locale]/call-transcript-actions";

/** Between browsers in the call, on each connection's data channel. */
export type TxMessage =
  | { type: "tx-ask"; id: string }
  | { type: "tx-answer"; id: string; allow: boolean }
  | { type: "tx-on"; id: string }
  /** It's over (asking given up, or someone stopped it): everyone stops. */
  | { type: "tx-off"; id: string; by: string }
  /** The language this person speaks, for the others' "speaks Urdu". */
  | { type: "tx-lang"; lang: TranscriptLanguage }
  /** What they're saying so far, for the captions; empty when they stop. */
  | { type: "tx-interim"; text: string }
  | { type: "tx-line"; line: SpokenLine }
  | { type: "tx-tr"; id: string; translation: string };

export interface SpokenLine {
  id: string;
  lang: TranscriptLanguage;
  text: string;
  spokenAt: string;
  translation?: string | null;
}

/** A line on the page, with who said it. */
export interface TranscriptEntry extends SpokenLine {
  speakerId: string;
  name: string;
  role: CallRole;
  mine: boolean;
}

/** Where the transcript is, from this browser's side. */
export type Tx =
  | { phase: "idle" }
  /** The doctor asked; these haven't answered yet. */
  | { phase: "asking"; id: string; waiting: string[] }
  /** The doctor asked this person. */
  | { phase: "asked"; id: string; by: string; busy: boolean }
  /** This person said yes; others still to answer. */
  | { phase: "agreed"; id: string }
  | { phase: "live"; id: string };

export type TxAskError = "patient_not_here" | "already_live" | "transcript_off" | "generic";

/** Someone in the call, as the hook needs them. */
export interface TxPeer {
  id: string;
  name: string;
  role: CallRole;
  connected: boolean;
}

/** The browser's speech recognition (Chrome and Edge; prefixed in older Chrome). */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** What each language is called to the recognizer. */
const SPEECH_LOCALE: Record<TranscriptLanguage, string> = { ur: "ur-PK", en: "en-PK" };
const LANG_KEY = "careconnect.transcript.lang";
/** How often a caption in progress is sent to the others. */
const INTERIM_EVERY_MS = 300;
/** How long a finished caption stays over the picture. */
const CAPTION_HOLD_MS = 6000;
/** A batch that couldn't be saved is tried again this soon. */
const RETRY_MS = 3000;

/** Spoken English unless the page is in Urdu. */
function defaultLang(locale: string, role: CallRole): TranscriptLanguage {
  if (role === "doctor") return "en";
  return locale === "en" ? "en" : "ur";
}

/**
 * A call's live transcript: the doctor asks, everyone else agrees (as for
 * recording), then each browser turns its own person's speech into text,
 * shows it to the others as captions over the data channel, and keeps each
 * finished line with the visit. Stops for everyone when anyone stops it,
 * when someone new joins (they haven't agreed), or when the call ends.
 */
export function useCallTranscript({
  me,
  locale,
  micOn,
  appointmentId,
  token,
  peers,
  tell,
  tellAll,
}: {
  me: { id: string; name: string; role: CallRole } | null;
  locale: string;
  micOn: boolean;
  appointmentId: string | null;
  /** The current call token (it's renewed during the call). */
  token: () => string;
  peers: () => TxPeer[];
  tell: (peerId: string, message: TxMessage) => void;
  tellAll: (message: TxMessage) => void;
}) {
  const [tx, setTx] = useState<Tx>({ phase: "idle" });
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [myInterim, setMyInterim] = useState("");
  const [caption, setCaption] = useState<{
    speakerId: string;
    name: string;
    text: string;
    lang: TranscriptLanguage;
    /** A finished line (held a few seconds), not one still being said. */
    final: boolean;
  } | null>(null);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [langs, setLangs] = useState<Record<string, TranscriptLanguage>>({});
  // What they picked last time. The call screen only shows after joining, in the browser.
  const [myLang, setMyLangState] = useState<TranscriptLanguage | null>(() => {
    const saved = typeof window === "undefined" ? null : window.localStorage.getItem(LANG_KEY);
    return saved === "ur" || saved === "en" ? saved : null;
  });
  const [listening, setListening] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  const [supported] = useState(() => recognitionCtor() !== null);

  const txRef = useRef<Tx>({ phase: "idle" });
  /** The transcript lines go to: kept after it stops, so the last ones still go. */
  const liveId = useRef<string | null>(null);
  const meRef = useRef(me);
  const langsRef = useRef<Record<string, TranscriptLanguage>>({});
  // The page's helpers as they are now: what this returns may be called from an older render.
  const props = useRef({ token, peers, tell, tellAll, appointmentId });
  useEffect(() => {
    props.current = { token, peers, tell, tellAll, appointmentId };
  });
  const langRef = useRef<TranscriptLanguage>("en");
  const pending = useRef<SpokenLine[]>([]);
  const flushing = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const captionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const recognition = useRef<Recognition | null>(null);
  const lastInterimSent = useRef(0);
  const interimShown = useRef(false);

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  // The language this person speaks: what they picked last time, else from the page.
  const lang: TranscriptLanguage = myLang ?? (me ? defaultLang(locale, me.role) : "en");
  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  const show = (next: Tx) => {
    if (next.phase === "live") liveId.current = next.id;
    txRef.current = next;
    setTx(next);
  };

  const setMyLang = (next: TranscriptLanguage) => {
    setMyLangState(next);
    window.localStorage.setItem(LANG_KEY, next);
    props.current.tellAll({ type: "tx-lang", lang: next });
  };

  // ---- keeping lines with the visit ----

  /** Sends what's waiting to `transcriptId` (the live one unless said), in batches; tries again if offline. */
  async function flush(transcriptId = liveId.current): Promise<void> {
    if (flushing.current || pending.current.length === 0 || !transcriptId) return;
    flushing.current = true;
    const batch = pending.current.slice(0, 20);
    const result = await sendTranscriptLinesAction(
      props.current.token(),
      transcriptId,
      batch.map(({ id, lang: l, text, spokenAt }) => ({ id, lang: l, text, spokenAt })),
    ).catch(() => ({ status: "retry" as const }));
    flushing.current = false;
    if (result.status === "retry") {
      clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => void flush(transcriptId), RETRY_MS);
      return;
    }
    pending.current = pending.current.filter((p) => !batch.some((b) => b.id === p.id));
    if (result.status === "ok") {
      for (const sent of result.lines) {
        if (!sent.translation) continue;
        const translation = sent.translation;
        setEntries((list) => list.map((e) => (e.id === sent.id && e.mine ? { ...e, translation } : e)));
        props.current.tellAll({ type: "tx-tr", id: sent.id, translation });
      }
    }
    if (pending.current.length > 0) void flush(transcriptId);
  }

  /** A finished line from this person: on the page, to the others, and kept. */
  const said = (text: string) => {
    const who = meRef.current;
    if (!who) return;
    const line: SpokenLine = { id: crypto.randomUUID(), lang: langRef.current, text, spokenAt: new Date().toISOString() };
    setEntries((list) => [...list, { ...line, speakerId: who.id, name: who.name, role: who.role, mine: true }]);
    props.current.tellAll({ type: "tx-line", line });
    pending.current.push(line);
    void flush();
  };
  // The recognizer outlives renders: it calls the newest.
  const saidRef = useRef(said);
  useEffect(() => {
    saidRef.current = said;
  });

  // ---- listening ----

  const live = tx.phase === "live";
  useEffect(() => {
    const Ctor = recognitionCtor();
    if (!live || !micOn || !Ctor) return;
    let running = true;
    const r = new Ctor();
    r.lang = SPEECH_LOCALE[lang];
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        const text = result[0].transcript.trim();
        if (!text) continue;
        if (result.isFinal) saidRef.current(text);
        else interim += `${interim ? " " : ""}${text}`;
      }
      setMyInterim(interim);
      const now = Date.now();
      // Nothing in progress: say so once, so the others' caption doesn't hang.
      if (interim ? now - lastInterimSent.current > INTERIM_EVERY_MS : interimShown.current) {
        lastInterimSent.current = now;
        interimShown.current = interim !== "";
        props.current.tellAll({ type: "tx-interim", text: interim });
      }
    };
    r.onstart = () => {
      setListening(true);
      setMicBlocked(false);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        running = false;
        setMicBlocked(true);
      }
    };
    // Chrome stops by itself after a silence or a minute or so: start again.
    r.onend = () => {
      setListening(false);
      if (!running) return;
      setTimeout(() => {
        if (!running) return;
        try {
          r.start();
        } catch {
          // Already started.
        }
      }, 250);
    };
    try {
      r.start();
      recognition.current = r;
    } catch {
      // Already started.
    }
    return () => {
      running = false;
      r.onend = null;
      r.abort();
      recognition.current = null;
      setListening(false);
      setMyInterim("");
      props.current.tellAll({ type: "tx-interim", text: "" });
    };
  }, [live, micOn, lang]);

  // Anything not yet kept goes when it goes live again or the page stays.
  useEffect(
    () => () => {
      clearTimeout(retryTimer.current);
      clearTimeout(captionTimer.current);
    },
    [],
  );

  const showCaption = (speakerId: string, name: string, text: string, l: TranscriptLanguage, final: boolean) => {
    if (!text) {
      // They stopped mid-sentence: their caption in progress goes; a finished line stays its time.
      setCaption((c) => (c?.speakerId === speakerId && !c.final ? null : c));
      return;
    }
    clearTimeout(captionTimer.current);
    setCaption({ speakerId, name, text, lang: l, final });
    if (final) captionTimer.current = setTimeout(() => setCaption(null), CAPTION_HOLD_MS);
  };

  // ---- asking and answering ----

  const ask = async (): Promise<TxAskError | null> => {
    const appointmentId = props.current.appointmentId;
    if (!appointmentId) return "generic";
    const present = props.current.peers().filter((p) => p.connected);
    const result = await askToTranscribeAction(
      appointmentId,
      present.map((p) => p.id),
    );
    if (result.status === "error") return result.reason;
    show({ phase: "asking", id: result.id, waiting: result.asked.map((a) => a.identity) });
    present.forEach((p) => props.current.tell(p.id, { type: "tx-ask", id: result.id }));
    return null;
  };

  /** Gives up asking, or stops it, for everyone. */
  const stop = async () => {
    const t = txRef.current;
    const who = meRef.current;
    if (t.phase === "idle" || !who) return;
    show({ phase: "idle" });
    props.current.tellAll({ type: "tx-off", id: t.id, by: who.name });
    if (t.phase === "asking") await cancelTranscriptAction(t.id);
    else if (t.phase === "live") {
      await flush(t.id);
      await stopTranscriptAction(props.current.token(), t.id);
    }
  };

  const answer = async (allow: boolean) => {
    const t = txRef.current;
    if (t.phase !== "asked") return;
    show({ ...t, busy: true });
    await answerTranscriptAction(props.current.token(), t.id, allow);
    const doctor = props.current.peers().find((p) => p.role === "doctor");
    if (doctor) props.current.tell(doctor.id, { type: "tx-answer", id: t.id, allow });
    show(allow ? { phase: "agreed", id: t.id } : { phase: "idle" });
  };

  /**
   * A message from someone in the call. Returns why it stopped, if it did
   * ("declined" or "stopped"), for the page to say.
   */
  const onMessage = (
    from: { id: string; name: string; role: CallRole },
    message: TxMessage,
  ): { kind: "declined" | "stopped" | "failed"; name: string } | null => {
    const t = txRef.current;
    switch (message.type) {
      case "tx-lang":
        langsRef.current = { ...langsRef.current, [from.id]: message.lang };
        setLangs(langsRef.current);
        return null;
      case "tx-ask":
        if (from.role !== "doctor") return null;
        show({ phase: "asked", id: message.id, by: from.name, busy: false });
        return null;
      case "tx-answer": {
        if (t.phase !== "asking" || t.id !== message.id) return null;
        if (!message.allow) {
          show({ phase: "idle" });
          props.current.tellAll({ type: "tx-off", id: t.id, by: meRef.current?.name ?? "" });
          return { kind: "declined", name: from.name };
        }
        const waiting = t.waiting.filter((w) => w !== from.id);
        show({ ...t, waiting });
        if (waiting.length > 0) return null;
        void startTranscriptAction(t.id).then((ok) => {
          if (txRef.current.phase !== "asking") return;
          if (!ok) {
            show({ phase: "idle" });
            props.current.tellAll({ type: "tx-off", id: t.id, by: meRef.current?.name ?? "" });
            return;
          }
          show({ phase: "live", id: t.id });
          props.current.tellAll({ type: "tx-on", id: t.id });
        });
        return null;
      }
      case "tx-on":
        if (from.role !== "doctor") return null;
        show({ phase: "live", id: message.id });
        return null;
      case "tx-off":
        if (t.phase === "idle" || t.id !== message.id) return null;
        show({ phase: "idle" });
        setCaption(null);
        return t.phase === "live" ? { kind: "stopped", name: message.by } : null;
      case "tx-interim":
        if (txRef.current.phase !== "live") return null;
        showCaption(from.id, from.name, message.text, langsRef.current[from.id] ?? "en", false);
        return null;
      case "tx-line":
        if (txRef.current.phase !== "live") return null;
        setEntries((list) =>
          list.some((e) => e.id === message.line.id && e.speakerId === from.id)
            ? list
            : [...list, { ...message.line, speakerId: from.id, name: from.name, role: from.role, mine: false }],
        );
        showCaption(from.id, from.name, message.line.text, message.line.lang, true);
        return null;
      case "tx-tr":
        setEntries((list) =>
          list.map((e) => (e.id === message.id && e.speakerId === from.id ? { ...e, translation: message.translation } : e)),
        );
        return null;
    }
  };

  /** Someone connected: tell them what this person speaks. */
  const greet = (peerId: string) => props.current.tell(peerId, { type: "tx-lang", lang: langRef.current });

  /**
   * Someone (re)joined. They haven't agreed: the doctor stops a transcript
   * that's live, or gives up asking. Returns what happened, for the page.
   */
  const someoneJoined = (): "cancelled" | "stopped" | null => {
    if (meRef.current?.role !== "doctor") return null;
    const t = txRef.current;
    if (t.phase === "asking") {
      void stop();
      return "cancelled";
    }
    if (t.phase === "live") {
      void stop();
      return "stopped";
    }
    return null;
  };

  /** Someone left: they can't answer now. */
  const someoneLeft = (peerId: string): boolean => {
    const t = txRef.current;
    if (t.phase === "asking" && t.waiting.includes(peerId)) {
      void stop();
      return true;
    }
    return false;
  };

  /** The call is over for this page: stop listening, keep what's left. */
  const close = () => {
    void flush();
    show({ phase: "idle" });
    setCaption(null);
  };

  return {
    tx,
    entries,
    myInterim,
    caption: captionsOn ? caption : null,
    captionsOn,
    setCaptionsOn,
    langs,
    lang,
    setMyLang,
    supported,
    listening,
    micBlocked,
    ask,
    stop,
    answer,
    onMessage,
    greet,
    someoneJoined,
    someoneLeft,
    close,
  };
}
