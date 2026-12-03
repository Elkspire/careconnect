import { HeartPulse } from "lucide-react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getMe } from "@/lib/api/me";
import { PinPad } from "@/components/pin-pad";

/** Somewhere on this site to return to; anything else goes home. */
function safeNext(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/post-login";
}

/**
 * The plan's front desk lock screen. Nothing behind it: while this session
 * is locked the API refuses its clinic requests, so this page shows only
 * the person's name and the PIN pad.
 */
export default async function LockPage(props: PageProps<"/[locale]/lock">) {
  const next = safeNext((await props.searchParams).next);
  const [t, me] = await Promise.all([getTranslations("lock"), getMe()]);
  if (!me.screenLocked) {
    redirect(next);
  }
  const name =
    me.practitioner?.fullName ??
    me.clinicStaff.find((s) => s.staffName)?.staffName ??
    me.email ??
    "";

  return (
    <main className="flex min-h-dvh items-center justify-center bg-surface-muted px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-md">
        <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl bg-primary-700 text-white">
          <HeartPulse aria-hidden className="size-6" />
        </span>
        <h1 className="text-xl font-bold text-text">{t("heading")}</h1>
        <p className="mt-1.5 text-sm text-text-muted">{t("prompt", { name })}</p>
        <div className="mt-6">
          <PinPad next={next} />
        </div>
      </div>
    </main>
  );
}
