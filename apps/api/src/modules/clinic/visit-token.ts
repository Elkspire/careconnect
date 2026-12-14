/** "A-012": the doctor's letter and the day's number. Null before check-in. */
export function formatVisitToken(
  prefix: string | null,
  tokenNumber: number | null,
): string | null {
  if (tokenNumber === null) return null;
  const number = String(tokenNumber).padStart(3, '0');
  return prefix ? `${prefix}-${number}` : number;
}
