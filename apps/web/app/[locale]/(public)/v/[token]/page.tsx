import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { openVisitSummary } from "@/lib/api/visit-summaries";
import { openVisitSummaryAction } from "./actions";
import { OpenVisitSummary } from "./open-visit-summary";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("visitSummary");
  return {
    title: `${t("heading")} · CareConnect`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/** The link in a visit summary's SMS or WhatsApp message: no sign-in. */
export default async function VisitSummaryLinkPage(props: PageProps<"/[locale]/v/[token]">) {
  const { token } = await props.params;
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
      <OpenVisitSummary initial={await openVisitSummary(token)} open={openVisitSummaryAction.bind(null, token)} />
    </main>
  );
}
