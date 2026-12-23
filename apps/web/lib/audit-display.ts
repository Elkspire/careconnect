import type { BadgeTone } from "@/components/ui/badge";
import type { AuditTrailEntry } from "@/lib/api/audit-trail";

/** What the Action column says (a key under clinic.audit.actions) and its colour. */
export function auditAction(entry: Pick<AuditTrailEntry, "action" | "resourceType">): {
  key: string;
  tone: BadgeTone;
} {
  const { action, resourceType } = entry;
  if (action === "view" && resourceType === "video_call") return { key: "joinedCall", tone: "blue" };
  if (action === "view") return { key: "viewed", tone: "gray" };
  if (action === "export") return { key: "exported", tone: "orange" };
  switch (`${action}:${resourceType}`) {
    case "update:prescription":
      return { key: "prescribed", tone: "purple" };
    case "update:prescription_cosign":
      return { key: "cosigned", tone: "purple" };
    case "update:prescription_return":
      return { key: "sentBack", tone: "orange" };
    case "update:visit_summary":
      return { key: "sentToPatient", tone: "purple" };
    case "update:vital_alert":
      return { key: "acknowledged", tone: "teal" };
    case "update:task_done":
      return { key: "taskDone", tone: "teal" };
    case "create:clinical_note":
      return { key: "wroteNote", tone: "teal" };
    case "create:patient_record":
      return { key: "uploaded", tone: "teal" };
    case "create:session":
      return { key: "signedIn", tone: "blue" };
    case "create:trusted_device":
      return { key: "deviceVerified", tone: "blue" };
    case "delete:second_step":
      return { key: "authenticatorReset", tone: "orange" };
    case "create:staff":
      return { key: "staffInvited", tone: "orange" };
    case "update:staff":
      return { key: "staffAccessChanged", tone: "orange" };
    case "delete:staff":
      return { key: "staffRemoved", tone: "red" };
    case "update:security_settings":
      return { key: "settingsChanged", tone: "orange" };
    case "create:patient_merge":
      return { key: "merged", tone: "purple" };
    case "delete:patient_merge":
      return { key: "unmerged", tone: "purple" };
    case "create:duplicate_dismissal":
      return { key: "notDuplicate", tone: "gray" };
    case "create:screen_lock":
      return { key: "screenLocked", tone: "gray" };
    case "delete:screen_lock":
      return { key: "screenUnlocked", tone: "blue" };
    case "update:staff_pin":
      return { key: "pinSet", tone: "orange" };
    case "delete:session":
      return { key: "signedOutPin", tone: "red" };
    case "create:patient_assignment":
      return { key: "patientAssigned", tone: "orange" };
    case "delete:patient_assignment":
      return { key: "patientUnassigned", tone: "orange" };
    case "create:failed_sign_in":
      return { key: "failedSignIn", tone: "red" };
    case "create:refund":
      return { key: "refunded", tone: "orange" };
    case "create:refund_refused":
      return { key: "refundRefused", tone: "red" };
  }
  if (action === "delete") return { key: "deleted", tone: "red" };
  if (action === "create") return { key: "added", tone: "teal" };
  return { key: "edited", tone: "teal" };
}

/** "Chrome · Windows" from a user agent; enough to tell the front desk PC from a phone. */
export function describeDevice(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const browser =
    /Edg\//.test(userAgent) ? "Edge"
    : /SamsungBrowser/.test(userAgent) ? "Samsung Internet"
    : /OPR\/|Opera/.test(userAgent) ? "Opera"
    : /Firefox\//.test(userAgent) ? "Firefox"
    : /Chrome\//.test(userAgent) ? "Chrome"
    : /Safari\//.test(userAgent) ? "Safari"
    : /okhttp|Expo|CFNetwork|Dart/i.test(userAgent) ? "App"
    : null;
  const system =
    /Windows/.test(userAgent) ? "Windows"
    : /Android/.test(userAgent) ? "Android"
    : /iPhone|iPad|iOS/.test(userAgent) ? "iOS"
    : /Mac OS X|Macintosh/.test(userAgent) ? "macOS"
    : /Linux/.test(userAgent) ? "Linux"
    : null;
  const parts = [browser, system].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}
