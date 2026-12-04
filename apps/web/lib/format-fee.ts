import { intlLocale } from "@/i18n/routing";

/** A fee in Pakistani rupees, whole: "Rs 2,500" (Urdu: "2,500 روپے"). */
export function formatFee(amount: number | string, locale: string): string {
  const value = Number(amount).toLocaleString(intlLocale(locale), {
    maximumFractionDigits: 0,
  });
  return locale === "ur" ? `${value} روپے` : `Rs ${value}`;
}
