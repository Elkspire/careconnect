import { MessageSquarePlus, Search } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { NewChatForm } from "@/components/chat/new-chat-form";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { getChatContacts } from "@/lib/api/chat";

/**
 * Writing to a clinic: about yourself or a family member on your account,
 * to a clinic (or one of its doctors) you've had a visit with.
 */
export default async function NewMessagePage() {
  const [t, tPatient, contacts] = await Promise.all([
    getTranslations("chat"),
    getTranslations("patient"),
    getChatContacts(),
  ]);
  const people = contacts.people.map((p) => ({
    value: p.familyMemberId ?? "",
    label: p.familyMemberId
      ? `${p.name} (${tPatient(`relationship.${p.relationship}` as "relationship.son")})`
      : t("me", { name: p.name }),
  }));
  const to = contacts.clinics.flatMap((c) => [
    { value: `${c.clinicId}:`, label: t("toClinic", { clinic: c.clinicName, area: c.area }) },
    ...c.doctors.map((d) => ({ value: `${c.clinicId}:${d.practitionerId}`, label: t("toDoctor", { doctor: d.name, clinic: c.clinicName }) })),
  ]);

  return (
    <div className="max-w-2xl">
      <PageHeader icon={MessageSquarePlus} title={t("newConversation")} description={t("newIntro")} />
      {to.length === 0 ? (
        <EmptyState
          icon={MessageSquarePlus}
          title={t("noClinicsTitle")}
          description={t("noClinicsBody")}
          action={
            <Link
              href="/directory"
              className="tap-target inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-primary-800"
            >
              <Search aria-hidden className="size-4" />
              {tPatient("findDoctor")}
            </Link>
          }
        />
      ) : (
        <Card padding="lg">
          <NewChatForm people={people} to={to} />
        </Card>
      )}
    </div>
  );
}
