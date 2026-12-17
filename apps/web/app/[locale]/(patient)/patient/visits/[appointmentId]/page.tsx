import { notFound } from "next/navigation";
import { VisitSummaryView } from "@/components/visit-summary-view";
import { getMyVisitSummary } from "@/lib/api/visit-summaries";

/** The summary the doctor sent after a visit. */
export default async function PatientVisitSummaryPage(
  props: PageProps<"/[locale]/patient/visits/[appointmentId]">,
) {
  const { appointmentId } = await props.params;
  const summary = await getMyVisitSummary(appointmentId);
  if (!summary) notFound();
  return (
    <div className="max-w-2xl">
      <VisitSummaryView summary={summary} />
    </div>
  );
}
