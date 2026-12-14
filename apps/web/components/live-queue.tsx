"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

/**
 * Reloads the page when a signal arrives on this private channel (the
 * queue, 0038, or one person's record, 0051). The signal carries no data:
 * router.refresh() re-runs the page, which reads from the API as before.
 * catchUp also reloads when the tab comes back into view, in case it missed
 * a signal; off where each reload is an audited look at a record. Renders
 * nothing.
 */
export function LiveRefresh({ topic, catchUp = true }: { topic: string; catchUp?: boolean }) {
    const router = useRouter();

    useEffect(() => {
        const supabase = createClient();
        let channel: RealtimeChannel | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let joinedBefore = false;
        let stopped = false;

        // One refresh for a burst of changes (e.g. check-in plus vitals).
        const refreshSoon = () => {
            clearTimeout(timer);
            timer = setTimeout(() => router.refresh(), 400);
        };

        (async () => {
            await supabase.realtime.setAuth(); // private channel: send the signed-in user's token
            if (stopped) return;
            channel = supabase
                .channel(topic, { config: { private: true } })
                .on("broadcast", { event: "changed" }, refreshSoon)
                .subscribe((status) => {
                    // After a dropped connection, catch up on anything missed.
                    if (status === "SUBSCRIBED") {
                        if (joinedBefore) refreshSoon();
                        joinedBefore = true;
                    }
                });
        })();

        // A tab that was in the background may have missed messages.
        const onVisible = () => {
            if (document.visibilityState === "visible") refreshSoon();
        };
        if (catchUp) {
            document.addEventListener("visibilitychange", onVisible);
        }

        return () => {
            stopped = true;
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
            if (channel) void supabase.removeChannel(channel);
        };
    }, [topic, catchUp, router]);

    return null;
}

/** Reloads the queue when it changes at this branch. */
export function LiveQueue({ branchId }: { branchId: string }) {
    return <LiveRefresh topic={`queue:${branchId}`} />;
}
