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
  // Back to the Bills page, which shows how it went; only ever there.
  const payment = typeof sp.payment === "string" && UUID.test(sp.payment) ? sp.payment : null;
  return (
    <main className="flex min-h-dvh items-start justify-center bg-surface-muted px-4 py-8 sm:items-center">
      <SandboxCardPage
        request={request === "gone" || request.method !== "card" ? null : request}
        back={payment ? `/patient/bills?payment=${payment}` : "/patient/bills"}
        pay={payWithSandboxCardAction.bind(null, ref)}
        cancel={cancelSandboxCardAction.bind(null, ref)}
      />
    </main>
  );
}
