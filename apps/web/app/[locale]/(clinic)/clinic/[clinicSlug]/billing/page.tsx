import { BadgePercent, Receipt } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SERVICE_CATEGORY, type ServiceCategory } from "@careconnect/shared-types";
import { getBillingSettings, type BillableService } from "@/lib/api/billing";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatFee } from "@/lib/format-fee";
import { BillingDetailsForm } from "@/components/billing/billing-details-form";
import { CoverRulesForm } from "@/components/billing/cover-rules-form";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";
import {
  addDiscountAction,
  deleteDiscountAction,
  deleteServiceAction,
  saveBillingDetailsAction,
  saveCoverRulesAction,
  saveServiceAction,
} from "../../../billing-actions";

const input =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * The owner's billing settings, shared by the practice's branches: the
 * price list the desk adds from, the discounts it can give, and how much
 * each payer covers.
 */
export default async function ClinicBillingPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/billing">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tClinic, tCategory, staffCtx] = await Promise.all([
    getTranslations("billing.settings"),
    getTranslations("clinic"),
    getTranslations("billing.categories"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tClinic("accessDenied")} />
      </div>
    );
  }
  const clinicId = staffCtx.clinicId;
  const { services, discounts, coverRules, ntn, openingFloat } = await getBillingSettings(clinicId);

  const serviceFields = (s?: BillableService) => (
    <div className="flex flex-col gap-3">
      <FormField label={t("serviceName")}>
        <input name="name" required maxLength={80} defaultValue={s?.name} dir="auto" className={input} />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={t("category")}>
          <select name="category" defaultValue={s?.category ?? "procedure"} className={input}>
            {SERVICE_CATEGORY.map((c: ServiceCategory) => (
              <option key={c} value={c}>
                {tCategory(c)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("price")}>
          <input
            name="price"
            type="number"
            required
            min={0}
            step={1}
            inputMode="numeric"
            defaultValue={s?.price}
            dir="ltr"
            className={input}
          />
        </FormField>
      </div>
    </div>
  );

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader icon={Receipt} kicker={staffCtx.clinicName} title={t("heading")} description={t("prompt")} />

      <section aria-labelledby="details-heading" className="flex flex-col gap-3">
        <div>
          <h2 id="details-heading" className="text-base font-bold text-text">
            {t("detailsHeading")}
          </h2>
          <p className="text-sm text-text-muted">{t("detailsHint")}</p>
        </div>
        <Card padding="md">
          <BillingDetailsForm
            ntn={ntn}
            openingFloat={openingFloat}
            clinicName={staffCtx.clinicName}
            action={saveBillingDetailsAction.bind(null, locale, clinicSlug, clinicId)}
          />
        </Card>
      </section>

      <section aria-labelledby="services-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="services-heading" className="text-base font-bold text-text">
              {t("servicesHeading")}
            </h2>
            <p className="text-sm text-text-muted">{t("servicesHint")}</p>
          </div>
          <Modal
            trigger={t("addService")}
            title={t("addService")}
            formAction={saveServiceAction.bind(null, locale, clinicSlug, clinicId, null)}
            submitLabel={t("add")}
          >
            {serviceFields()}
          </Modal>
        </div>
        {services.length === 0 ? (
          <Card>
            <EmptyState icon={Receipt} title={t("noServices")} description={t("noServicesHint")} />
          </Card>
        ) : (
          <TableScroll>
            <Table>
              <Thead>
                <tr>
                  <Th>{t("serviceName")}</Th>
                  <Th>{t("category")}</Th>
                  <Th>{t("price")}</Th>
                  <Th>
                    <span className="sr-only">{t("actions")}</span>
                  </Th>
                </tr>
              </Thead>
              <Tbody>
                {services.map((s) => (
                  <Tr key={s.id}>
                    <Td>
                      <span dir="auto" className="font-medium">
                        {s.name}
                      </span>
                    </Td>
                    <Td>{tCategory(s.category)}</Td>
                    <Td>{formatFee(s.price, locale)}</Td>
                    <Td>
                      <div className="flex justify-end gap-3">
                        <Modal
                          trigger={t("edit")}
                          triggerVariant="link"
                          title={t("editService", { name: s.name })}
                          formAction={saveServiceAction.bind(null, locale, clinicSlug, clinicId, s.id)}
                          submitLabel={t("save")}
                        >
                          {serviceFields(s)}
                        </Modal>
                        <Modal
                          trigger={t("remove")}
                          triggerVariant="link"
                          title={t("removeService", { name: s.name })}
                          description={t("removeServiceHint")}
                          formAction={deleteServiceAction.bind(null, locale, clinicSlug, clinicId, s.id)}
                          submitLabel={t("remove")}
                          submitTone="danger"
                        >
                          {null}
                        </Modal>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableScroll>
        )}
      </section>

      <section aria-labelledby="discounts-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="discounts-heading" className="text-base font-bold text-text">
              {t("discountsHeading")}
            </h2>
            <p className="text-sm text-text-muted">{t("discountsHint")}</p>
          </div>
          <Modal
            trigger={t("addDiscount")}
            triggerVariant="secondary"
            title={t("addDiscount")}
            formAction={addDiscountAction.bind(null, locale, clinicSlug, clinicId)}
            submitLabel={t("add")}
          >
            <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
              <FormField label={t("discountName")} hint={t("discountNameHint")}>
                <input name="name" required maxLength={60} dir="auto" className={input} />
              </FormField>
              <FormField label={t("percent")}>
                <input
                  name="percent"
                  type="number"
                  required
                  min={1}
                  max={100}
                  step={1}
                  inputMode="numeric"
                  dir="ltr"
                  className={input}
                />
              </FormField>
            </div>
          </Modal>
        </div>
        <Card padding="sm">
          {discounts.length === 0 ? (
            <p className="p-2 text-sm text-text-muted">{t("noDiscounts")}</p>
          ) : (
            <ul>
              {discounts.map((d) => (
                <li
                  key={d.id}
                  className="flex items-center justify-between gap-3 border-b border-border px-2 py-2 last:border-0"
                >
                  <span className="flex items-center gap-2 text-sm">
                    <BadgePercent aria-hidden className="size-4 text-primary-700" />
                    <span dir="auto" className="font-medium text-text">
                      {d.name}
                    </span>
                    <span className="text-text-muted">{t("percentOff", { percent: d.percent })}</span>
                  </span>
                  <Modal
                    trigger={t("remove")}
                    triggerVariant="link"
                    title={t("removeDiscount", { name: d.name })}
                    description={t("removeDiscountHint")}
                    formAction={deleteDiscountAction.bind(null, locale, clinicSlug, clinicId, d.id)}
                    submitLabel={t("remove")}
                    submitTone="danger"
                  >
                    {null}
                  </Modal>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <section aria-labelledby="cover-heading" className="flex flex-col gap-3">
        <div>
          <h2 id="cover-heading" className="text-base font-bold text-text">
            {t("coverHeading")}
          </h2>
          <p className="text-sm text-text-muted">{t("coverPrompt")}</p>
        </div>
        <Card padding="md">
          <CoverRulesForm
            rules={coverRules}
            action={saveCoverRulesAction.bind(null, locale, clinicSlug, clinicId)}
          />
        </Card>
      </section>
    </div>
  );
}
