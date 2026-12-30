import type { QueryClient, QueryKey } from "react-query";
import { GET_SPOTLIGHT_ANIME } from "@/query/get-spotlight-anime";
import { GET_RECENT_ANIME } from "@/query/get-recent-anime";
import { GET_TRENDING_ANIME } from "@/query/get-trending-anime";
import { GET_POPULAR_ANIME } from "@/query/get-popular-anime";
import { GET_UPCOMING_ANIME } from "@/query/get-upcoming-anime";
import { GET_FILTERED_ANIME } from "@/query/get-filtered-anime";

const CACHE_KEY = "7xanime:home-query-cache:v1";
const MAX_AGE_MS = 1000 * 60 * 60 * 24 * 3; // 3 days stale-while-revalidate window
const MAX_PERSISTED_QUERIES = 10;

const CACHEABLE_ROOTS = new Set<string>([
  GET_SPOTLIGHT_ANIME,
  GET_RECENT_ANIME,
  GET_TRENDING_ANIME,
  GET_POPULAR_ANIME,
  GET_UPCOMING_ANIME,
  GET_FILTERED_ANIME,
]);

type CachedQueryEntry = {
  queryKey: QueryKey;
  data: unknown;
  updatedAt: number;
};

type CachePayload = Record<string, CachedQueryEntry>;

const isCacheableKey = (queryKey: QueryKey): boolean => {
  const root = Array.isArray(queryKey) ? queryKey[0] : queryKey;
  return typeof root === "string" && CACHEABLE_ROOTS.has(root);
};

const serializeKey = (queryKey: QueryKey): string => JSON.stringify(queryKey);

const readCache = (): CachePayload => {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as CachePayload;
  } catch {
    return {};
  }
};

const writeCache = (payload: CachePayload): void => {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(payload)
      .sort(([, a], [, b]) => (b?.updatedAt || 0) - (a?.updatedAt || 0))
      .slice(0, MAX_PERSISTED_QUERIES);
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota / privacy-mode errors.
  }
};

const trimHomePayload = (data: unknown): unknown => {
  if (Array.isArray(data)) return data.slice(0, 12);
  if (data && typeof data === "object" && "results" in data) {
    const record = data as { results?: unknown };
    if (Array.isArray(record.results)) {
      return { ...data, results: record.results.slice(0, 18) };
    }
  }
  return data;
};

/** Restore cached Home feed payloads before first paint so reopens don't stall on skeletons. */
export function hydrateHomeQueryCache(queryClient: QueryClient): void {
  const cache = readCache();
  const now = Date.now();
  let pruned = false;

  for (const [id, entry] of Object.entries(cache)) {
    if (
      !entry ||
      !isCacheableKey(entry.queryKey) ||
      typeof entry.updatedAt !== "number" ||
      now - entry.updatedAt > MAX_AGE_MS ||
      entry.data === undefined
    ) {
      delete cache[id];
      pruned = true;
      continue;
    }
    const existing = queryClient.getQueryState(entry.queryKey);
    if (!existing?.data) {
      queryClient.setQueryData(entry.queryKey, entry.data, { updatedAt: entry.updatedAt });
    }
  }

  if (pruned) writeCache(cache);
}

/** Persist fresh Home feed responses for instant cold-open display. */
export function subscribeHomeQueryCache(queryClient: QueryClient): () => void {
  let pendingTimer: number | null = null;
  let workingCache: CachePayload | null = null;

  const flush = () => {
    pendingTimer = null;
    if (!workingCache) return;
    writeCache(workingCache);
    workingCache = null;
  };

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const query = event?.query;
    if (!query || query.state.status !== "success") return;
    if (!isCacheableKey(query.queryKey)) return;
    const data = query.state.data;
    if (Array.isArray(data) && data.length === 0) return;
    if (
      data &&
      typeof data === "object" &&
      "results" in data &&
      Array.isArray((data as { results?: unknown }).results) &&
      ((data as { results: unknown[] }).results.length === 0)
    ) {
      return;
    }

    if (!workingCache) workingCache = readCache();
    workingCache[serializeKey(query.queryKey)] = {
      queryKey: query.queryKey,
      data: trimHomePayload(data),
      updatedAt: query.state.dataUpdatedAt || Date.now(),
    };
    if (pendingTimer === null && typeof window !== "undefined") {
      pendingTimer = window.setTimeout(flush, 300);
    }
  });

  return () => {
    unsubscribe();
    if (pendingTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(pendingTimer);
      flush();
    }
  };
}
