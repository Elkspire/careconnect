"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";

/**
 * Reloads the queue when it changes at this branch. The signal carries no
 * data: router.refresh() re-runs the page, which reads the queue from the
 * API as before. Renders nothing.
 */
export function LiveQueue({ branchId }: { branchId: string }) {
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
                .channel(`queue:${branchId}`, { config: { private: true } })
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
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            stopped = true;
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
            if (channel) void supabase.removeChannel(channel);
        };
    }, [branchId, router]);

    return null;
}
