"use client";

import { useEffect, type ReactNode } from "react";
import { SWRConfig, useSWRConfig } from "swr";
import { fetcher } from "@/lib/client/api";
import { getRecorderClient } from "@/lib/recorder/client";

/** Refreshes every list on screen when the server finishes working on a recording. */
function RecorderBridge() {
  const { mutate } = useSWRConfig();
  useEffect(() => {
    // The sign-in pages must not start syncing or call signed-in routes.
    if (window.location.pathname.startsWith("/sign-") || window.location.pathname === "/privacy") return;
    const client = getRecorderClient();
    void client.startup();
    return client.onProgress(() => {
      void mutate((key) => typeof key === "string" && key.startsWith("/api/"));
    });
  }, [mutate]);
  return null;
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ fetcher, revalidateOnFocus: true, shouldRetryOnError: false, dedupingInterval: 1500 }}>
      <RecorderBridge />
      {children}
    </SWRConfig>
  );
}
