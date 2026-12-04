import { Check, Minus } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ClinicStaffRole } from "@careconnect/shared-types";
import { Badge } from "@/components/ui/badge";
import {
  ASSIGNABLE_ROLES,
  NOT_LIVE_YET,
  STAFF_PERMISSION_KEYS,
  defaultPermission,
} from "@/lib/staff-permissions";

const ROLES: ClinicStaffRole[] = ["owner", ...ASSIGNABLE_ROLES];

/**
 * The plan's Team & access matrix: what each role starts with. Read-only:
 * the owner narrows (or, for a receptionist's clinical records, widens)
 * individual people when inviting them.
 */
export function StaffPermissionMatrix() {
  const t = useTranslations("clinic");

  return (
    <div>
      <h2 className="text-lg font-bold text-text">{t("rolePermissionsHeading")}</h2>
      <p className="mt-1 text-sm text-text-muted">{t("rolePermissionsPrompt")}</p>
      <div className="mt-4 overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <caption className="sr-only">{t("rolePermissionsHeading")}</caption>
          <thead>
            <tr className="bg-table-head text-xs font-semibold text-text-muted">
              <th scope="col" className="px-3 py-2.5 text-start">
                {t("permissionLabel")}
              </th>
              {ROLES.map((role) => (
                <th key={role} scope="col" className="px-2 py-2.5 text-center">
                  {t(`roles.${role}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {STAFF_PERMISSION_KEYS.map((key) => (
              <tr key={key} className="border-t border-table-line">
                <th scope="row" className="px-3 py-2.5 text-start font-normal">
                  <span className="flex flex-wrap items-center gap-1.5 font-semibold text-text">
                    {t(`permissions.${key}`)}
                    {NOT_LIVE_YET.has(key) && <Badge tone="gray">{t("notLiveYet")}</Badge>}
                  </span>
                  <span className="block text-xs text-text-muted">{t(`permissionDescriptions.${key}`)}</span>
                </th>
                {ROLES.map((role) => {
                  const state = defaultPermission(role, key);
                  return (
                    <td key={role} className="px-2 py-2.5 text-center">
                      {state === "on" && (
                        <span
                          className={`inline-flex size-7 items-center justify-center rounded-md ${
                            role === "owner"
                              ? "bg-surface-muted text-text-muted"
                              : "bg-primary-600 text-text-on-primary"
                          }`}
                        >
                          <Check aria-hidden className="size-4" />
                          <span className="sr-only">{t("permissionAllowed")}</span>
                        </span>
                      )}
                      {state === "off" && <Badge tone="orange">{t("offByDefault")}</Badge>}
                      {state === "none" && (
                        <span className="inline-flex size-7 items-center justify-center rounded-md border border-border text-text-faint">
                          <Minus aria-hidden className="size-4" />
                          <span className="sr-only">{t("permissionBlocked")}</span>
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
