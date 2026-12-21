import { Users } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { FamilyMember } from "@/lib/api/patients";
import { InitialsAvatar } from "@/components/ui/avatar";

/** Whose it shows: everyone (the default with a family), "me", or one family member's id. */
export type Selection = "all" | "me" | string;

export const isFor = (selection: Selection, item: { familyMemberId: string | null }) =>
  selection === "all" || (selection === "me" ? !item.familyMemberId : item.familyMemberId === selection);

/** From ?for=; an unknown id (a removed family member) shows everyone. */
export function selectionFrom(asked: string | string[] | undefined, family: FamilyMember[]): Selection {
  if (typeof asked === "string" && (asked === "me" || family.some((m) => m.id === asked))) return asked;
  return family.length > 0 ? "all" : "me";
}

const pill = (active: boolean) =>
  `tap-target inline-flex shrink-0 items-center gap-2 rounded-full border py-1 ps-1 pe-3.5 text-sm font-semibold no-underline transition ${
    active ? "border-primary-700 bg-primary-700 text-text-on-primary" : "border-border bg-surface text-text hover:border-primary-500"
  }`;

/** Everyone, the patient, then each family member. Nothing without a family. */
export async function FamilySwitcher({
  path,
  selection,
  selfName,
  family,
}: {
  /** The page it's on, e.g. "/patient". */
  path: string;
  selection: Selection;
  selfName: string | undefined;
  family: FamilyMember[];
}) {
  const t = await getTranslations("patient");
  if (family.length === 0) return null;
  const people: { key: Selection; name: string; detail?: string }[] = [
    { key: "all", name: t("home.everyone") },
    { key: "me", name: selfName ?? t("forSelf"), detail: t("home.me") },
    ...family.map((m) => ({
      key: m.id,
      name: m.fullName,
      detail: t(`relationship.${m.relationship}` as "relationship.child"),
    })),
  ];
  return (
    <nav aria-label={t("home.switcherLabel")} className="-mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-1">
      {people.map((person) => {
        const active = person.key === selection;
        return (
          <Link
            key={person.key}
            href={person.key === "all" ? path : `${path}?for=${person.key}`}
            aria-current={active ? "page" : undefined}
            className={pill(active)}
            data-person={person.key}
          >
            {person.key === "all" ? (
              <span className={`inline-flex size-7 items-center justify-center rounded-full ${active ? "bg-white/20" : "bg-primary-50 text-primary-700"}`}>
                <Users aria-hidden className="size-4" />
              </span>
            ) : (
              <InitialsAvatar name={person.name} size="sm" />
            )}
            <span className="whitespace-nowrap">
              {person.name}
              {person.detail && (
                <span className={`ms-1.5 text-xs font-normal ${active ? "text-text-on-primary/80" : "text-text-muted"}`}>{person.detail}</span>
              )}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
