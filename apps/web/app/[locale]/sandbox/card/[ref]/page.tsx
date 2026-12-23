import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getSandboxRequest } from "@/lib/api/sandbox-wallet";
import { SandboxCardPage } from "@/components/bills/sandbox-card";
import { cancelSandboxCardAction, payWithSandboxCardAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("sandboxCard");
  return {
    title: `${t("metaTitle")} · CareConnect`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The sandbox's stand-in for the card provider's hosted page, where a
 * patient paying a bill in the app types their card. Only the provider's
 * test cards work. The API 404s it unless PAYMENT_GATEWAY is sandbox.
 */
export default async function SandboxCard(props: PageProps<"/[locale]/sandbox/card/[ref]">) {
  const [{ ref }, sp] = await Promise.all([props.params, props.searchParams]);
  const request = await getSandboxRequest(ref);
  // Back to the Bills page, or the visit's pay page when it pays for a
  // visit as it's booked; either shows how it went. Only ever there.
  const payment = typeof sp.payment === "string" && UUID.test(sp.payment) ? sp.payment : null;
  const visit = typeof sp.visit === "string" && UUID.test(sp.visit) ? sp.visit : null;
  const page = visit ? `/patient/appointments/${visit}/pay` : "/patient/bills";
  return (
    <main className="flex min-h-dvh items-start justify-center bg-surface-muted px-4 py-8 sm:items-center">
      <SandboxCardPage
        request={request === "gone" || request.method !== "card" ? null : request}
        back={payment ? `${page}?payment=${payment}` : page}
        pay={payWithSandboxCardAction.bind(null, ref)}
        cancel={cancelSandboxCardAction.bind(null, ref)}
      />
    </main>
  );
}
