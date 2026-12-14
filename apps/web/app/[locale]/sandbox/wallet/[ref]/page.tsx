import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getSandboxRequest } from "@/lib/api/sandbox-wallet";
import { SandboxPhone } from "@/components/billing/sandbox-phone";
import { approveSandboxAction, declineSandboxAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("sandboxWallet");
  return {
    title: `${t("metaTitle")} · CareConnect`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/**
 * The sandbox wallet's pretend phone: stands in for the patient's
 * JazzCash / Easypaisa app so the desk's request-to-pay can be tried end
 * to end. The API 404s it unless PAYMENT_GATEWAY is sandbox.
 */
export default async function SandboxWalletPage(props: PageProps<"/[locale]/sandbox/wallet/[ref]">) {
  const { ref } = await props.params;
  const request = await getSandboxRequest(ref);
  return (
    <main className="flex min-h-dvh items-start justify-center bg-surface-muted px-4 py-8 sm:items-center">
      <SandboxPhone
        request={request === "gone" ? null : request}
        approve={approveSandboxAction.bind(null, ref)}
        decline={declineSandboxAction.bind(null, ref)}
      />
    </main>
  );
}
