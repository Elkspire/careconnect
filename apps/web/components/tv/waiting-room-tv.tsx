"use client";

import { type CSSProperties, type ReactNode, useState } from "react";
import { Maximize, WifiOff } from "lucide-react";
import { createTranslator } from "next-intl";
import type { DoctorStatus } from "@careconnect/shared-types";
import type enMessages from "@/i18n/messages/en.json";
import type { WaitingRoom, WaitingRoomDoctor } from "@/lib/api/waiting-room";
import { formatClinicTime } from "@/lib/format-time";
import { TV_LANGUAGES, type TvLanguage } from "@/lib/tv-language";
import { useScreenStaysOn, useWaitingRoom } from "./use-waiting-room";

type TvMessages = (typeof enMessages)["waitingRoom"];
type Script = "en" | "ur";
type Translator = ReturnType<typeof translator>;
/** The text in one language; called once per language on screen. */
type Text = (t: Translator, script: Script) => string;

/** How long a newly called token stands out. */
const CALLED_MS = 15_000;
/** Doctors that fit on the screen at once, and how long each set stays up. */
const PER_PAGE = 6;
const PAGE_MS = 12_000;
/** By doctors on screen: the columns, and larger text (--k) when there's room. */
const LAYOUT = [
  "",
  "md:[--k:2]",
  "md:grid-cols-2 md:[--k:1.6]",
  "md:grid-cols-3 md:[--k:1.15]",
  "md:grid-cols-2 md:[--k:1.1]",
  "md:grid-cols-3",
  "md:grid-cols-3",
];

const STATUS_TONE: Record<DoctorStatus, string> = {
  available: "bg-success-bg text-success-fg",
  in_consult: "bg-info-bg text-info-fg",
  prayer_break: "bg-purple-bg text-purple-fg",
  running_late: "bg-warning-bg text-warning-fg",
};

function translator(locale: Script, messages: TvMessages) {
  return createTranslator({ locale, messages: { waitingRoom: messages }, namespace: "waitingRoom" });
}

/** Text size in --u, which follows the screen's size (see the root element). */
const size = (n: number): CSSProperties => ({ fontSize: `calc(var(--u) * var(--k, 1) * ${n})` });

export function WaitingRoomTv({
  tvKey,
  initial,
  initialLanguage,
  messages,
}: {
  tvKey: string;
  initial: WaitingRoom | "gone" | null;
  initialLanguage: TvLanguage;
  messages: Record<Script, TvMessages>;
}) {
  const [language, setLanguage] = useState(initialLanguage);
  const { room, gone, offline, now, calledAt } = useWaitingRoom(tvKey, initial);
  useScreenStaysOn();

  const translators = { en: translator("en", messages.en), ur: translator("ur", messages.ur) };
  const scripts: Script[] = language === "both" ? ["en", "ur"] : [language];
  // Both: English on the left, Urdu on the right.
  const say = (text: Text) =>
    scripts.map((script) => (
      <span
        key={script}
        lang={script}
        dir={script === "ur" ? "rtl" : "ltr"}
        className={script === "ur" ? "font-urdu leading-[1.9]" : "font-sans leading-snug"}
      >
        {text(translators[script], script)}
      </span>
    ));

  const chooseLanguage = (next: TvLanguage) => {
    setLanguage(next);
    // Into the address too, so a reload keeps it.
    const url = new URL(window.location.href);
    url.searchParams.set("lang", next);
    window.history.replaceState(null, "", url);
  };

  const isCalled = (token: string) => now - (calledAt[token] ?? -CALLED_MS) < CALLED_MS;
  const doctors = room?.doctors ?? [];
  // More doctors than fit: take turns, but go to a newly called token.
  const pageCount = Math.max(1, Math.ceil(doctors.length / PER_PAGE));
  const pages = Array.from({ length: pageCount }, (_, i) => i);
  const doctorsOn = (page: number) => doctors.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const calledPages = pages.filter((p) => doctorsOn(p).some((d) => d.nowSeeing.some(isCalled)));
  // Half turns while calling, so two calls on different pages are both seen.
  const [turns, turnMs] = calledPages.length > 0 ? [calledPages, PAGE_MS / 2] : [pages, PAGE_MS];
  const page = turns[Math.floor(now / turnMs) % turns.length] ?? 0;

  return (
    <main
      data-theme="dark"
      data-tv-language={language}
      dir={language === "ur" ? "rtl" : "ltr"}
      lang={language === "ur" ? "ur" : "en"}
      // A TV browser may call the same screen 1920 or 960 wide, so text and
      // spacing scale with it (--u is 16px at 1920x1080). Phones get normal
      // sizes and scroll.
      className="flex min-h-dvh flex-col gap-4 bg-bg p-5 font-sans text-text [--spacing:calc(var(--u)*0.25)] [--u:16px] md:h-dvh md:overflow-hidden md:[--u:min(0.83vw,1.48vh)]"
    >
      {gone ? (
        <div className="m-auto flex flex-col items-center gap-4 text-center">
          <h1 className="flex flex-col items-center gap-2 font-semibold" style={size(3)}>
            {say((t) => t("badLink"))}
          </h1>
          <p className="flex flex-col items-center gap-2 text-text-muted" style={size(1.6)}>
            {say((t) => t("badLinkHelp"))}
          </p>
        </div>
      ) : (
        <>
          <header className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2">
            <div className="min-w-0">
              <h1 className="truncate font-display font-bold leading-tight" style={size(2.8)}>
                <bdi>{room?.clinicName}</bdi>
              </h1>
              <p className="flex flex-wrap items-center gap-x-6 text-text-label" style={size(1.6)}>
                {say((t) => t("watch"))}
              </p>
            </div>
            {room && (
              <time dir="ltr" className="font-display font-bold leading-none tabular-nums" style={size(4)}>
                {formatClinicTime(new Date(now).toISOString(), "en")}
              </time>
            )}
          </header>

          {doctors.length === 0 ? (
            <p className="m-auto flex flex-col items-center gap-2 text-center text-text-label" style={size(2.6)}>
              {say((t) => t(room ? "empty" : "connecting"))}
            </p>
          ) : (
            <div className={`grid min-h-0 flex-1 gap-4 md:auto-rows-fr ${LAYOUT[doctorsOn(page).length]}`}>
              {doctors.map((doctor, i) => (
                <DoctorCard
                  key={doctor.id}
                  doctor={doctor}
                  // Phones list everyone; only the TV layout takes turns.
                  className={Math.floor(i / PER_PAGE) === page ? "" : "md:hidden"}
                  now={now}
                  isCalled={isCalled}
                  say={say}
                />
              ))}
            </div>
          )}
        </>
      )}

      <footer
        className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 text-text-muted"
        style={size(1.3)}
      >
        <div role="status" className="flex flex-wrap items-center gap-x-6">
          {room && !gone && !offline && say((t) => t("urgentNote"))}
          {room && !gone && offline && (
            <span
              data-tv-offline
              className="flex flex-wrap items-center gap-x-4 rounded-md bg-warning-bg px-4 text-warning-fg"
            >
              <WifiOff aria-hidden className="size-[1.2em]" />
              {say((t) => t("reconnecting"))}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {pageCount > 1 && (
            <span dir="ltr" className="me-4 hidden tabular-nums md:inline">
              {page + 1} / {pageCount}
            </span>
          )}
          <div role="group" aria-label={translators.en("language")} className="flex gap-1">
            {TV_LANGUAGES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={language === option}
                onClick={() => chooseLanguage(option)}
                className={`rounded-md px-3 font-urdu leading-[2.2] transition hover:text-text ${
                  language === option ? "bg-surface-muted text-text" : ""
                }`}
              >
                {option === "both" && `${translators.en("both")} · ${translators.ur("both")}`}
                {option === "ur" && "اردو"}
                {option === "en" && "English"}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label={translators.en("fullScreen")}
            title={translators.en("fullScreen")}
            onClick={() => {
              const change = document.fullscreenElement
                ? document.exitFullscreen()
                : document.documentElement.requestFullscreen?.();
              change?.catch(() => {}); // not allowed here: the page works without it
            }}
            className="rounded-md p-2 transition hover:text-text"
          >
            <Maximize aria-hidden className="size-[1.2em]" />
          </button>
        </div>
      </footer>
    </main>
  );
}

function DoctorCard({
  doctor,
  className,
  now,
  isCalled,
  say,
}: {
  doctor: WaitingRoomDoctor;
  className: string;
  now: number;
  isCalled: (token: string) => boolean;
  say: (text: Text) => ReactNode;
}) {
  const { status, minutes, since } = doctor;
  const backAt = status === "prayer_break" && minutes && since ? Date.parse(since) + minutes * 60_000 : 0;
  const statusText: Text = (t, script) => {
    const label = t(`statuses.${status}`);
    if (status === "running_late" && minutes) return `${label} · ${t("lateBy", { minutes })}`;
    // Once that time has passed it would only mislead.
    if (backAt > now) {
      const time = formatClinicTime(new Date(backAt).toISOString(), script);
      // Isolated left to right, or Urdu text turns "10:47 PM" into "PM 10:47".
      return `${label} · ${t("backAround", { time: `⁦${time}⁩` })}`;
    }
    return label;
  };

  return (
    <section
      data-tv-doctor={doctor.id}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface ${className}`}
    >
      <div className="px-5 pt-4">
        <h2 className="truncate font-display font-bold leading-tight" style={size(2.1)}>
          <bdi>{doctor.name}</bdi>
        </h2>
        <p
          data-tv-status={status}
          className={`mt-2 flex w-fit max-w-full flex-wrap items-center gap-x-4 rounded-md px-3 py-0.5 font-semibold ${STATUS_TONE[status]}`}
          style={size(1.25)}
        >
          {say(statusText)}
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col justify-center px-5 py-2">
        <p className="flex flex-wrap items-center justify-between gap-x-4 text-text-label" style={size(1.3)}>
          {say((t) => t("nowSeeing"))}
        </p>
        {doctor.nowSeeing.length > 0 ? (
          <p data-tv-now dir="ltr" className="flex flex-wrap justify-center gap-3">
            {doctor.nowSeeing.map((token) => (
              <b
                key={token}
                data-called={isCalled(token) || undefined}
                className={`rounded-lg px-4 font-display font-extrabold leading-tight tabular-nums ${
                  isCalled(token)
                    ? "bg-primary-700 text-text-on-primary [animation:tv-called_1s_ease-in-out_infinite_alternate]"
                    : "text-primary-800"
                }`}
                style={size(doctor.nowSeeing.length > 1 ? 3.4 : 6)}
              >
                {token}
              </b>
            ))}
          </p>
        ) : (
          <p
            data-tv-now
            className="flex flex-wrap items-center justify-center gap-x-6 text-text-faint"
            style={size(1.8)}
          >
            {say((t) => t("noOneIn"))}
          </p>
        )}
      </div>

      <div className="border-t border-border bg-surface-muted px-5 py-2">
        <p className="flex flex-wrap items-center justify-between gap-x-4 text-text-label" style={size(1.2)}>
          {say((t) =>
            doctor.next.length > 0 ? `${t("next")} · ${t("waiting", { count: doctor.waiting })}` : t("noOneNext"),
          )}
        </p>
        {doctor.next.length > 0 && (
          // In reading order: from the right when the TV is in Urdu only.
          <ol
            data-tv-next
            className="flex gap-x-5 overflow-hidden whitespace-nowrap font-display font-bold leading-snug tabular-nums"
            style={size(2)}
          >
            {doctor.next.map((token, i) => (
              <li key={token} dir="ltr" className={i === 0 ? "text-text" : "text-text-muted"}>
                {token}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
