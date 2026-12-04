"use client";

import { useCallback, useEffect, useState } from "react";
import { Delete, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { unlockAction } from "@/app/[locale]/lock/actions";

const PIN_LENGTH = 4;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"] as const;

/**
 * The plan's lock screen keypad: four dots and a numpad, or the keyboard's
 * digits. The fourth digit submits; the API checks the PIN and, after too
 * many wrong ones, signs the session out.
 */
export function PinPad({ next }: { next: string }) {
  const t = useTranslations("lock");
  const [pin, setPin] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const signOut = useCallback(async (reason?: string) => {
    await createClient().auth.signOut().catch(() => undefined);
    window.location.assign(reason ? `/login?reason=${reason}` : "/login");
  }, []);

  const submit = useCallback(
    async (value: string) => {
      setPending(true);
      const result = await unlockAction(value).catch(() => null);
      if (result?.ok) {
        // A full load: every page reads the unlocked session afresh.
        window.location.assign(next);
        return;
      }
      setPending(false);
      setPin("");
      if (result && result.reason === "signed_out") {
        await signOut("pin");
        return;
      }
      setMessage(
        result && result.reason === "wrong_pin"
          ? t("wrongPin", { left: result.attemptsLeft })
          : t("unlockFailed"),
      );
    },
    [next, signOut, t],
  );

  const press = useCallback(
    (key: string) => {
      if (pending) return;
      if (key === "back") {
        setPin((p) => p.slice(0, -1));
        return;
      }
      setMessage(null);
      setPin((p) => {
        const value = (p + key).slice(0, PIN_LENGTH);
        if (value.length === PIN_LENGTH) void submit(value);
        return value;
      });
    },
    [pending, submit],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  return (
    <div className="flex flex-col items-center gap-5">
      <div className="flex gap-2.5" aria-label={t("digitsEntered", { count: pin.length })} role="status">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={`size-4 rounded-full ${i < pin.length ? "bg-primary-700" : "bg-border"}`} />
        ))}
      </div>
      <p className="min-h-5 text-sm font-medium text-danger-fg" aria-live="assertive">
        {pending ? <LoaderCircle aria-label={t("checking")} className="size-4 animate-spin text-text-muted" /> : message}
      </p>
      <div className="grid w-[260px] grid-cols-3 gap-2.5">
        {KEYS.map((key, i) =>
          key === "" ? (
            <span key={i} />
          ) : (
            <button
              key={key}
              type="button"
              onClick={() => press(key)}
              disabled={pending}
              aria-label={key === "back" ? t("deleteDigit") : key}
              className="tap-target flex h-14 items-center justify-center rounded-xl border border-border bg-surface text-xl font-semibold text-text transition hover:border-primary-500 disabled:opacity-60"
            >
              {key === "back" ? <Delete aria-hidden className="size-5 rtl:rotate-180" /> : key}
            </button>
          ),
        )}
      </div>
      <button type="button" onClick={() => signOut()} className="text-sm font-semibold text-primary-700 underline">
        {t("notYou")}
      </button>
    </div>
  );
}
