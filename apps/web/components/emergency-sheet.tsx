"use client";

import { Ambulance, Copy, Hospital, LoaderCircle, MapPin, MessageCircle, MessageSquare, Phone, Share2, Siren } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import { loadEmergencyCardAction, saveEmergencyContactAction } from "@/app/[locale]/(patient)/actions";
import { Link } from "@/i18n/navigation";
import type { EmergencyCard, MedicalId } from "@/lib/emergency";
import { ageInYears } from "@/lib/patient-display";
import { Modal } from "@/components/ui/overlay";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const row =
  "tap-target flex w-full items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-start text-sm font-semibold text-text no-underline transition hover:border-primary-500 disabled:opacity-70";
const small =
  "tap-target inline-flex items-center gap-2 rounded-md border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text no-underline transition hover:bg-surface-muted";

/** Rescue 1122 and Edhi's ambulances: free, and answered day and night. */
const CALLS = [
  { key: "rescue", number: "1122", icon: Siren },
  { key: "edhi", number: "115", icon: Ambulance },
] as const;

/**
 * The red button on every patient page. The calls and the map work from the
 * moment it opens; the medical IDs are read then, and it's no worse without
 * them. Location goes nowhere until they choose who to send it to: the
 * message is theirs, from their own phone.
 */
export function EmergencySheet() {
  const t = useTranslations("emergency");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="tap-target inline-flex items-center gap-2 rounded-md bg-danger-fg px-3 py-2 text-sm font-bold text-surface transition hover:opacity-90"
      >
        <Siren aria-hidden className="size-4" />
        {t("button")}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={t("title")} description={t("description")}>
        <Sheet onLeave={() => setOpen(false)} />
      </Modal>
    </>
  );
}

function Sheet({ onLeave }: { onLeave: () => void }) {
  const t = useTranslations("emergency");
  const [card, setCard] = useState<EmergencyCard | null>();
  useEffect(() => {
    let current = true;
    loadEmergencyCardAction()
      .catch(() => null)
      .then((loaded) => current && setCard(loaded));
    return () => {
      current = false;
    };
  }, []);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 sm:grid-cols-2">
        {CALLS.map(({ key, number, icon: Icon }) => (
          <a
            key={key}
            href={`tel:${number}`}
            className="tap-target flex items-center gap-3 rounded-lg bg-danger-fg px-4 py-4 text-surface no-underline transition hover:opacity-90"
          >
            <Icon aria-hidden className="size-7 shrink-0" />
            <span>
              <b className="block text-base">{t(`calls.${key}`)}</b>
              <span dir="ltr" className="text-2xl font-extrabold">
                {number}
              </span>
            </span>
          </a>
        ))}
      </div>

      <div className="flex flex-col gap-3">
        <a
          href="https://www.google.com/maps/search/?api=1&query=hospital+emergency+near+me"
          target="_blank"
          rel="noreferrer"
          className={row}
        >
          <Hospital aria-hidden className="size-5 shrink-0 text-danger-fg" />
          {t("nearest")}
        </a>
        <ShareLocation contact={card?.contact ?? null} />
      </div>

      {card === undefined ? (
        <p role="status" className="flex items-center gap-2 text-sm text-text-muted">
          <LoaderCircle aria-hidden className="size-4 animate-spin" />
          {t("loading")}
        </p>
      ) : card === null ? (
        <p className="text-sm text-text-muted">{t("notLoaded")}</p>
      ) : (
        <>
          <Contact contact={card.contact} canEdit={card.people.length > 0} onSaved={(contact) => setCard({ ...card, contact })} />
          {card.people.length > 0 && <MedicalIds people={card.people} onLeave={onLeave} />}
        </>
      )}
    </div>
  );
}

function ShareLocation({ contact }: { contact: EmergencyCard["contact"] }) {
  const t = useTranslations("emergency");
  const [state, setState] = useState<"idle" | "finding" | "denied" | "failed">("idle");
  const [url, setUrl] = useState<string>();
  const [copied, setCopied] = useState(false);

  const find = () => {
    if (!("geolocation" in navigator)) return setState("failed");
    setState("finding");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setUrl(`https://maps.google.com/?q=${coords.latitude.toFixed(6)},${coords.longitude.toFixed(6)}`);
        setState("idle");
      },
      (error) => setState(error.code === error.PERMISSION_DENIED ? "denied" : "failed"),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  if (!url) {
    return (
      <div>
        <button type="button" onClick={find} disabled={state === "finding"} className={row}>
          {state === "finding" ? (
            <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-primary-700" />
          ) : (
            <MapPin aria-hidden className="size-5 shrink-0 text-primary-700" />
          )}
          {t(state === "finding" ? "finding" : "shareLocation")}
        </button>
        {(state === "denied" || state === "failed") && (
          <p role="alert" className="mt-1.5 text-sm text-danger-fg">
            {t(state === "denied" ? "locationDenied" : "locationFailed")}
          </p>
        )}
      </div>
    );
  }

  const message = t("locationMessage", { url });
  const body = encodeURIComponent(message);
  return (
    <div className="rounded-lg border border-border p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-text">
        <MapPin aria-hidden className="size-5 shrink-0 text-primary-700" />
        {contact ? t("sendTo", { name: contact.name }) : t("sendToSomeone")}
      </p>
      <p dir="ltr" className="mt-1 text-xs break-all text-text-muted rtl:text-right">
        {url}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {/* With no contact, both open with the message and nobody chosen. */}
        <a href={`https://wa.me/${contact?.phone.slice(1) ?? ""}?text=${body}`} target="_blank" rel="noreferrer" className={small}>
          <MessageCircle aria-hidden className="size-4" />
          WhatsApp
        </a>
        <a href={`sms:${contact?.phone ?? ""}?&body=${body}`} className={small}>
          <MessageSquare aria-hidden className="size-4" />
          SMS
        </a>
        {typeof navigator.share === "function" && (
          <button type="button" onClick={() => void navigator.share({ text: message }).catch(() => {})} className={small}>
            <Share2 aria-hidden className="size-4" />
            {t("shareOther")}
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(message)
              .then(() => setCopied(true))
              .catch(() => {})
          }
          className={small}
        >
          <Copy aria-hidden className="size-4" />
          {t(copied ? "copied" : "copy")}
        </button>
      </div>
    </div>
  );
}

function Contact({
  contact,
  canEdit,
  onSaved,
}: {
  contact: EmergencyCard["contact"];
  canEdit: boolean;
  onSaved: (contact: EmergencyCard["contact"]) => void;
}) {
  const t = useTranslations("emergency");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await saveEmergencyContactAction(formData).catch(() => ({ ok: false as const, message: t("contactFailed") }));
      if (!result.ok) return setError(result.message);
      setError(undefined);
      setEditing(false);
      onSaved(result.contact);
    });
  };

  return (
    <section className="rounded-lg border border-border p-4">
      <h3 className="text-sm font-bold text-text">{t("contact")}</h3>
      {editing ? (
        <form onSubmit={save} className="mt-3 flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-text-label">
              {t("contactName")}
              <input name="name" maxLength={120} defaultValue={contact?.name} autoComplete="off" className={`mt-1.5 ${inputClasses}`} />
            </label>
            <label className="text-xs font-semibold text-text-label">
              {t("contactPhone")}
              <input
                name="phone"
                type="tel"
                dir="ltr"
                placeholder="0300 1234567"
                defaultValue={contact?.phone}
                autoComplete="off"
                className={`mt-1.5 ${inputClasses}`}
              />
            </label>
          </div>
          <p className="text-xs text-text-muted">{t("contactHint")}</p>
          {error && (
            <p role="alert" className="text-sm text-danger-fg">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={pending}
              className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:opacity-80"
            >
              {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
              {t("save")}
            </button>
            <button type="button" onClick={() => setEditing(false)} className={small}>
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {contact ? (
            <a href={`tel:${contact.phone}`} className={small}>
              <Phone aria-hidden className="size-4" />
              <bdi>{contact.name}</bdi>
              <span dir="ltr" className="font-normal text-text-muted">
                {contact.phone}
              </span>
            </a>
          ) : (
            <p className="text-sm text-text-muted">{t("noContact")}</p>
          )}
          {canEdit && (
            <button type="button" onClick={() => setEditing(true)} className="tap-target text-sm font-semibold text-primary-700">
              {t(contact ? "change" : "addContact")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function MedicalIds({ people, onLeave }: { people: MedicalId[]; onLeave: () => void }) {
  const t = useTranslations("emergency");
  const [shown, setShown] = useState(0);
  const person = people[shown]!;
  const age = ageInYears(person.dob);
  const lists = [
    ["allergies", person.allergies],
    ["conditions", person.conditions],
    ["medicines", person.medicines],
  ] as const;
  return (
    <section data-medical-id={person.name} className="rounded-lg border border-border p-4">
      <h3 className="text-sm font-bold text-text">{t("medicalId")}</h3>
      {people.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {people.map((p, i) => (
            <button
              key={p.id ?? "me"}
              type="button"
              aria-pressed={i === shown}
              onClick={() => setShown(i)}
              className={`tap-target rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${
                i === shown ? "border-primary-700 bg-primary-700 text-text-on-primary" : "border-border-strong text-text"
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-3">
        <p className="font-display text-lg font-bold text-text">
          <bdi>{person.name}</bdi>
          {age !== null && <span className="ms-2 text-sm font-normal text-text-muted">{t("age", { age })}</span>}
        </p>
        <p className="text-center">
          <span className="block text-xs text-text-muted">{t("bloodGroup")}</span>
          <b dir="ltr" className="text-xl text-danger-fg">
            {person.bloodGroup ?? "—"}
          </b>
        </p>
      </div>
      <dl className="mt-3 flex flex-col gap-3 text-sm">
        {lists.map(([key, values]) => (
          <div key={key}>
            <dt className="text-xs font-semibold text-text-muted">{t(key)}</dt>
            {/* "None written down" isn't "none": whoever reads this has to know the difference. */}
            <dd className={values.length > 0 ? "font-semibold text-text" : "text-text-muted"}>
              {values.length > 0 ? values.map((v) => <bdi key={v} className="block">{v}</bdi>) : t("notRecorded")}
            </dd>
          </div>
        ))}
      </dl>
      <Link href="/patient/vault" onClick={onLeave} className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-primary-700">
        {t("editMedicalId")}
      </Link>
    </section>
  );
}
