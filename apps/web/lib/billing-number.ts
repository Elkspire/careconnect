/** "INV-000013", "RCP-000001": invoice and receipt numbers as printed. */
export function billingNumber(prefix: "INV" | "RCP", n: number): string {
  return `${prefix}-${String(n).padStart(6, "0")}`;
}
