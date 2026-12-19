"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Share, Smartphone, SquarePlus, X } from "lucide-react";
import { Card } from "@/components/ui/card";

/** Chrome's install prompt (Android, desktop): not in TypeScript's DOM types. */
type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const DISMISSED_KEY = "careconnect.installDismissed";

// The browser offers the prompt once per page load, possibly before this
// component mounts, so it's caught as soon as this module loads.
let deferred: InstallPromptEvent | null = null;
let installed = false;
let dismissed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    notify();
  });
}

type Offer = "none" | "prompt" | "ios";

function currentOffer(): Offer {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone || installed || dismissed) return "none";
  try {
    if (localStorage.getItem(DISMISSED_KEY)) return "none";
  } catch {
    // Storage blocked: still offer it.
  }
  if (deferred) return "prompt";
  // iPhone and iPad have no prompt: Share → Add to Home Screen. (iPadOS
  // reports itself as a Mac, but a Mac has no touch screen.)
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return ios ? "ios" : "none";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * "Install CareConnect" on the patient's home screen: the browser's own
 * install prompt where there is one (Chrome on Android), the Add to Home
 * Screen steps on an iPhone, and nothing once it's installed, where it
 * can't be installed, or after "Not now".
 */
export function InstallApp() {
  const t = useTranslations("patient.install");
  const offer = useSyncExternalStore(subscribe, currentOffer, () => "none" as Offer);

  if (offer === "none") return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, new Date().toISOString());
    } catch {
      // Storage blocked: hidden until the next load.
    }
    dismissed = true;
    notify();
  };

  const install = async () => {
    const event = deferred;
    if (!event) return;
    await event.prompt();
    const { outcome } = await event.userChoice;
    // The browser offers a prompt only once; after either answer it's gone.
    deferred = null;
    if (outcome === "accepted") installed = true;
    notify();
  };

  return (
    <div className="mt-6" data-install={offer}>
      <Card as="section" padding="lg">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md bg-primary-50 text-primary-700">
            <Smartphone aria-hidden className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-text">{t("heading")}</h2>
            <p className="mt-1 text-sm text-text-muted rtl:leading-loose">{t("prompt")}</p>
            {offer === "ios" ? (
              <ol className="mt-3 flex flex-col gap-2 text-sm text-text">
                <li className="flex items-center gap-2">
                  <Share aria-hidden className="size-4 shrink-0 text-primary-700" />
                  {t("iosStep1")}
                </li>
                <li className="flex items-center gap-2">
                  <SquarePlus aria-hidden className="size-4 shrink-0 text-primary-700" />
                  {t("iosStep2")}
                </li>
              </ol>
            ) : (
              <button
                type="button"
                onClick={install}
                className="tap-target mt-3 inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
              >
                {t("install")}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label={t("notNow")}
            title={t("notNow")}
            className="tap-target inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-text-faint hover:text-text"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      </Card>
    </div>
  );
}
