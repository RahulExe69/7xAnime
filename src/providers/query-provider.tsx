"use client";

import React, { ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "react-query";
import { hydrateHomeQueryCache, subscribeHomeQueryCache } from "@/lib/home-cache";

type Props = {
  children: ReactNode;
};

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const QueryProvider = (props: Props) => {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            staleTime: 1000 * 60 * 5,
            cacheTime: 1000 * 60 * 30,
          },
        },
      }),
  );

  useIsomorphicLayoutEffect(() => {
    hydrateHomeQueryCache(queryClient);
  }, [queryClient]);

  useEffect(() => {
    const unsubscribe = subscribeHomeQueryCache(queryClient);
    if (typeof window !== "undefined" && window.localStorage) {
      if (!localStorage.getItem("kitsune_v3_migrated")) {
        console.log("Migration: Clearing legacy local storage watched records.");
        localStorage.removeItem("watched");
        localStorage.removeItem("serverPreference");
        localStorage.setItem("kitsune_v3_migrated", "true");
      }
    }
    return unsubscribe;
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
};

export default QueryProvider;
