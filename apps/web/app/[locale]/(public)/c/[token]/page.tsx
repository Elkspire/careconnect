import type { Metadata } from "next";
import { Video } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { CallRoom } from "@/components/call/call-room";
import { guestSessionAction } from "@/app/[locale]/call-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("call");
  return {
    title: `${t("heading")} · CareConnect`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/**
 * The link texted to a caregiver: joins the patient's call without signing
 * in. The link is the permission; it works while the call is open and until
 * the patient or doctor removes them.
 */
export default async function CaregiverCallPage(props: PageProps<"/[locale]/c/[token]">) {
  const { token } = await props.params;
  const t = await getTranslations("call");
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
      <PageHeader icon={Video} kicker="CareConnect" title={t("heading")} />
      <CallRoom join={guestSessionAction.bind(null, token)} guest />
    </main>
  );
}
