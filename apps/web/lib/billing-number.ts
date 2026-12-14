/** "INV-000013", "RCP-000001", "CLM-000004": invoice, receipt and claim numbers as printed. */
export function billingNumber(prefix: "INV" | "RCP" | "CLM", n: number): string {
  return `${prefix}-${String(n).padStart(6, "0")}`;
}
