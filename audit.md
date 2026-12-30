# 7xAnime — Complete Application Audit & Technical Health Assessment

**Audit Date:** December 30, 2026  
**Repository:** `RahulExe69/7xAnime` (`master` @ `7272502`)  
**Phase:** Audit Only (no application source files modified)  
**Primary Deliverable:** `/audit.md`

---

## Findings Summary Table

| Severity | Count | Primary Affected Areas |
| :--- | :---: | :--- |
| **CRITICAL** | 4 | PocketBase access control (`docs/pb.json`), PocketBase filter injection (`src/app/profile/page.tsx`, `src/hooks/use-get-bookmark.tsx`, `src/hooks/use-comments.ts`), unsanitized HTML parsing / XSS (`src/app/anime/page.tsx`, `src/app/anime/watch/video-player-section.tsx`, `src/app/anime/watch/layout.tsx`), and ArtPlayer subtitle XSS (`src/components/video-player.tsx`) |
| **HIGH** | 8 | Bookmark ownership query bug, broken Profile route links, status enum mismatch (`plan to watch` vs `plan_to_watch`), dead `watch/layout.tsx`, infinite loading on anime details error, unguarded `JSON.parse`/`expand` crash paths, proxy route bugs & open CORS, missing `sandbox` on Android embed iframes |
| **MEDIUM** | 12 | `next`/`eslint-config-next` major version mismatch, legacy `react-query` v3, uncontrolled signup inputs & missing `<form>` wrappers, silent error swallowing, swallowed `createOrUpdateBookMark` errors, missing error states in Search/Overlay, giant monolithic player components (`2,245` + `1,307` lines), excessive `postMessage` & missing origin check in `handleIframeMessage`, theme palette drift, `new Date` crash risk in comments, AniList sequential import storm, `.env` tracked in Git |
| **LOW** | 9 | Dead/unused components & dependencies (`lucide`, `pino`, `anime-heatmap.tsx`, etc.), JSX falsy-zero rendering bug (`totalPages`), hidden mobile trailer button, empty `Season` field on details page, duplicate star scores in search cards, banner `<Image>` dimensions, uncleaned listeners/timers, inconsistent tab typography, `kitsune_v3_migrated` legacy artifact |
| **INFO** | 4 | Unconditional Google Analytics loading, unauthenticated GitHub API update checks, `UpdateBridge.java` lacks SHA-256 verification, static-export route backup strategy |

> **Legend:** All findings below are explicitly tagged as **CONFIRMED** (directly verified in repository code/config), **SUSPECTED** (risk inferred from code structure that requires runtime verification), or **UNVERIFIED** (could not be executed due to environment limitations).

---

## 1. Executive Summary

7xAnime is an ambitious, dual-target anime streaming application built with **Next.js 15 (App Router)**, **React 18**, **Tailwind CSS**, **PocketBase**, **Capacitor 8 (Android)**, and an **embedded Chaquopy Python local backend** (`local_api.py` + Kuhi catalogue infrastructure). It supports both a self-hosted web/PWA mode (Docker Compose with `web`, `api`, `pocketbase`, and `proxy`) and a standalone guest-mode Android APK with loopback API routing, native fullscreen/PiP, force-update checks, and multi-provider embed playback.

While the application has strong engineering intent in areas like SSRF protection in `/api/proxy`, host-allowlisted APK updates in `UpdateBridge.java`, and careful Android lifecycle/session-preservation comments in the watch player, **the codebase currently suffers from significant security flaws, real runtime crash bugs, broken navigation/data consistency between pages, and severe architectural concentration** in the player subsystem.

Most of the "buggy and inconsistent" feel reported by users traces directly to:
1. **Data-layer mismatches & silent failures** (`createOrUpdateBookMark` querying without `user` filter and swallowing errors; `plan to watch` vs `plan_to_watch` status mismatch causing imported/watchlisted anime to disappear from Profile tabs).
2. **Broken/dead routes & unguarded crashes** (`/anime/<id>` 404 link in Profile, unguarded `JSON.parse(localStorage.getItem("watched"))`, missing optional chaining on `bookmarks?.[0].expand.watchHistory`, infinite loading spinner when anime details fail).
3. **Oversized, fragile player architecture** (`video-player-section.tsx` at **2,245 lines** and `player-viewport.tsx` at **1,307 lines**, while `watch/layout.tsx` at **235 lines** is completely dead/unrendered under `PersistentWatchExperience`).
4. **Serious PocketBase & XSS security exposure** (any authenticated user can edit/delete *any* other user's comments or watch history in `docs/pb.json`; unsanitized HTML parsing and subtitle rendering).

---

## 2. Overall Application Health

| Dimension | Rating | Summary |
| :--- | :---: | :--- |
| **Security** | 🔴 Poor | Overly permissive PocketBase write rules, raw filter interpolation, unsanitized HTML/VTT rendering, `.env` committed to Git. |
| **Stability / Bugs** | 🟠 Weak | Multiple confirmed crash paths, infinite loading state, broken route links, status enum mismatch, silent error swallowing. |
| **Architecture & Maintainability** | 🟠 Weak | Player code concentrated in two 1,300–2,245 line client components; dead `watch/layout.tsx` and unused sections remain in repo. |
| **UI/UX Consistency** | 🟡 Fair | Strong Sakura Chrome visual identity on core screens, but older blue-slate/purple-dark styles (`#0f172a`, `#101018`) and leftover light-mode classes persist on Watch/Comments/SearchOverlay. |
| **Performance** | 🟡 Fair | Good use of `dynamic()`, `DeferredAnimeShelf`, and streaming proxy body; hurt by sequential AniList imports, redundant `activity-progression` refetches, `staleTime: 0` comments queries, and bloated player bundles. |
| **Tooling & Testing** | 🟠 Weak | Major ESLint/Next version mismatch, strict TS/ESLint rules disabled, no frontend unit/E2E tests in `package.json`, backend test script requires `httpx2` which wasn't installed in this environment. |

---

## 3. Project Architecture Overview

```mermaid
flowchart TB
  subgraph Client["Next.js 15 App Router / Capacitor WebView"]
    Layout["src/app/layout.tsx<br/>NavBar + ForceUpdateGate + NativeBackHandler"]
    PWE["PersistentWatchExperience<br/>(keeps player alive across routes)"]
    Pages["Pages: /, /search, /anime, /library, /profile, /settings"]
    Player["VideoPlayerSection (2,245 LOC)<br/>+ PlayerViewport (1,307 LOC)<br/>+ VideoPlayer (ArtPlayer + HLS.js)"]
    State["Zustand (auth-store, anime-store)<br/>+ React Query v3"]
  end

  subgraph WebBackend["Web Self-Hosted Stack (docker-compose.yml)"]
    Proxy["/api/proxy (Next.js) or<br/>dovakiin0/proxy-m3u8 :4040"]
    Miruro["miruro-api :8000"]
    PB["PocketBase :8090<br/>(users, bookmarks, watched, comments)"]
  end

  subgraph AndroidBackend["Android Standalone APK (local_backend=1)"]
    Cap["LocalAnimeBackendPlugin.java<br/>+ UpdateBridge.java"]
    PyAPI["local_api.py (FastAPI on 127.0.0.1:8000)<br/>Kuhi catalogue + 4 manual embed adapters"]
  end

  Layout --> PWE
  PWE --> Pages
  PWE --> Player
  Pages --> State
  Player --> State
  State --> Miruro
  State --> PB
  Player --> Proxy
  Cap --> PyAPI
  State -. "Android APK" .-> PyAPI
```

### Key Architectural Observations
- **Persistent Player Pattern:** `src/components/persistent-watch-experience.tsx` intentionally replaces `{children}` with `null` when on `/anime/watch` and mounts `<VideoPlayerSection />` outside route children so the player survives navigation as a mini-player.
- **Side Effect:** Because `{!isWatchRoute ? children : null}` hides the route tree on `/anime/watch`, `src/app/anime/watch/layout.tsx` (235 lines) is **never rendered** when visiting `/anime/watch`.
- **Dual Runtime Modes:** Controlled by `NEXT_PUBLIC_LOCAL_BACKEND === "1"` (`src/lib/api.ts`) and `NEXT_STATIC_EXPORT === "1"` (`next.config.mjs`). On Android static export builds, `.github/scripts/build-7xanime-web.sh` temporarily moves `src/app/api/proxy` and `src/app/api/health` out of the tree before running `npm run build`, then restores them on exit.

---

## 4. Technology Stack

Discovered directly from `package.json`, `next.config.mjs`, `docker-compose.yml`, `capacitor.config.ts`, `android-local-backend/`, and `pocketbase/`:

- **Frontend Framework:** Next.js `15.5.21` (App Router, `standalone` or static `export`), React `^18.3.0`, TypeScript `^5` (`strict: true`).
- **Styling & UI:** Tailwind CSS `^3.4.1`, `tailwindcss-animate`, Radix UI primitives, `class-variance-authority`, `clsx`, `tailwind-merge`, `framer-motion`, `embla-carousel-react`, `lucide-react` (plus unused `lucide`), `sonner`, `next-themes`, `react-calendar-heatmap`, `react-tooltip`.
- **Media Playback:** `artplayer` `^5.3.0`, `artplayer-plugin-ambilight`, `artplayer-plugin-hls-control`, `hls.js` `^1.5.20`, cross-origin provider iframes (`MegaPlay`, `AniXo`, `Megavid`, `CinexStream`, `SupaPlay`).
- **Data Fetching & State:** `react-query` `^3.39.3` (legacy v3), `axios` `^1.7.7`, `zustand` `^5.0.3`, `pocketbase` `^0.25.2`.
- **Mobile / Native:** Capacitor `8.5.2` (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli`), `@capacitor/app` `8.0.0`, Java Capacitor plugins (`LocalAnimeBackendPlugin`, `PlayerFullscreenPlugin`, `UpdateBridge`, WebView adblock/navigation clients).
- **On-Device Backend (Android):** Python (`FastAPI`, `uvicorn`, `httpx`) running via Chaquopy on `127.0.0.1:8000` with token authentication (`X-7xAnime-Token`).
- **Self-Hosted Backend (Docker):** `miruro-api` (port 8000), `pocketbase` (port 8090, schema in `docs/pb.json`, init script in `pocketbase/init-collections.py`), `dovakiin0/proxy-m3u8:latest` (port 4040).
- **PWA & Analytics:** `next-pwa` `^5.6.0` (disabled in dev and static export), Google Analytics (`gtag.js`).
- **CI/CD:** GitHub Actions (`.github/workflows/7xanime-build.yml`, `.github/workflows/7xanime-release.yml`).

---

## 5. Critical Findings

### CRIT-01 — Broken Ownership Authorization on PocketBase `comments` and `watched` Collections (**CONFIRMED**)
- **Affected Files:** [`docs/pb.json`](file:///home/antigravity/RahulExe69/7xAnime/docs/pb.json) (`comments` and `watched` collection rules)
- **Description:** The imported PocketBase schema defines:
  - `comments`: `createRule: '@request.auth.id != ""'`, `updateRule: '@request.auth.id != ""'`, `deleteRule: '@request.auth.id != ""'`
  - `watched`: `listRule: ''`, `viewRule: ''`, `createRule: '@request.auth.id != ""'`, `updateRule: '@request.auth.id != ""'`, `deleteRule: '@request.auth.id != ""'`
  - `users`: `listRule: ''`, `viewRule: ''`
  - `bookmarks`: `listRule: ''`, `viewRule: ''`
- **Why It Is a Problem:** Any signed-in user can **modify or delete any other user's comments and watch-history records**, or create comments impersonating another `user` ID. Anyone (even unauthenticated) can enumerate `users`, `bookmarks`, and `watched`.
- **Evidence:** Directly verified via JSON inspection of `docs/pb.json`. Compare with `bookmarks`, which correctly enforces `user.id = @request.auth.id` on create/update/delete.
- **Recommended Solution:** Enforce ownership checks on `comments` (`createRule: "@request.auth.id != '' && user = @request.auth.id"`, `updateRule`/`deleteRule`: `user = @request.auth.id`) and `watched` (link to owner or enforce relation ownership). Restrict `users.listRule` / `bookmarks.listRule` if privacy is desired.
- **Potential Impact:** Complete loss of data integrity for community comments and user watch progress; user/watchlist enumeration.

### CRIT-02 — PocketBase Filter Injection Across Profile, Bookmarks, and Comments (**CONFIRMED**)
- **Affected Files:**
  - [`src/app/profile/page.tsx:44`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/page.tsx#L44)
  - [`src/hooks/use-get-bookmark.tsx:55-65`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-get-bookmark.tsx#L55-L65), [`src/hooks/use-get-bookmark.tsx:106`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-get-bookmark.tsx#L106)
  - [`src/hooks/use-comments.ts:28`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-comments.ts#L28), [`src/hooks/use-comments.ts:67`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-comments.ts#L67)
  - [`src/app/profile/components/anime-heatmap.tsx:42, 74-76`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/anime-heatmap.tsx#L42)
  - [`src/app/profile/components/activity-progression.tsx:98`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/activity-progression.tsx#L98)
- **Description:** Unsanitized URL query params and dynamic values are interpolated directly into PocketBase filter expressions (e.g. `` `username = "${username}"` `` and `` `animeId='${animeID}'` ``).
- **Why It Is a Problem:** An attacker can inject quotes and filter operators (`||`, `&&`, `!=`) into `?username=` or `?anime=` to alter query semantics or enumerate records.
- **Evidence:** `src/app/profile/page.tsx:44` passes `searchParams.get("username")` directly into `getFirstListItem`.
- **Recommended Solution:** Replace all string-interpolated filters with `pb.filter("username = {:username}", { username })` (built into PocketBase JS SDK).
- **Potential Impact:** Arbitrary filter logic manipulation against PocketBase APIs.

### CRIT-03 — Unsanitized Third-Party HTML Rendering (`html-react-parser`) / Stored-DOM XSS Risk (**CONFIRMED**)
- **Affected Files:**
  - [`src/app/anime/page.tsx:226`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L226)
  - [`src/app/anime/watch/video-player-section.tsx:1901`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/video-player-section.tsx#L1901)
  - [`src/app/anime/watch/layout.tsx:209`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/layout.tsx#L209)
- **Description:** Upstream API anime descriptions are passed directly to `html-react-parser`'s `parse()` with no HTML sanitization.
- **Why It Is a Problem:** If an upstream API or compromised metadata source returns `<img src=x onerror=...>` or `<script>` / malicious links, `html-react-parser` turns them into live React elements with executable attributes. In `watch/layout.tsx:209`, it also renders block HTML inside `<p>` without a fallback if `description` is `undefined`.
- **Recommended Solution:** Sanitize with `DOMPurify` (strict allowlist of `b`, `i`, `em`, `strong`, `br`, `p`) before calling `parse()`, or strip HTML tags and render plain text.
- **Potential Impact:** XSS execution in web browser and Capacitor Android WebView (where JS bridges like `LocalAnimeBackend` / `UpdateBridge` exist).

### CRIT-04 — ArtPlayer Subtitle HTML Escaping Disabled (`escape: false`) (**CONFIRMED**)
- **Affected File:** [`src/components/video-player.tsx:393`](file:///home/antigravity/RahulExe69/7xAnime/src/components/video-player.tsx#L393)
- **Description:** `subtitleConfig` explicitly sets `escape: false` on VTT subtitles loaded from third-party anime providers.
- **Why It Is a Problem:** Untrusted subtitle files containing HTML/event handlers (e.g. `<img src=x onerror=...>`) can execute JavaScript inside the app origin / Android WebView.
- **Recommended Solution:** Set `escape: true` (or sanitize subtitle cue text if basic italics/bold styling is required).
- **Potential Impact:** XSS via malicious subtitle track from third-party streaming providers.

---

## 6. High-Priority Findings

### HIGH-01 — `createOrUpdateBookMark` Omits `user` Filter and Swallows Errors (**CONFIRMED**)
- **Affected File:** [`src/hooks/use-get-bookmark.tsx:105-108, 156-159`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-get-bookmark.tsx#L105-L159)
- **Description:** Queries `filter: "animeId='${animeID}'"` **without** `user='${auth.id}'`, then attempts to update `res.items[0].id`. On failure, `catch` logs and returns `null` instead of rethrowing.
- **Why It Is a Problem:** Because `bookmarks.listRule` is public (`''`), the query returns *another user's* bookmark for any anime they already saved. PocketBase then rejects the update (`403`/`404`), and because the error is swallowed, callers (`src/app/anime/page.tsx:104-108`) never roll back optimistic UI state or show the error toast!
- **Recommended Solution:** Filter by both `user` and `animeId` using `pb.filter(...)`, and throw/return explicit error status so callers roll back optimistic state.
- **Potential Impact:** Bookmarks silently fail to save or update for popular anime in multi-user PocketBase deployments.

### HIGH-02 — Broken Profile Route Links Causing 404s (**CONFIRMED**)
- **Affected File:** [`src/app/profile/components/anime-lists.tsx:64`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/anime-lists.tsx#L64)
- **Description:** Generates `` `${ROUTES.ANIME_DETAILS}/${bookmark.animeId}` `` (`/anime/<id>`). However, `src/app/anime/page.tsx` reads `?id=...` via `searchParams.get("id")` — there is no dynamic `/anime/[id]` route.
- **Recommended Solution:** Use `ROUTES.animeDetails(bookmark.animeId)` (`/anime?id=<id>`).
- **Potential Impact:** Every bookmarked anime with no watch history on the Profile page leads to a 404 page.

### HIGH-03 — Watchlist Status Value Mismatch Across Pages (**CONFIRMED**)
- **Affected Files:**
  - Spaces: [`src/app/anime/page.tsx:44, 59`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L44) (`"plan to watch"`, `"on hold"`) and [`src/app/profile/page.tsx:205, 208`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/page.tsx#L205)
  - Underscores: [`src/app/profile/components/anilist-import.tsx:61, 65`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/anilist-import.tsx#L61) (`"on_hold"`, `"plan_to_watch"`) and [`src/app/anime/watch/layout.tsx:104, 109`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/layout.tsx#L104)
- **Why It Is a Problem:** `/library` normalizes spaces/hyphens to underscores, hiding the bug there, but `/profile` queries PocketBase with exact space-separated strings. Any anime imported from AniList as `PAUSED` or `PLANNING` **never appears** in the Profile page's "On hold" or "Plan to watch" tabs.
- **Recommended Solution:** Define one shared status enum/constant used everywhere and normalize legacy records.

### HIGH-04 — Dead `watch/layout.tsx` Never Mounted on `/anime/watch` (**CONFIRMED**)
- **Affected Files:** [`src/components/persistent-watch-experience.tsx:98-100`](file:///home/antigravity/RahulExe69/7xAnime/src/components/persistent-watch-experience.tsx#L98-L100), [`src/app/anime/watch/layout.tsx`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/layout.tsx)
- **Description:** `PersistentWatchExperience` renders `{!isWatchRoute ? children : null}`. Consequently, `src/app/anime/watch/layout.tsx` (235 lines, containing `EpisodePlaylist`, `CommentsSection`, `Also Watch`, `Recommended`, and empty-`animeId` redirect) is bypassed completely on `/anime/watch`.
- **Why It Is a Problem:** Confusing dead code that duplicates features inside `VideoPlayerSection` and causes contributors to patch the wrong file.
- **Recommended Solution:** Either remove `src/app/anime/watch/layout.tsx` (moving any still-needed functionality into `VideoPlayerSection`) or redesign the persistent-player boundary cleanly.

### HIGH-05 — Infinite Loading State on Anime Details API Failure (**CONFIRMED**)
- **Affected File:** [`src/app/anime/page.tsx:74, 111-112`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L74)
- **Description:** `useGetAnimeDetails` does not destructure `isError` / `error`. Line 111 renders `isLoading || !anime ? <Loading /> : (...)`.
- **Why It Is a Problem:** If the API returns 404, times out, or is unreachable, the user is stuck on the loading spinner forever with no retry or back button.
- **Recommended Solution:** Handle `isError || (!isLoading && !anime)` with a clear error/not-found state and retry button.

### HIGH-06 — Unguarded Runtime Crash Paths (`JSON.parse`, `.expand`, `totalEpisodes!`) (**CONFIRMED**)
- **Affected Files:**
  - [`src/hooks/use-is-anime-watched.ts:25-26, 34`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-is-anime-watched.ts#L25-L34) — `JSON.parse(localStorage.getItem("watched") as string)` has **no `try/catch`**; `watchedAnime.anime.id` lacks optional chaining.
  - [`src/components/episode-playlist.tsx:216`](file:///home/antigravity/RahulExe69/7xAnime/src/components/episode-playlist.tsx#L216) — `bookmarks?.[0].expand.watchHistory` crashes if `expand` is undefined.
  - [`src/components/episode-playlist.tsx:42`](file:///home/antigravity/RahulExe69/7xAnime/src/components/episode-playlist.tsx#L42) — `Math.min(50, episodes?.totalEpisodes!)` yields `"1 - NaN"` when `totalEpisodes` is missing.
  - [`src/app/profile/components/anime-lists.tsx:56-59`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/anime-lists.tsx#L56-L59) — `bookmark.expand.watchHistory` lacks optional chaining AND `.sort(...)` mutates React Query cache in place.
- **Recommended Solution:** Wrap `localStorage` JSON parsing in `try/catch`, use optional chaining (`?.expand?.watchHistory`), copy arrays before `.sort()`, and guard `totalEpisodes`.

### HIGH-07 — `/api/proxy` Route Logic Bugs & Open Proxy Abuse Surface (**CONFIRMED**)
- **Affected File:** [`src/app/api/proxy/route.ts:242, 252, 281, 294, 324`](file:///home/antigravity/RahulExe69/7xAnime/src/app/api/proxy/route.ts#L242)
- **Description:**
  1. Line 242: `if (manifestText.includes("#EXTM3U") || isM3u8Candidate)` is tautological (already inside `if (isM3u8Candidate)`), so HTML error pages served from `.m3u8` URLs get rewritten line-by-line as playlists.
  2. Line 252: `new URL(uriStr, finalUrl)` in `#EXT-X-KEY` / `#EXT-X-MAP` rewriting is not wrapped in `try/catch` (unlike line 264) — malformed URIs cause 502 crashes.
  3. Line 281/294/324: `Access-Control-Allow-Origin: *` exposes an unauthenticated open proxy for any public HTTP(S) host (bandwidth/abuse risk).
  4. Line 82 vs 102: DNS rebinding TOCTOU window between `dns.lookup` validation and `fetch()`.
- **Recommended Solution:** Check `manifestText.trimStart().startsWith("#EXTM3U")`, wrap `new URL` in `try/catch`, restrict CORS `ACAO` to configured app origins, and consider rate-limiting / host allowlisting on public deployments.

### HIGH-08 — Missing `sandbox` Attribute on Third-Party Embed Iframes on Android (**CONFIRMED**)
- **Affected File:** [`src/app/anime/watch/video-player-section.tsx:2140, 2168`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/video-player-section.tsx#L2140)
- **Description:** `sandbox={isLocalBackendEnabled() ? undefined : "allow-scripts allow-same-origin allow-forms allow-presentation"}` removes iframe sandboxing entirely on Android local-backend builds.
- **Why It Is a Problem:** Even with native WebView adblock/popup filtering, un-sandboxed third-party embed providers have broader navigation and execution privileges inside the WebView.
- **Recommended Solution:** Evaluate keeping a minimal `sandbox` on Android providers that function under it, and keep strict native navigation filtering as defense-in-depth.

---

## 7. Medium-Priority Findings

| ID | File & Line | Summary | Type |
| :--- | :--- | :--- | :--- |
| **MED-01** | [`package.json:42, 66`](file:///home/antigravity/RahulExe69/7xAnime/package.json#L42) | `next` is `15.5.21` while `eslint-config-next` is `14.2.14` (major mismatch). `.eslintrc.json` also disables `no-explicit-any`, `exhaustive-deps`, and `no-non-null-asserted-optional-chain`. | CONFIRMED |
| **MED-02** | [`package.json:50`](file:///home/antigravity/RahulExe69/7xAnime/package.json#L50) | Uses legacy `react-query` `^3.39.3` (maintenance mode; superseded by `@tanstack/react-query` v5). | CONFIRMED |
| **MED-03** | [`src/components/login-popover-button.tsx:218-327`](file:///home/antigravity/RahulExe69/7xAnime/src/components/login-popover-button.tsx#L218-L327) | Signup inputs are uncontrolled (no `value` prop so `clearForm()` fails visually), no `<form>` wrapper (`Enter` key & `required` attribute do nothing), no loading/disabled button state (double-submit risk), no client-side password-match check, and Google OAuth catch always blames PocketBase config. | CONFIRMED |
| **MED-04** | [`src/app/anime/watch/video-player-section.tsx`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/video-player-section.tsx) & [`src/components/player-viewport.tsx`](file:///home/antigravity/RahulExe69/7xAnime/src/components/player-viewport.tsx) | Extreme complexity: **2,245 LOC** and **1,307 LOC** in single client components using extensive imperative DOM mutation, `MutationObserver`, and overlapping `window.setTimeout` timers. | CONFIRMED |
| **MED-05** | [`src/app/anime/watch/video-player-section.tsx:987-990`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/watch/video-player-section.tsx#L987-L990) | `handleIframeMessage` checks `event.source` but omits `event.origin` verification (unlike `handleEmbedMessage` at line 1406). | CONFIRMED |
| **MED-06** | [`src/app/search/search-results.tsx:90`](file:///home/antigravity/RahulExe69/7xAnime/src/app/search/search-results.tsx#L90) & [`src/components/search-overlay.tsx:20`](file:///home/antigravity/RahulExe69/7xAnime/src/components/search-overlay.tsx#L20) | Both ignore `isError` from React Query — failed searches appear as empty/silent or "No matches found". | CONFIRMED |
| **MED-07** | [`src/hooks/use-comments.ts:107-115, 125-126, 144-151`](file:///home/antigravity/RahulExe69/7xAnime/src/hooks/use-comments.ts#L107-L151) | Swallows backend errors (returning empty lists), and sets `staleTime: 0, refetchOnWindowFocus: true`, causing unnecessary refetches on every tab switch. | CONFIRMED |
| **MED-08** | [`src/app/profile/components/anilist-import.tsx:83-111`](file:///home/antigravity/RahulExe69/7xAnime/src/app/profile/components/anilist-import.tsx#L83-L111) | Sequential `await createOrUpdateBookMark()` loop triggers 2+ HTTP requests + query invalidation per anime (600+ requests for 300 entries), and increments `importedCount` even when `createOrUpdateBookMark` returns `null` (failed). | CONFIRMED |
| **MED-09** | [`src/components/comments/comments-section.tsx:164`](file:///home/antigravity/RahulExe69/7xAnime/src/components/comments/comments-section.tsx#L164) | `formatDistanceToNow(new Date(comment.created))` throws `RangeError: Invalid time value` and crashes the comments UI if a timestamp is malformed. | CONFIRMED |
| **MED-10** | [`src/components/comments/comments-section.tsx:81`](file:///home/antigravity/RahulExe69/7xAnime/src/components/comments/comments-section.tsx#L81), [`src/components/episode-playlist.tsx:183`](file:///home/antigravity/RahulExe69/7xAnime/src/components/episode-playlist.tsx#L183), [`src/components/search-overlay.tsx:84-97`](file:///home/antigravity/RahulExe69/7xAnime/src/components/search-overlay.tsx#L84-L97) | Visual theme drift: blue-slate (`#0f172a`), purple-dark (`#101018`), and leftover light-mode classes (`bg-white`, `text-[#28243f]`) clash with the Sakura Chrome `#100309`/`#16070d` dark palette. | CONFIRMED |
| **MED-11** | [`.env`](file:///home/antigravity/RahulExe69/7xAnime/.env) & [`.gitignore`](file:///home/antigravity/RahulExe69/7xAnime/.gitignore) | `.env` is tracked in Git (`git ls-files .env`). It currently contains public config keys (`NEXT_PUBLIC_PROXY_URL`, `NEXT_PUBLIC_POCKETBASE_URL`, `NEXT_PUBLIC_API_URL`, `NODE_ENV`) — **no values reproduced here** — but tracking `.env` risks accidental secret commits later. | CONFIRMED |
| **MED-12** | [`src/query/get-anime-details.ts:8`](file:///home/antigravity/RahulExe69/7xAnime/src/query/get-anime-details.ts#L8) | Interpolates `animeId` directly into `/info/${animeId}` without `encodeURIComponent(animeId)` (inconsistent with `continue-watching.tsx:39`). | CONFIRMED |

---

## 8. Low-Priority Findings

| ID | File & Line | Summary |
| :--- | :--- | :--- |
| **LOW-01** | [`src/app/anime/page.tsx:217`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L217) | `<h3>Season</h3><span className="capitalize">{}</span>` renders literally empty despite `anime.anime.moreInfo.premiered` being populated in `get-anime-details.ts:118`. |
| **LOW-02** | [`src/app/anime/page.tsx:83-88`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L83-L88) | Bookmark `selected` state is not reset when switching to another anime `?id=` that has no bookmark. |
| **LOW-03** | [`src/app/search/search-results.tsx:295`](file:///home/antigravity/RahulExe69/7xAnime/src/app/search/search-results.tsx#L295) | `{searchResults && searchResults.totalPages && <Pagination .../>}` renders literal `0` when `totalPages === 0`. |
| **LOW-04** | [`src/app/search/search-results.tsx:60, 65`](file:///home/antigravity/RahulExe69/7xAnime/src/app/search/search-results.tsx#L60) | Renders the star score **twice** on every search result card (top-right badge and metadata row). |
| **LOW-05** | [`src/app/search/search-results.tsx:250`](file:///home/antigravity/RahulExe69/7xAnime/src/app/search/search-results.tsx#L250) | `filters.genres?.split(",") || []` yields `[""]` when `genres` is empty string. |
| **LOW-06** | [`src/components/watch-trailer.tsx:28, 50-62`](file:///home/antigravity/RahulExe69/7xAnime/src/components/watch-trailer.tsx#L28) | Watch Trailer button is `hidden md:flex` (completely hidden on mobile); iframe lacks `title` and `sandbox`; close button lacks `aria-label`. |
| **LOW-07** | [`src/app/anime/page.tsx:116-126`](file:///home/antigravity/RahulExe69/7xAnime/src/app/anime/page.tsx#L116-L126) | Full-bleed banner `<Image>` declares `width={100} height={100}` with `unoptimized`. |
| **LOW-08** | [`src/components/video-player.tsx:527, 611, 830, 883`](file:///home/antigravity/RahulExe69/7xAnime/src/components/video-player.tsx#L527) | `blur: "30"` passes string where comment expects number; loading `<img>` lacks `alt`; `setTimeout` in `ready` handler is not cleared on unmount; `video:ended` listener is not removed in cleanup. |
| **LOW-09** | Repo-wide unused files/deps | Dead components (0 imports): `anime-heatmap.tsx`, `anime-sections.tsx`, `popular-section.tsx`, `latest-episodes-section.tsx`. Unused deps: `lucide` (redundant with `lucide-react`), `pino`, `pino-pretty`. Legacy key `kitsune_v3_migrated` in `query-provider.tsx:25`. |

---

## 9. Functional & Feature Audit

- **Home (`/`):** Cleanly defers below-the-fold shelves via `DeferredAnimeShelf` and `DeferredMount`. `ContinueWatching` handles both local Android progress and PocketBase bookmarks, though metadata fallback logic adds complexity.
- **Search & Browse (`/search` & `SearchOverlay`):** Rich preset and filter UI, plus provider availability filtering. **Missing `isError` states**, literal `0` pagination bug when `totalPages === 0`, and `applyFilters` drops `collection` when saving filters.
- **Anime Details (`/anime?id=...`):** Tabs for Overview, Episodes, Characters, Relations, plus Recommended carousel. **Infinite loading on error**, empty `Season` field, stale bookmark `selected` state across slug changes, inconsistent tab typography, and unsanitized HTML synopsis.
- **Library (`/library`):** Clean Sakura Chrome layout, correctly normalizes watchlist statuses across spaces/underscores, supports local Android guest mode and PocketBase mode.
- **Profile (`/profile?username=...`):** Visiting `/profile` with no `?username=` shows "User Not Found (@)" instead of redirecting to the logged-in user's profile. Contains PocketBase filter injection, broken `/anime/<id>` route links, and status mismatch with AniList importer. Avatar `<input type="file" accept="image/*" />` lacks size/MIME validation.
- **Settings (`/settings`, `/settings/about`):** Well-structured preferences (`autoSkip`, `preferredAudio`, `7xAnime:reduceMotion`) persisted cleanly in `localStorage` with `try/catch`. Note that `autoSkip` only affects ArtPlayer direct streams, not cross-origin embeds.
- **Navbar & Back Navigation:** `NavBar` shows `"Login session expired."` on any `authRefresh()` error (even offline/5xx network errors). `NativeBackHandler` handles Android system Back well with double-press-to-exit on Home and watch-route restoration.

---

## 10. UI/UX Audit

- **Mobile Responsiveness:** Generally mobile-friendly (safe-area bottom padding, bottom tab bar on `<lg`, scrollable episode ranges, responsive grids). However, `WatchTrailer` is completely hidden on mobile (`hidden md:flex`).
- **Visual/Theme Consistency:** Core pages (`Home`, `Library`, `Settings`, `About`) are cohesive in the Sakura Chrome palette (`#100309`, `#16070d`, `#ff3b72`). Legacy components (`CommentsSection` in `#0f172a` slate blue, `EpisodePlaylist` in `#101018` dark indigo, `SearchOverlay` with leftover `bg-white` / `text-[#28243f]` classes) break visual unity.
- **Accessibility:**
  - `CommentsSection` accordion header is a clickable `<div>` instead of a `<button aria-expanded={...}>`, and its toggle icon button lacks `aria-label`.
  - `WatchTrailer` iframe lacks `title`, close button lacks `aria-label`.
  - `VideoPlayer` loading `<img>` lacks `alt`.
  - `LoginPopoverButton` lacks `<form>` semantics and accessible submit-by-Enter.
- **Typography & Spacing:** `src/app/anime/page.tsx:165 vs 172` mixes `text-sm sm:text-base` on the Overview tab with `md:text-2xl text-lg` on sibling tabs.
- **Error & Empty States:** Inconsistent — `Library` and `Profile` (when username missing) show clear empty/error states, whereas `Anime Details`, `Search`, `SearchOverlay`, and `CommentsSection` omit real error states.

---

## 11. Performance Audit

1. **Monolithic Watch Components:** `video-player-section.tsx` (`109 KB`, 2,245 lines) and `player-viewport.tsx` (`56 KB`, 1,307 lines) are statically imported via `PersistentWatchExperience` into the **root layout (`src/app/layout.tsx:103`)**! Even users only browsing Home download and parse `PersistentWatchExperience` + `VideoPlayerSection` eagerly. **Lazy-loading `VideoPlayerSection` only when `shouldMountPlayer` is true** would significantly reduce initial JS payload on non-watch routes.
2. **AniList Import Request Storm:** `anilist-import.tsx:83-111` runs sequential `await` calls inside nested loops, firing `getList` + `create`/`update` + `invalidateQueries` for every single anime.
3. **Unnecessary Refetches:** `use-comments.ts` sets `staleTime: 0, refetchOnWindowFocus: true`. `activity-progression.tsx:152` re-fetches *all* bookmarks and watch history whenever `selectedYear` changes even though the response already includes all years.
4. **Unused Dependencies:** `lucide` (full vanilla icon package alongside `lucide-react`) and `pino`/`pino-pretty` bloat `node_modules` / lockfile.
5. **Large Unchunked PocketBase Filter:** Unused `anime-heatmap.tsx:74-76` joins all watched IDs into a single `id = "..." || ...` filter string, which breaks HTTP URL length limits for heavy watchers.

---

## 12. Security Audit

- **No hardcoded API keys/private keys found** in source files reviewed (actual `.env` values were deliberately redacted and not inspected/reproduced).
- **Critical issues:**
  - `docs/pb.json` grants any authenticated user update/delete permissions on all `comments` and `watched` records (**CRIT-01**).
  - Unparameterized PocketBase filter interpolation across 5 files (**CRIT-02**).
  - Unsanitized `html-react-parser` usage (**CRIT-03**).
  - `escape: false` on ArtPlayer VTT subtitles (**CRIT-04**).
- **High/Medium issues:**
  - `/api/proxy` uses `Access-Control-Allow-Origin: *` (open proxy) and has a DNS rebinding TOCTOU window (**HIGH-07**). Note: SSRF IP filtering (`isNonPublicAddress`, redirect hop validation) in `src/app/api/proxy/route.ts` is well-designed compared to typical anime proxies!
  - Android embed iframes drop the `sandbox` attribute (**HIGH-08**).
  - `handleIframeMessage` lacks `event.origin` verification (**MED-05**).
  - `.env` is tracked in Git (**MED-11**).
- **Positive Security Controls Observed:**
  - `android-local-backend/local_api.py` binds strictly to `127.0.0.1:8000` with a random per-process `secrets.token_urlsafe(32)` token (`X-7xAnime-Token`).
  - `android-local-backend/UpdateBridge.java` restricts update URLs to `https://github.com/RahulExe69/7xAnime-Releases/releases/download/` and validates every redirect against an explicit GitHub host allowlist (`ALLOWED_HOSTS`).
  - `src/app/api/proxy/route.ts` blocks private/reserved IPv4 & IPv6 ranges and validates every redirect hop.

---

## 13. Code Quality Audit

- **Type Safety & Lint Erosion:** `.eslintrc.json` disables `@typescript-eslint/no-explicit-any`, `react-hooks/exhaustive-deps`, and `@typescript-eslint/no-non-null-asserted-optional-chain`. Non-null assertions (`!`) and `any` casts appear across `anime/page.tsx`, `episode-playlist.tsx`, `navbar.tsx`, and `use-comments.ts`.
- **Dead Code:** `src/app/anime/watch/layout.tsx`, `src/app/profile/components/anime-heatmap.tsx`, `src/components/anime-sections.tsx`, `src/components/popular-section.tsx`, and `src/components/latest-episodes-section.tsx`.
- **Separation of Concerns:** `VideoPlayerSection` mixes lifecycle listeners, cross-origin `postMessage` protocol adapters, fallback retry state machines, bookmark syncing, provider diagnostics, and page JSX in one 2,245-line file.
- **Inconsistent Error Handling:** Some hooks throw, some return `null`, some swallow errors and return `[]`.

---

## 14. Anime-Specific Functionality Audit

| Feature | Status | Notes |
| :--- | :---: | :--- |
| Discovery & Browsing (`/`) | Working (by inspection) | Deferred shelves, Hero, Continue Watching, Schedule, Recent Comments. |
| Search & Filters (`/search`, overlay) | Partially buggy | Good filter UI & availability check; missing `isError` states, falsy `0` pagination bug, drops `collection` on filter apply. |
| Anime Details (`/anime?id=...`) | Partially buggy | Infinite loading on error, empty `Season` field, stale bookmark status across navigations, unsanitized HTML synopsis. |
| Episode Listings (`AnimeEpisodes`) | Working (by inspection) | Clean 50-episode range pagination, global search across all episodes, jump-to-episode `#`. (Legacy `EpisodePlaylist` in dead `watch/layout.tsx` has multiple bugs.) |
| Streaming & Embeds (`VideoPlayerSection`) | Complex / Fragile | Supports 5 standard embed servers (`MegaPlay`, `AniXo`, `Megavid`, `CinexStream`, `SupaPlay`) + ArtPlayer/HLS.js direct playback. Session-preservation logic is extensive but hard to reason about without automated browser/device tests. |
| Player Controls & Gestures (`PlayerViewport`) | Complex / Unverified | Double-tap ±10s seek (ArtPlayer), swipe-to-mini / swipe-to-fullscreen (imperative DOM FLIP), native PiP. Requires real Android device testing. |
| Watch History & Progress | Partially buggy | Local guest progress works via `local-watch-progress.ts`. PocketBase path suffers from `use-get-bookmark.tsx` missing `user` filter + swallowed errors + `watched` rule flaw. |
| Bookmarks & Lists (`/library`, `/profile`) | Buggy | Status mismatch (`plan to watch` vs `plan_to_watch`), broken `/anime/<id>` route on Profile, AniList import storm. |
| Comments | Security risk | Ownership rules broken in `docs/pb.json`; `formatDistanceToNow` crash risk on invalid dates; errors swallowed. |

---

## 15. Testing & Build Results

Only checks supported by the current VM environment were executed. **No results were fabricated.**

| Check | Command | Result | Notes |
| :--- | :--- | :--- | :--- |
| Python syntax check | `python3 -m py_compile android-local-backend/local_api.py android-local-backend/extra-providers/*.py pocketbase/init-collections.py .github/scripts/*.py` | **PASS** | All Python files compiled cleanly (`ALL_PYTHON_SYNTAX_OK`). |
| Local backend test suite | `python3 .github/scripts/test-local-anime-backend.py` | **BLOCKED** | Environment lacks `httpx2` required by `starlette.testclient` (`RuntimeError: The starlette.testclient module requires the httpx2 package to be installed`). |
| Next.js build (`npm run build`) | Not run | **UNVERIFIED** | `node_modules` is not installed in this VM (`NO_NODE_MODULES`), and this audit did not install packages or modify the repository. |
| ESLint (`npm run lint`) | Not run | **UNVERIFIED** | `node_modules` is not installed (`eslint-config-next` `14.2.14` vs `next` `15.5.21` mismatch noted). |
| TypeScript (`tsc --noEmit`) | Not run | **UNVERIFIED** | `node_modules` is not installed. |
| Android APK / Gradle build | Not run | **UNVERIFIED** | Android SDK/Gradle & Kuhi snapshot fetch not run in audit-only phase. |

*Environment Versions:* Node.js `v22.23.5`, npm `12.2.2`, Python `3.12.16`.

---

## 16. Dependency & Configuration Review

- **Version Mismatch:** `next: 15.5.21` paired with `eslint-config-next: 14.2.14` (`package.json:42, 66`).
- **Outdated Major:** `react-query: ^3.39.3` (recommend eventual migration to `@tanstack/react-query` v5).
- **Redundant/Unused:** `lucide: ^0.447.0` (alongside `lucide-react`), `pino: ^9.7.0`, `pino-pretty: ^13.0.0`.
- **Git Config Hygiene:** `.env` is tracked in Git while `.gitignore` only excludes `.env*.local` and `.env.backend`.
- **Analytics (INFO):** `src/app/layout.tsx:72-83` loads Google Analytics (`gtag.js`) unconditionally across web and Capacitor Android builds.
- **Force-Update Gate (INFO):** `src/components/force-update-gate.tsx:102` calls GitHub Releases API unauthenticated (60 req/hr per IP limit; fails open safely). `UpdateBridge.java:263-272` verifies APK size and `PK` header magic bytes only (no SHA-256 digest check).

---

## 17. Recommended Fixes

1. **Secure PocketBase rules (`docs/pb.json`)** — add `user = @request.auth.id` ownership checks on `comments` and `watched`.
2. **Parameterize all PocketBase filters** using `pb.filter(...)` to eliminate filter injection.
3. **Sanitize HTML descriptions** (`DOMPurify`) and set `escape: true` on ArtPlayer subtitles.
4. **Fix `use-get-bookmark.tsx`** to filter by both `user` and `animeId`, and rethrow errors so optimistic rollbacks actually run.
5. **Unify watchlist status enums** (`"plan_to_watch"` / `"on_hold"` OR `"plan to watch"` / `"on hold"`) across `anime/page.tsx`, `profile/page.tsx`, `anilist-import.tsx`, and `library/page.tsx`.
6. **Fix broken Profile route link** (`ROUTES.animeDetails(bookmark.animeId)`), `anime/page.tsx` infinite loading state, empty `Season` field, and unguarded `JSON.parse` / `.expand` accesses.
7. **Remove dead `src/app/anime/watch/layout.tsx`** (and unused components/dependencies) and **lazy-load `VideoPlayerSection`** inside `PersistentWatchExperience`.
8. **Harden `/api/proxy`** (check `#EXTM3U` properly, wrap `new URL` in `try/catch`, restrict `ACAO`).
9. **Fix `LoginPopoverButton`** (controlled inputs, `<form>` submit, password confirmation, loading states).
10. **Add proper `isError` states** on Search, SearchOverlay, Anime Details, and Comments; validate `new Date(comment.created)` before `formatDistanceToNow`.
11. **Align `eslint-config-next` with `next` 15**, untrack `.env` (keep `.env.example`), and add real unit/component tests for critical hooks and routes.
12. **Gradually decompose `VideoPlayerSection` and `PlayerViewport`** into focused hooks (lifecycle, embed postMessage protocol, retry/fallback state machine, diagnostics).

---

## 18. Prioritized Action Plan

| Phase | Priority | Focus | Effort |
| :--- | :--- | :--- | :--- |
| **Phase 1 — Stop Security & Data-Loss Risk** | Critical | `docs/pb.json` rules, `pb.filter(...)`, HTML/subtitle XSS fixes, `use-get-bookmark.tsx` user filter + error throwing, `.env` untracked | Small–Medium |
| **Phase 2 — Fix Core User-Facing Bugs** | High | Profile route link fix, status enum unification, anime details error state & Season field, unguarded `JSON.parse`/`.expand` crashes, `/api/proxy` bug fixes, `LoginPopoverButton` form fixes | Small–Medium |
| **Phase 3 — Error Handling, Consistency & Cleanup** | Medium | Search/Overlay/Comments error states, `formatDistanceToNow` guard, dead code & unused dep removal, theme alignment, lazy-load `VideoPlayerSection` in root layout | Medium |
| **Phase 4 — Tooling & Architecture** | Medium–Long | Align `eslint-config-next` with Next 15, re-enable ESLint rules incrementally, decompose `video-player-section.tsx` & `player-viewport.tsx`, add frontend tests & restore Python test env | Large |

---

## 19. Unverified Areas & Limitations

- **No `node_modules` installed:** `next build`, `next lint`, and `tsc --noEmit` were not executed.
- **Missing `httpx2` in Python:** `.github/scripts/test-local-anime-backend.py` could not run.
- **External services not probed:** Live PocketBase instance, `miruro-api`, AniList GraphQL API, `dovakiin0/proxy-m3u8`, and third-party embed providers (`MegaPlay`, `AniXo`, `Megavid`, `CinexStream`, `SupaPlay`) were not contacted.
- **Real Android Device Behavior:** Capacitor plugins (`LocalAnimeBackendPlugin`, `PlayerFullscreenPlugin`, `UpdateBridge`), WebView adblock/popup suppression, PiP transitions, and swipe-to-mini-player animations require physical Android device testing.
- **Visual UI Verification:** No dev server or browser rendering was started during this audit-only pass.

---

## 20. Final Technical Assessment

7xAnime already has a solid product vision, clean Sakura Chrome branding on its newer pages, and careful engineering around its Android local backend and SSRF proxy validation. However, **it currently feels buggy because real data-layer defects (missing `user` filter + swallowed errors, status enum mismatches, broken route links, infinite loading on error, and unguarded crashes) are compounded by an overly large, fragile player subsystem and unverified build/lint hygiene**.

Addressing **Phase 1 (security & PocketBase correctness)** and **Phase 2 (confirmed functional & crash bugs)** will immediately eliminate the most damaging risks and noticeably stabilize the app without requiring any rewrite.
