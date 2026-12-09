import type { Metadata } from "next";
import { getWaitingRoom } from "@/lib/api/waiting-room";
import { tvLanguage } from "@/lib/tv-language";
import { WaitingRoomTv } from "@/components/tv/waiting-room-tv";
import en from "@/i18n/messages/en.json";
import ur from "@/i18n/messages/ur.json";

// The link is the key: keep it out of search engines and Referer headers.
export const metadata: Metadata = {
  title: "Waiting room · CareConnect",
  description: null,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * The waiting-room TV, opened from a private link (Today → Waiting-room TV)
 * with no sign-in. Its language comes from the link, not the NEXT_LOCALE
 * cookie, so both languages' labels are sent.
 */
export default async function WaitingRoomTvPage(props: PageProps<"/[locale]/tv/[key]">) {
  const [{ key }, { lang }] = await Promise.all([props.params, props.searchParams]);
  // If the API is down, the TV still opens and keeps trying by itself.
  const initial = await getWaitingRoom(key).catch(() => null);
  return (
    <WaitingRoomTv
      tvKey={key}
      initial={initial}
      initialLanguage={tvLanguage(lang)}
      messages={{ en: en.waitingRoom, ur: ur.waitingRoom }}
    />
  );
}
