/** Why a message wasn't delivered, as a key of `clinic.deliveryProblems.why`. */
export type DeliveryReason =
  | "not_configured"
  | "no_phone"
  | "no_email"
  | "no_subscription"
  | "not_pakistani_number"
  | "timeout"
  | "refused"
  | "other";

const AS_IS = new Set(["not_configured", "no_phone", "no_email", "no_subscription", "not_pakistani_number"]);

/** A provider's error code ('twilio_http_401', 'pk_sms_…', a timeout) in words the clinic can act on. */
export function deliveryReason(error: string | null | undefined): DeliveryReason {
  if (!error) return "other";
  if (AS_IS.has(error)) return error as DeliveryReason;
  if (/abort|timeout|timed out/i.test(error)) return "timeout";
  if (/^(twilio|pk_sms|whatsapp|expo)_/.test(error) || error === "delivery_failed") return "refused";
  return "other";
}
