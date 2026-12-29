import { useTranslations } from "next-intl";

/** The email as a patient sees it, under a "CareConnect · clinic" bar (screen 20). */
export function EmailPreviewCard({ clinicName, subject, text }: { clinicName: string; subject: string; text: string }) {
  const t = useTranslations("clinic.scheduledEmails");
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex items-center justify-between gap-3 bg-navy px-4 py-2.5 text-xs font-semibold text-white">
        <span>{t("previewBar", { clinic: clinicName })}</span>
        <span className="font-normal">{t("preview")}</span>
      </div>
      <div className="bg-surface px-4 py-4">
        <h3 className="mb-2 text-xl font-semibold text-primary-700">{subject}</h3>
        <p className="whitespace-pre-line break-words text-sm text-text">{text}</p>
      </div>
    </div>
  );
}
