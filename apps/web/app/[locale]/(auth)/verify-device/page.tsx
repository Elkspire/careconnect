"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";
import { startSecondStepAction, verifySecondStepAction, type SecondStepStart } from "../actions";

type Step = { kind: "loading" } | SecondStepStart | { kind: "failed" };

/**
 * The second sign-in step, for staff whose clinic asks for it on new
 * devices (Security settings). The first time, they set up an authenticator
 * app by scanning a QR code; after that, they type its current code. Either
 * way this device is then remembered for 30 days. The API checks the code.
 */
export default function VerifyDevicePage() {
  const t = useTranslations("verifyDevice");
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    startSecondStepAction().then(setStep, () => setStep({ kind: "failed" }));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (step.kind !== "enroll" && step.kind !== "verify") return;
    setError(null);
    setPending(true);
    const result = await verifySecondStepAction(code.replace(/\s/g, "")).catch(() => null);
    if (!result?.ok) {
      setPending(false);
      setCode("");
      setError(result?.reason === "locked" ? t("locked") : t("wrongCode"));
      return;
    }
    // A full load, so every page re-reads the now-verified device.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/post-login";
  }

  async function signOut() {
    await createClient().auth.signOut();
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  }

  const inputClasses =
    "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-center text-lg tracking-[0.4em] text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-10">
      <div className="flex items-center gap-2">
        <ShieldCheck aria-hidden className="size-6 text-primary-600" />
        <h1 className="text-xl font-bold text-text">
          {step.kind === "enroll" ? t("setUpHeading") : t("verifyHeading")}
        </h1>
      </div>
      <p className="mt-2 text-sm text-text-muted">
        {step.kind === "enroll" ? t("setUpPrompt") : t("verifyPrompt")}
      </p>

      {step.kind === "loading" && (
        <LoaderCircle aria-label={t("loading")} className="mx-auto mt-8 size-6 animate-spin text-text-muted" />
      )}
      {step.kind === "failed" && (
        <div className="mt-6">
          <Alert tone="danger" title={t("unavailable")} />
        </div>
      )}

      {step.kind === "enroll" && (
        <div className="mt-6 flex flex-col items-center gap-3 rounded-lg border border-border bg-surface p-4">
          {/* Drawn on the server from the otpauth:// link; holds only the secret shown below. */}
          <div
            role="img"
            aria-label={t("qrAlt")}
            className="size-44 bg-white p-1 [&>svg]:size-full"
            dangerouslySetInnerHTML={{ __html: step.qrSvg }}
          />
          <p className="text-center text-xs text-text-muted">{t("manualKey")}</p>
          <code className="break-all rounded bg-surface-muted px-2 py-1 text-center text-sm text-text">
            {step.secret}
          </code>
        </div>
      )}

      {(step.kind === "enroll" || step.kind === "verify") && (
        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          {error && <Alert tone="danger" title={error} />}
          <FormField label={t("codeLabel")}>
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              required
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={inputClasses}
            />
          </FormField>
          <p className="text-xs text-text-muted">{t("rememberNote")}</p>
          <button
            type="submit"
            disabled={pending}
            className="tap-target w-full rounded-md bg-primary-700 py-2.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-wait disabled:opacity-60"
          >
            {t("submit")}
          </button>
        </form>
      )}

      <div className="mt-6 flex flex-col gap-1 text-xs text-text-muted">
        {step.kind === "verify" && <p>{t("lostDevice")}</p>}
        <button type="button" onClick={signOut} className="self-start font-semibold text-primary-700 underline">
          {t("signOut")}
        </button>
      </div>
    </main>
  );
}
