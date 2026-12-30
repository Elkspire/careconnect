import { Sparkles } from "lucide-react";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { getAiNotesSettings, type AiNotesMonth } from "@/lib/api/soap-drafts";
import { saveAiNotesAction } from "../../../soap-draft-actions";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";

/**
 * The owner's AI notes page: the switch for this branch, what drafts the
 * notes (set up for the whole service), and how much they were used this
 * month and last, in counts only.
 */
export default async function AiNotesSettingsPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/ai-notes">) {
  const { locale, clinicSlug } = await props.params;
  const saved = (await props.searchParams).saved === "1";
  const [t, tClinic, format, staffCtx] = await Promise.all([
    getTranslations("aiNotesSettings"),
    getTranslations("clinic"),
    getFormatter(),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tClinic("accessDenied")} />
      </div>
    );
  }

  const settings = await getAiNotesSettings(staffCtx.clinicId);
  const action = saveAiNotesAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const drafter =
    settings.drafter === null ? t("drafterNone") : settings.drafter === "local" ? t("drafterLocal") : settings.drafter;
  const n = (value: number) => format.number(value);
  const row = (label: string, month: AiNotesMonth) => (
    <Tr>
      <Td>{label}</Td>
      <Td>{n(month.attempts)}</Td>
      <Td>{n(month.drafted)}</Td>
      <Td>{n(month.manual)}</Td>
      <Td>{n(month.failed)}</Td>
      <Td>{n(month.timedOut)}</Td>
      <Td>{month.averageMs === null ? "—" : t("seconds", { seconds: (month.averageMs / 1000).toFixed(1) })}</Td>
      <Td>
        {n(month.inputChars)} / {n(month.outputChars)}
      </Td>
    </Tr>
  );

  return (
    <div className="max-w-4xl">
      <PageHeader icon={Sparkles} kicker={staffCtx.clinicName} title={t("heading")} description={t("prompt")} />
      {saved && (
        <div role="status" className="mb-4">
          <Alert tone="success" title={t("saved")} />
        </div>
      )}
      {!settings.ready && (
        <div className="mb-4">
          <Alert tone="warning" title={t("notReady")} />
        </div>
      )}
      <div className="flex flex-col gap-4">
        <Card padding="lg">
          <form action={action} className="flex flex-col gap-4">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />
              {t("enabled")}
            </label>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-text-muted">{t("drafter")}</dt>
              <dd>{drafter}</dd>
              <dt className="text-text-muted">{t("timeout")}</dt>
              <dd>{t("seconds", { seconds: settings.timeoutMs / 1000 })}</dd>
            </dl>
            <p className="text-sm text-text-muted">{settings.drafter === null ? t("hintManual") : t("hint")}</p>
            <SubmitButton className="tap-target self-start rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800">
              {t("save")}
            </SubmitButton>
          </form>
        </Card>

        <Card padding="lg">
          <h2 className="mb-1 text-base font-bold text-text">{t("usageHeading")}</h2>
          <p className="mb-4 text-sm text-text-muted">{t("usageHint")}</p>
          <TableScroll>
            <Table>
              <Thead>
                <Tr>
                  <Th>{t("month")}</Th>
                  <Th>{t("attempts")}</Th>
                  <Th>{t("drafted")}</Th>
                  <Th>{t("manual")}</Th>
                  <Th>{t("failed")}</Th>
                  <Th>{t("timedOut")}</Th>
                  <Th>{t("averageTime")}</Th>
                  <Th>{t("characters")}</Th>
                </Tr>
              </Thead>
              <Tbody>
                {row(t("thisMonth"), settings.usage.thisMonth)}
                {row(t("lastMonth"), settings.usage.lastMonth)}
              </Tbody>
            </Table>
          </TableScroll>
        </Card>
      </div>
    </div>
  );
}
