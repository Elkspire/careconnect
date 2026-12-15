"use client";

import { GripVertical, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  startTransition,
  useEffect,
  useOptimistic,
  useState,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { VISIT_STAGE, type VisitStage } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import type { TodayAppointment } from "@/lib/api/clinic";
import { formatFee } from "@/lib/format-fee";
import { formatClinicTime } from "@/lib/format-time";
import { Card } from "@/components/ui/card";
import { Modal } from "@/components/ui/overlay";
import { SubmitButton } from "@/components/ui/submit-button";
import { VitalsFields } from "@/components/vitals-fields";
import { CheckInButton, useCheckIn } from "@/components/check-in/check-in-wizard";

type Target = VisitStage | "done";
/** Where a card can be: still arriving, or a stage of the visit. */
type Zone = VisitStage | "arriving";

/** Each stage's one button: the patient's next step ("done" finishes the visit). */
const NEXT_STAGE: Record<VisitStage, Target> = {
  waiting: "vitals",
  vitals: "ready",
  ready: "with_doctor",
  with_doctor: "billing",
  billing: "done",
};
/** One step back, for a wrong click. */
const PREVIOUS_STAGE: Partial<Record<VisitStage, VisitStage>> = {
  vitals: "waiting",
  ready: "vitals",
  with_doctor: "ready",
  billing: "with_doctor",
};
/** From here the wait shows in red. */
const LONG_WAIT_MINUTES = 30;
/** How far the pointer moves before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 6;
/** Near the window's top or bottom edge, a drag scrolls the page. */
const EDGE_PX = 70;
const MAX_SCROLL_STEP_PX = 18;
/** What a press on these does is theirs, not the start of a drag. */
const INTERACTIVE = "button, a, input, select, textarea, summary, label, dialog";

const secondaryButtonClasses =
  "tap-target rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700";

interface Move {
  appointmentId: string;
  to: Target;
  /** When it moved, for the card's wait timer until the page reloads. */
  at: string;
}

function applyMove(list: TodayAppointment[], move: Move): TodayAppointment[] {
  return list.map((a) =>
    a.appointmentId !== move.appointmentId
      ? a
      : move.to === "done"
        ? { ...a, status: "completed", visitStage: null }
        : { ...a, visitStage: move.to, stageChangedAt: move.at },
  );
}

/**
 * The order a doctor sees patients in: anyone flagged at triage first, then
 * by token (the order they checked in), then by booking time.
 */
function queueOrder(a: TodayAppointment, b: TodayAppointment): number {
  const urgent = Number(b.triageFlags.length > 0) - Number(a.triageFlags.length > 0);
  if (urgent) return urgent;
  if (a.tokenNumber !== b.tokenNumber) {
    if (a.tokenNumber === null) return 1;
    if (b.tokenNumber === null) return -1;
    return a.tokenNumber - b.tokenNumber;
  }
  return Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart);
}

/** Lets the page take a dragged card: no text selection while it moves. */
function lockSelection(on: boolean) {
  document.body.style.userSelect = on ? "none" : "";
}

/**
 * The Today board: Arriving, the five visit stages, and Done.
 *
 * A card moves by drag and drop (mouse from anywhere on the card, touch from
 * its grip so the page still scrolls) or by its buttons, which are also the
 * keyboard's way. A move shows at once and is sent to the API; the page then
 * reloads from the server, here and, through LiveQueue's Realtime signal, at
 * every other desk. Dropping an Arriving card on the board opens the
 * check-in wizard on it.
 */
export function QueueBoard({
  appointments,
  renderedAt,
  canCheckIn,
  canRecordVitals,
  moveAction,
  vitalsAction,
  billingPath,
  advancesDue,
}: {
  appointments: TodayAppointment[];
  /** When the server read the queue (ms), the wait timers' starting clock. */
  renderedAt: number;
  canCheckIn: boolean;
  canRecordVitals: boolean;
  moveAction: (formData: FormData) => Promise<void>;
  vitalsAction: ComponentProps<typeof Modal>["formAction"];
  /**
   * The desk's Billing screen, for staff who take payments. A visit at
   * billing is finished there, once paid; the API refuses it unpaid here.
   */
  billingPath?: string;
  /** What patients paying in advance still owe, by appointment. */
  advancesDue: Record<string, number>;
}) {
  const t = useTranslations("clinic");
  const tVisit = useTranslations("visitTypes");
  const locale = useLocale();
  const openCheckIn = useCheckIn();
  const [rows, addMove] = useOptimistic(appointments, applyMove);
  const [dragging, setDragging] = useState<{ id: string; from: Zone }>();
  const [over, setOver] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // The wait timers tick on their own between reloads.
  const [now, setNow] = useState(renderedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const clock = Math.max(now, renderedAt);

  const stageName = (to: Target) => (to === "done" ? t("queue.done") : t(`queue.stages.${to}`));

  /** Shows the move now, then sends it; run inside a transition. */
  const sendMove = async (appt: TodayAppointment, from: VisitStage, to: Target) => {
    addMove({ appointmentId: appt.appointmentId, to, at: new Date().toISOString() });
    setAnnouncement(t("queue.moved", { name: appt.patientFullName, stage: stageName(to) }));
    const formData = new FormData();
    formData.set("appointmentId", appt.appointmentId);
    formData.set("from", from);
    formData.set("stage", to);
    await moveAction(formData);
  };

  const drop = (appt: TodayAppointment, from: Zone, zone: string) => {
    if (zone === from || zone === "arriving") return;
    const to = [...VISIT_STAGE, "done" as const].find((s) => s === zone);
    if (!to) return;
    if (from === "arriving") {
      // Arriving means not checked in: the wizard takes it from here.
      if (canCheckIn && to !== "done") openCheckIn(appt.appointmentId);
      return;
    }
    startTransition(() => sendMove(appt, from, to));
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, appt: TodayAppointment, from: Zone) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const target = event.target as HTMLElement;
    const onGrip = !!target.closest("[data-grip]");
    if (!onGrip && target.closest(INTERACTIVE)) return;
    // A finger on the card scrolls the page; only the grip drags.
    if (event.pointerType === "touch" && !onGrip) return;

    const card = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let ghost: HTMLElement | undefined;
    let offsetX = 0;
    let offsetY = 0;
    let zone: string | null = null;
    let pointerX = startX;
    let pointerY = startY;
    let scrollFrame = 0;
    if (event.pointerType === "mouse") lockSelection(true);

    const zoneAt = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]")?.dataset.drop ?? null;

    /** Which column is under the pointer now (the page may have scrolled under it). */
    const track = () => {
      const next = zoneAt(pointerX, pointerY);
      if (next !== zone) {
        zone = next;
        setOver(next);
      }
    };

    // Done, or a column further down, can be off screen: holding the card
    // near the edge scrolls towards it, faster the closer it gets.
    const autoScroll = () => {
      const fromBottom = window.innerHeight - pointerY;
      const step =
        pointerY < EDGE_PX
          ? -Math.ceil(((EDGE_PX - pointerY) / EDGE_PX) * MAX_SCROLL_STEP_PX)
          : fromBottom < EDGE_PX
            ? Math.ceil(((EDGE_PX - fromBottom) / EDGE_PX) * MAX_SCROLL_STEP_PX)
            : 0;
      if (step) {
        window.scrollBy(0, step);
        track();
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      if (!ghost) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
        const rect = card.getBoundingClientRect();
        offsetX = startX - rect.left;
        offsetY = startY - rect.top;
        // A copy of the card follows the pointer; the card stays, dimmed.
        ghost = card.cloneNode(true) as HTMLElement;
        ghost.setAttribute("aria-hidden", "true");
        ghost.removeAttribute("data-card");
        ghost.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
        Object.assign(ghost.style, {
          position: "fixed",
          left: "0",
          top: "0",
          width: `${rect.width}px`,
          margin: "0",
          pointerEvents: "none",
          zIndex: "60",
          opacity: "0.95",
          boxShadow: "0 12px 30px rgb(15 27 45 / 0.25)",
        });
        document.body.appendChild(ghost);
        lockSelection(true);
        setDragging({ id: appt.appointmentId, from });
        scrollFrame = requestAnimationFrame(autoScroll);
      }
      e.preventDefault();
      ghost.style.transform = `translate(${e.clientX - offsetX}px, ${e.clientY - offsetY}px) rotate(1.5deg)`;
      track();
    };

    const onEnd = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      cancelAnimationFrame(scrollFrame);
      lockSelection(false);
      if (!ghost) return;
      ghost.remove();
      setDragging(undefined);
      setOver(null);
      // The release would also click whatever is under it: not after a drag.
      const swallow = (c: MouseEvent) => {
        c.preventDefault();
        c.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      if (e.type === "pointerup" && zone) drop(appt, from, zone);
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  /** A card that can be picked up, with its grip. */
  const draggable = (appt: TodayAppointment, from: Zone, className: string, children: ReactNode) => (
    <li
      key={appt.appointmentId}
      data-card={appt.appointmentId}
      onPointerDown={(e) => startDrag(e, appt, from)}
      className={`relative cursor-grab ${className} ${
        dragging?.id === appt.appointmentId ? "opacity-40" : ""
      }`}
    >
      <span
        data-grip
        aria-hidden
        title={t("queue.dragHandle", { name: appt.patientFullName })}
        className="absolute end-1.5 top-1.5 flex size-8 cursor-grab touch-none items-center justify-center rounded text-text-faint hover:bg-surface-muted hover:text-text-muted"
      >
        <GripVertical className="size-4" />
      </span>
      {children}
    </li>
  );

  /** The look of a column taking a drop while a card is dragged. */
  const dropStyle = (zone: string) => {
    if (!dragging || zone === dragging.from || zone === "arriving") return "";
    if (dragging.from === "arriving" && zone === "done") return "";
    return over === zone
      ? "outline-2 outline-primary-600 bg-primary-50"
      : "outline-2 outline-dashed outline-border-strong";
  };
  const dropHint = (zone: string) =>
    dropStyle(zone) &&
    over === zone && (
      <p className="mb-2 text-center text-xs font-semibold text-primary-800">
        {dragging?.from === "arriving" ? t("queue.dropToCheckIn") : t("queue.dropHere")}
      </p>
    );

  const body = (appt: TodayAppointment, children?: ReactNode) => (
    <>
      {(appt.token || appt.triageFlags.length > 0) && (
        <span className="mb-1 flex flex-wrap items-center gap-2 pe-8">
          {appt.token && (
            <bdi dir="ltr" className="text-lg font-bold tracking-tight text-primary-800">
              {appt.token}
            </bdi>
          )}
          {appt.triageFlags.length > 0 && (
            <span
              title={appt.triageFlags.map((f) => t(`checkInWizard.triage.${f}`)).join(", ")}
              className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-semibold text-danger-fg"
            >
              <TriangleAlert aria-hidden className="size-3" />
              {t("queue.urgent")}
            </span>
          )}
        </span>
      )}
      <b className="flex items-center gap-2 pe-8 font-semibold text-text">
        <span className="truncate">{appt.patientFullName}</span>
        {appt.visitType !== "in_clinic" && (
          <span className="shrink-0 rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-800">
            {tVisit(appt.visitType)}
          </span>
        )}
      </b>
      <small className="block truncate text-xs text-text-muted">
        <bdi dir="ltr">{formatClinicTime(appt.scheduledStart, locale)}</bdi> · {appt.practitionerFullName}
      </small>
      {appt.reason && <small className="block truncate text-xs text-text">{appt.reason}</small>}
      {appt.visitType === "home" && appt.visitAddress && (
        <small className="block truncate text-xs text-text-muted">{appt.visitAddress}</small>
      )}
      {children}
    </>
  );

  /** The buttons' move: through the form, so they work before any script too. */
  const formMove = (appt: TodayAppointment) => async (formData: FormData) => {
    const to = [...VISIT_STAGE, "done" as const].find((s) => s === formData.get("stage"));
    if (to) {
      addMove({ appointmentId: appt.appointmentId, to, at: new Date().toISOString() });
      setAnnouncement(t("queue.moved", { name: appt.patientFullName, stage: stageName(to) }));
    }
    await moveAction(formData);
  };

  const arriving = rows
    .filter((a) => a.status === "booked")
    .sort((a, b) => Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart));
  const inClinic = rows.filter((a) => a.status === "checked_in");
  const done = rows.filter((a) => a.status === "completed");

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {arriving.length > 0 && (
        <div data-drop="arriving">
        <Card className="mt-6">
          <section aria-labelledby="queue-arriving">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="queue-arriving" className="text-base font-bold text-text">
                {t("queue.arriving")}
              </h2>
              <small className="text-xs text-text-muted">{t("queue.arrivingHint")}</small>
            </div>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {arriving.map((appt) =>
                canCheckIn
                  ? draggable(
                      appt,
                      "arriving",
                      "rounded-lg border border-border bg-surface p-3",
                      body(
                        appt,
                        <div className="mt-2">
                          <CheckInButton
                            appointmentId={appt.appointmentId}
                            className={`${secondaryButtonClasses} w-full`}
                          >
                            {t("checkIn")}
                          </CheckInButton>
                        </div>,
                      ),
                    )
                  : (
                      <li key={appt.appointmentId} className="rounded-lg border border-border p-3">
                        {body(appt)}
                      </li>
                    ),
              )}
            </ul>
          </section>
        </Card>
        </div>
      )}

      <p className="mt-6 text-xs text-text-muted">{t("queue.dragHint")}</p>
      {/* The patients in the clinic, by where they are in the visit. */}
      <div className="mt-2 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {VISIT_STAGE.map((stage) => {
          const here = inClinic.filter((a) => a.visitStage === stage).sort(queueOrder);
          const next = NEXT_STAGE[stage];
          const back = PREVIOUS_STAGE[stage];
          return (
            <section
              key={stage}
              data-drop={stage}
              aria-labelledby={`stage-${stage}`}
              className={`rounded-lg bg-surface-muted p-3 transition-colors ${dropStyle(stage)}`}
            >
              <h2
                id={`stage-${stage}`}
                className="mb-3 flex items-center justify-between text-sm font-bold text-text"
              >
                {t(`queue.stages.${stage}`)}
                <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-semibold text-text-muted">
                  {here.length}
                </span>
              </h2>
              {dropHint(stage)}
              {here.length === 0 && (
                <p className="py-4 text-center text-xs text-text-faint">{t("queue.empty")}</p>
              )}
              <ul className="flex flex-col gap-3">
                {here.map((appt) => {
                  const minutes = appt.stageChangedAt
                    ? Math.max(0, Math.floor((clock - Date.parse(appt.stageChangedAt)) / 60_000))
                    : null;
                  return draggable(
                    appt,
                    stage,
                    "rounded-lg border border-border bg-surface p-3",
                    <>
                      {minutes !== null && (
                        <span
                          className={`mb-1.5 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                            minutes >= LONG_WAIT_MINUTES ? "bg-danger-bg text-danger-fg" : "bg-warning-bg text-warning-fg"
                          }`}
                        >
                          {t("queue.minutes", { minutes })}
                        </span>
                      )}
                      {body(
                        appt,
                        <>
                          {stage !== "billing" ? (
                            <form action={formMove(appt)} className="mt-3">
                              <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                              <input type="hidden" name="from" value={stage} />
                              <SubmitButton
                                name="stage"
                                value={next}
                                className="tap-target w-full rounded-md bg-primary-600 px-3 py-1.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-700"
                              >
                                {t(`queue.next.${stage}`)}
                              </SubmitButton>
                            </form>
                          ) : billingPath ? (
                            <Link
                              href={`${billingPath}?visit=${appt.appointmentId}`}
                              className="tap-target mt-3 inline-flex w-full items-center justify-center rounded-md bg-primary-600 px-3 py-1.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-700"
                            >
                              {t("queue.next.billing")}
                            </Link>
                          ) : (
                            <p className="mt-3 text-xs text-text-muted">{t("queue.paysAtDesk")}</p>
                          )}
                          {stage !== "billing" && billingPath && advancesDue[appt.appointmentId] ? (
                            <Link
                              href={`${billingPath}?visit=${appt.appointmentId}`}
                              className={`${secondaryButtonClasses} mt-1.5 w-full no-underline`}
                            >
                              {t("queue.takeAdvance", { amount: formatFee(advancesDue[appt.appointmentId]!, locale) })}
                            </Link>
                          ) : null}
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3">
                            {canRecordVitals && stage !== "billing" && (
                              <Modal
                                trigger={t("recordVitals")}
                                triggerVariant="link"
                                title={t("recordVitals")}
                                description={`${appt.patientFullName} · ${formatClinicTime(appt.scheduledStart, locale)}`}
                                formAction={vitalsAction}
                                submitLabel={t("saveVitals")}
                              >
                                <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                                <VitalsFields />
                              </Modal>
                            )}
                            {back && (
                              <form action={formMove(appt)}>
                                <input type="hidden" name="appointmentId" value={appt.appointmentId} />
                                <input type="hidden" name="from" value={stage} />
                                <SubmitButton
                                  name="stage"
                                  value={back}
                                  className="text-xs font-medium text-text-muted underline-offset-2 hover:text-primary-700 hover:underline"
                                >
                                  {t("queue.back", { stage: t(`queue.stages.${back}`) })}
                                </SubmitButton>
                              </form>
                            )}
                          </div>
                        </>,
                      )}
                    </>,
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {/* Always there while anyone is in the clinic: it takes drops. */}
      {(done.length > 0 || inClinic.length > 0) && (
        <div data-drop="done" className="mt-6">
        <Card className={`transition-colors ${dropStyle("done")}`}>
          <section aria-labelledby="queue-done">
            <h2 id="queue-done" className="mb-2 text-base font-bold text-text">
              {t("queue.done")}
            </h2>
            {dropHint("done")}
            {done.length === 0 && <p className="py-2 text-xs text-text-faint">{t("queue.empty")}</p>}
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {done.map((appt) => (
                <li key={appt.appointmentId} className="rounded-lg border border-border p-3 opacity-80">
                  {body(appt)}
                </li>
              ))}
            </ul>
          </section>
        </Card>
        </div>
      )}
    </>
  );
}
