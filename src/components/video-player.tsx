"use client";

import React, {
  useEffect,
  useRef,
  useMemo,
  HTMLAttributes,
  useState,
} from "react";
import Artplayer from "artplayer";
import type { Option } from "artplayer";
import Hls from "hls.js";

// Helper functions and types (keep or import from your types file)
import { IEpisodeServers, IEpisodeSource, IEpisodes } from "@/types/episodes"; // Adjust path as needed
import loadingImage from "@/assets/genkai.gif"; // Adjust path as needed
import artplayerPluginHlsControl from "artplayer-plugin-hls-control";
import artplayerPluginAmbilight from "artplayer-plugin-ambilight";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth-store";
import useBookMarks from "@/hooks/use-get-bookmark";
import { pb } from "@/lib/pocketbase";
import Image from "next/image";
import { getProxyUrl } from "@/lib/proxy";
import { isLocalBackendEnabled } from "@/lib/api";
import { getLocalWatchProgress, saveLocalWatchProgress } from "@/lib/local-watch-progress";

const WATCH_PROGRESS_UPDATE_INTERVAL = 10000; // Update every 10 seconds
const WATCH_PROGRESS_MIN_WATCH_TIME = 10; // Min seconds watched to create record

// --- Define Props for the Combined Player ---
type ArtPlayerProps = Omit<HTMLAttributes<HTMLDivElement>, "onError"> & {
  episodeInfo: IEpisodeSource; // Source info including URLs, tracks, intro/outro
  animeInfo: { title: string; image: string; id: string; legacyId?: string }; // Stable and legacy progress identities
  subOrDub: "sub" | "dub"; // Use literal type for clarity
  episodes?: IEpisodes; // Optional: If needed for playlist features later
  getInstance?: (art: Artplayer) => void; // Callback to get the instance
  autoSkip?: boolean;
  serversData: IEpisodeServers;
  onError?: (detail?: string) => void;
  onPlaybackReady?: () => void;
  onEpisodeEnded?: () => void;
};

// --- Helper to generate highlights ---
interface HighlightPoint {
  time: number;
  text: string;
}
const generateHighlights = (
  start: number | undefined | null,
  end: number | undefined | null,
  label: string,
): HighlightPoint[] => {
  if (start == null || end == null || start >= end) return []; // Use >= to avoid single-second highlights
  const highlights: HighlightPoint[] = [];
  for (let time = Math.floor(start); time <= Math.floor(end); time++) {
    highlights.push({ time, text: label });
  }
  return highlights;
};

// --- The Combined ArtPlayer Component ---
function VideoPlayer({
  episodeInfo,
  animeInfo,
  subOrDub,
  getInstance,
  autoSkip = true,
  serversData,
  onError,
  onPlaybackReady,
  onEpisodeEnded,
  ...rest // Spread other div attributes like className, id, etc.
}: ArtPlayerProps): JSX.Element {
  const artContainerRef = useRef<HTMLDivElement>(null); // Ref for the mounting div
  const artInstanceRef = useRef<Artplayer | null>(null); // Ref for the ArtPlayer instance
  const hlsInstanceRef = useRef<Hls | null>(null); // Ref for the Hls.js instance
  const animeInfoRef = useRef(animeInfo);
  const serversDataRef = useRef(serversData);
  animeInfoRef.current = animeInfo;
  serversDataRef.current = serversData;

  // State only needed for the current auto-skip setting
  const isAutoSkipEnabledRef = useRef(autoSkip);

  const bookmarkIdRef = useRef<string | null>(null);
  const watchHistoryIdsRef = useRef<string[]>([]); // Store initial list
  const watchedRecordIdRef = useRef<string | null>(null);
  const updateTimerRef = useRef<NodeJS.Timeout | null>(null);
  // Coalesce rapid pause/seek/timeupdate callbacks so PocketBase never receives
  // concurrent progress writes for the same player.
  type ProgressSnapshot = {
    current: number;
    duration: number;
    animeInfo: typeof animeInfo;
    serversData: IEpisodeServers;
    bookmarkId: string | null;
    watchedRecordId: string | null;
  };
  const progressSyncInFlightRef = useRef<Promise<string | null> | null>(null);
  const pendingProgressRef = useRef<ProgressSnapshot | null>(null);
  const lastUpdateTimeRef = useRef<number>(0);
  const hasMetMinWatchTimeRef = useRef<boolean>(false); // Track if min time met for this episode
  const initialSeekTimeRef = useRef<number | null>(null);
  const seekFeedbackTimerRef = useRef<number | null>(null);
  const [seekFeedback, setSeekFeedback] = useState<"backward" | "forward" | null>(null);

  const { auth } = useAuthStore();
  const { createOrUpdateBookMark, syncWatchProgress } = useBookMarks({
    populate: false,
  });

  const persistProgressSnapshot = (snapshot: ProgressSnapshot): Promise<string | null> => {
    const { current, duration, animeInfo: currentAnimeInfo, serversData: currentServersData } = snapshot;
    const episodeNumber = parseInt(currentServersData.episodeNo, 10) || 1;
    if (isLocalBackendEnabled()) {
      saveLocalWatchProgress({
        animeId: currentAnimeInfo.id,
        episodeId: currentServersData.episodeId,
        episodeNumber,
        animeTitle: currentAnimeInfo.title,
        poster: currentAnimeInfo.image,
        current,
        duration,
      });
      return Promise.resolve(null);
    }

    // If a save is already running, remember the latest snapshot. This caps
    // network concurrency at one and prevents an old episode's queued position
    // from being accidentally written to the next episode after a fast switch.
    if (progressSyncInFlightRef.current) {
      pendingProgressRef.current = snapshot;
      return progressSyncInFlightRef.current;
    }

    const request = syncWatchProgress(snapshot.bookmarkId, snapshot.watchedRecordId, {
      episodeId: currentServersData.episodeId,
      episodeNumber,
      current,
      duration,
    });

    const trackedRequest: Promise<string | null> = request
      .then((recordId) => {
        const isStillCurrentEpisode =
          animeInfoRef.current.id === currentAnimeInfo.id &&
          serversDataRef.current.episodeId === currentServersData.episodeId &&
          serversDataRef.current.episodeNo === currentServersData.episodeNo;
        if (recordId && isStillCurrentEpisode) watchedRecordIdRef.current = recordId;
        return recordId;
      })
      .finally(() => {
        if (progressSyncInFlightRef.current === trackedRequest) {
          progressSyncInFlightRef.current = null;
        }

        const pending = pendingProgressRef.current;
        pendingProgressRef.current = null;
        if (pending) {
          void persistProgressSnapshot(pending).catch((error) => {
            console.error("Error syncing coalesced watch progress:", error);
          });
        }
      });

    progressSyncInFlightRef.current = trackedRequest;
    return trackedRequest;
  };

  const persistWatchProgress = (current: number, duration: number): Promise<string | null> =>
    persistProgressSnapshot({
      current,
      duration,
      animeInfo: animeInfoRef.current,
      serversData: serversDataRef.current,
      bookmarkId: bookmarkIdRef.current,
      watchedRecordId: watchedRecordIdRef.current,
    });

  useEffect(() => {
    isAutoSkipEnabledRef.current = autoSkip;
  }, [autoSkip]);

  // --- Construct the proxy URI and preserve the provider's actual media format ---
  const firstSource = episodeInfo?.sources?.[0];
  const firstSourceUrl = firstSource?.url;
  const sourceReferer = firstSource?.referer || firstSource?.headers?.Referer || episodeInfo?.headers?.Referer;
  const sourceType = String(firstSource?.type || "").toLowerCase();
  const isHlsSource = sourceType === "m3u8" || sourceType === "hls";
  const uri = useMemo(() => {
    if (!firstSourceUrl) return null;
    return getProxyUrl(firstSourceUrl, sourceReferer);
  }, [firstSourceUrl, sourceReferer]);

  // Use a value signature instead of the episode object identity: React Query
  // can return an equivalent new object after lifecycle/network events. Rebuilding
  // ArtPlayer for identical stream data resets playback when the app resumes.
  const episodeInfoSignature = useMemo(
    () => JSON.stringify({
      sources: episodeInfo?.sources?.map(({ url, type }) => ({ url, type })) ?? [],
      subtitles: episodeInfo?.subtitles?.map(({ lang, url }) => ({ lang, url })) ?? [],
      intro: episodeInfo?.intro,
      outro: episodeInfo?.outro,
    }),
    [episodeInfo],
  );

  const skipTimesRef = useRef<{
    introStart?: number;
    introEnd?: number;
    validIntro: boolean;
    outroStart?: number;
    outroEnd?: number;
    validOutro: boolean;
  }>({ validIntro: false, validOutro: false });

  useEffect(() => {
    if (isLocalBackendEnabled()) {
      bookmarkIdRef.current = null;
      watchedRecordIdRef.current = null;
      watchHistoryIdsRef.current = [];
      const episodeNumber = parseInt(serversData.episodeNo, 10) || 1;
      const localProgress = animeInfo.id && serversData.episodeId
        ? getLocalWatchProgress(animeInfo.id, serversData.episodeId, episodeNumber) ??
          (animeInfo.legacyId && animeInfo.legacyId !== animeInfo.id
            ? getLocalWatchProgress(animeInfo.legacyId, serversData.episodeId, episodeNumber)
            : null)
        : null;
      initialSeekTimeRef.current = localProgress?.current ?? null;
      hasMetMinWatchTimeRef.current = !!localProgress;
      return;
    }

    if (!auth || !animeInfo.id || !serversData.episodeId) {
      // Reset refs if critical info is missing
      bookmarkIdRef.current = null;
      watchedRecordIdRef.current = null;
      watchHistoryIdsRef.current = [];
      hasMetMinWatchTimeRef.current = false;
      initialSeekTimeRef.current = null;
      return;
    }

    let isMounted = true; // Track mount status for async operations

    const fetchBookmarkAndWatchedId = async () => {
      let id: string | null = null;
      try {
        id = await createOrUpdateBookMark(
          animeInfo.id,
          animeInfo.title,
          animeInfo.image,
          "watching",
          false,
        );
      } catch (error) {
        console.error("Error creating or updating bookmark:", error);
      }

      if (!isMounted || !id) {
        bookmarkIdRef.current = null; // Clear if failed or unmounted
        watchedRecordIdRef.current = null;
        watchHistoryIdsRef.current = [];
        initialSeekTimeRef.current = null;
        hasMetMinWatchTimeRef.current = false;
        return;
      }

      bookmarkIdRef.current = id;
      hasMetMinWatchTimeRef.current = false; // Reset min watch time check

      // Now find the specific watched record ID for THIS episode
      // Fetch again with expand (or use initial list if sufficient)
      try {
        const expandedBookmark = await pb.collection("bookmarks").getOne(id, {
          expand: "watchHistory",
        });

        if (!isMounted) return;

        const history = expandedBookmark.expand?.watchHistory as
          | any[]
          | undefined;
        const currentEpNo = parseInt(serversData.episodeNo);
        const existingWatched = history?.find(
          (watched: any) =>
            (currentEpNo && Number(watched.episodeNumber) === currentEpNo) ||
            (watched.episodeId && watched.episodeId === serversData.episodeId),
        );

        if (existingWatched) {
          watchedRecordIdRef.current = existingWatched.id;
          initialSeekTimeRef.current =
            typeof existingWatched.current === "number"
              ? existingWatched.current
              : null;
          hasMetMinWatchTimeRef.current =
            initialSeekTimeRef.current !== null &&
            initialSeekTimeRef.current >= WATCH_PROGRESS_MIN_WATCH_TIME;
        } else {
          watchedRecordIdRef.current = null; // Explicitly set to null
          initialSeekTimeRef.current = null; // Ensure it's null if no record
          hasMetMinWatchTimeRef.current = false;
        }
      } catch (e) {
        console.error("Error fetching bookmark watch history:", e);
        if (!isMounted) return;
        // Keep bookmarkId, but assume no watched record found
        watchedRecordIdRef.current = null;
        initialSeekTimeRef.current = null; // Ensure it's null if no record
        hasMetMinWatchTimeRef.current = false;
      }
    };

    fetchBookmarkAndWatchedId();

    return () => {
      isMounted = false; // Cleanup flag
      // Optional: Clear refs on unmount? Or rely on fetch logic?
      // bookmarkIdRef.current = null;
      // watchedRecordIdRef.current = null;
    };
  }, [
    auth,
    animeInfo.id,
    animeInfo.title,
    animeInfo.image,
    serversData.episodeId,
    serversData.episodeNo,
    createOrUpdateBookMark,
  ]);

  // --- Effect for Player Initialization and Cleanup ---
  useEffect(() => {
    // Wait for container ref and valid URI
    if (!artContainerRef.current || !uri) {
      // Clean up previous instances if URI becomes invalid or ref detach
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      if (artInstanceRef.current) {
        artInstanceRef.current.destroy(true);
        artInstanceRef.current = null;
      }
      return;
    }

    // Make sure start/end are valid numbers before creating range
    const introStart = episodeInfo?.intro?.start;
    const introEnd = episodeInfo?.intro?.end;
    skipTimesRef.current.validIntro =
      typeof introStart === "number" &&
      typeof introEnd === "number" &&
      introStart < introEnd;
    skipTimesRef.current.introStart = introStart;
    skipTimesRef.current.introEnd = introEnd;

    const outroStart = episodeInfo?.outro?.start;
    const outroEnd = episodeInfo?.outro?.end; // Use let for potential modification
    skipTimesRef.current.validOutro =
      typeof outroStart === "number" &&
      typeof outroEnd === "number" &&
      outroStart < outroEnd; // Adjust condition if needed
    skipTimesRef.current.outroStart = outroStart;
    skipTimesRef.current.outroEnd = outroEnd; // Store the raw value

    // Subtitle Track Selector Options
    const trackOptions: any = (episodeInfo?.subtitles ?? []).map((track) => ({
      default: track.lang === "English" || track.lang === "en",
      html: track.lang,
      url: track.url,
    }));

    const defaultTrack =
      episodeInfo?.subtitles?.find(
        (track) => track.lang === "English" || track.lang === "en",
      )?.url || episodeInfo?.subtitles?.[0]?.url;

    const defaultTrackProxyUrl = defaultTrack
      ? getProxyUrl(defaultTrack)
      : undefined;

    // Direct Subtitle Option based on subOrDub
    const subtitleConfig: Option["subtitle"] =
      subOrDub === "sub" && defaultTrackProxyUrl
        ? {
            url: defaultTrackProxyUrl,
            type: "vtt",
            style: {
              color: "#FFFFFF",
              fontSize: "22px",
              textShadow: "2px 2px 4px rgba(0,0,0,0.8)",
            },
            encoding: "utf-8",
            escape: true,
          }
        : {};

    const manualSkipControl = {
      name: "manual-skip", // Unique name
      position: "right", // Place near other controls
      html: `
                <div style="display: flex; align-items: center; gap: 4px; padding: 0 6px;">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>
                    <span class="art-skip-text">Skip</span>
                </div>
            `, // Icon + Text (use a class for text if needed)
      tooltip: "Skip", // Initial tooltip
      style: {
        display: "none", // Start hidden
        cursor: "pointer",
        borderRadius: "4px",
        marginRight: "10px", // Space from toggle
        padding: "3px 0", // Adjust padding for vertical centering
      },
      click: function(controlItem: any) {
        const art = artInstanceRef.current;
        if (!art) return;
        const { introEnd, outroStart, outroEnd, validIntro, validOutro } =
          skipTimesRef.current;
        const currentTime = art.currentTime;
        const duration = art.duration;

        let seekTarget: number | null = null;
        const resolvedOutroEnd =
          validOutro && outroEnd === 0 && duration > 0 ? duration : outroEnd;

        if (
          validIntro &&
          typeof introEnd === "number" &&
          currentTime >= skipTimesRef.current.introStart! &&
          currentTime < introEnd
        ) {
          seekTarget = introEnd;
        } else if (
          validOutro &&
          typeof outroStart === "number" &&
          typeof resolvedOutroEnd === "number" &&
          currentTime >= outroStart &&
          currentTime < resolvedOutroEnd
        ) {
          // Seek slightly before end if target is duration
          seekTarget =
            resolvedOutroEnd === duration ? duration - 0.1 : resolvedOutroEnd;
        }

        if (typeof seekTarget === "number") {
          art.seek = Math.min(seekTarget, duration); // Seek
        }

        // Hide the button immediately after click
        if (controlItem.style) controlItem.style.display = "none";
      },
    };

    let currentHlsInstanceForCleanup: Hls | null = null;

    // Combine All Options
    const finalOptions: Option = {
      container: artContainerRef.current,
      url: uri,
      // Preserve the actual media type. MP4 should use the browser's native
      // video pipeline; forcing every source to m3u8 makes MP4 providers fail.
      ...(isHlsSource ? { type: "m3u8" as const } : sourceType === "mp4" ? { type: "mp4" as const } : {}),
      customType: {
        m3u8: (
          videoElement: HTMLMediaElement,
          url: string,
          artPlayerInstance: Artplayer,
        ) => {
          if (Hls.isSupported()) {
            // Destroy previous HLS instance if attached to this player
            if (hlsInstanceRef.current) {
              hlsInstanceRef.current.destroy();
            }
            const hls = new Hls();
            hls.loadSource(url);
            hls.attachMedia(videoElement);
            hls.on(Hls.Events.ERROR, (event, data) => {
              if (data.fatal) {
                console.error("Fatal HLS error encountered:", data);
                const detail = `HLS playback error: ${data.details || data.type || "fatal media error"}`;
                onError?.(detail);
              }
            });
            hlsInstanceRef.current = hls; // Store ref
            currentHlsInstanceForCleanup = hls; // Store for cleanup
            // Make sure HLS instance is destroyed when ArtPlayer instance is destroyed
            artPlayerInstance.on("destroy", () => {
              if (hlsInstanceRef.current === hls) {
                hls.destroy();
                hlsInstanceRef.current = null;
                currentHlsInstanceForCleanup = null;
              }
            });
          } else if (
            videoElement.canPlayType("application/vnd.apple.mpegurl")
          ) {
            videoElement.src = url; // Fallback for Safari native HLS
          } else {
            artPlayerInstance.notice.show =
              "HLS playback is not supported on this WebView.";
            onError?.("HLS playback is not supported on this WebView.");
          }
        },
      },
      plugins: [
        ...(isHlsSource ? [artplayerPluginHlsControl({
          // Configure HLS controls
          quality: {
            control: true,
            setting: true,
            getName: (level: { height?: number; bitrate?: number }) =>
              level.height ? `${level.height}P` : "Auto", // Type level
            title: "Quality",
            auto: "Auto",
          },
          audio: {
            control: true,
            setting: true,
            getName: (track: { name?: string }) => track.name ?? "Unknown", // Type track
            title: "Audio",
            auto: "Auto",
          },
        })] : []),
        artplayerPluginAmbilight({
          // Configure Ambilight
          blur: "30", // Use numbers
          opacity: 0.8,
          frequency: 10,
          duration: 0.3,
          zIndex: -1,
        }),
      ],
      settings: [
        // Configure settings panel items
        {
          width: 250,
          html: "Subtitle",
          tooltip: "Subtitle",
          selector: [
            {
              html: "Display",
              tooltip: subOrDub === "sub" ? "Hide" : "Show", // Initial state based on prop
              switch: subOrDub === "sub", // Switch is ON if sub
              onSwitch: function(item) {
                const showSubtitle = !item.switch; // The new state
                art.subtitle.show = showSubtitle;
                item.tooltip = showSubtitle ? "Hide" : "Show";
                console.log(`Subtitle display set to: ${showSubtitle}`);
                return showSubtitle; // Return the new switch state
              },
            },
            ...trackOptions, // Add subtitle track choices
          ],
          onSelect: function(item: any) {
            if (item.url && typeof item.url === "string") {
              const proxiedUrl = getProxyUrl(item.url);
              art.subtitle.switch(proxiedUrl, {
                name: item.html,
              });
              return item.html ?? "Subtitle";
            }
            return item.html ?? "Subtitle";
          },
        },
      ],
      controls: [manualSkipControl],
      highlight: [
        ...generateHighlights(
          episodeInfo?.intro?.start,
          episodeInfo?.intro?.end,
          "Intro",
        ),
        ...generateHighlights(
          episodeInfo?.outro?.start,
          episodeInfo?.outro?.end,
          "Outro",
        ),
      ],
      poster: animeInfoRef.current.image,
      volume: 0.8,
      isLive: false,
      muted: false,
      autoplay: false,
      autoOrientation: true,
      pip: true,
      autoSize: false,
      autoMini: false,
      screenshot: true,
      setting: true,
      loop: false,
      flip: false,
      playbackRate: true,
      aspectRatio: true,
      // The outer PlayerViewport owns fullscreen/rotation so the same controls
      // work for direct media and third-party iframes. Double-tap is repurposed
      // for +/-10s seeking below instead of ArtPlayer's fullscreen action.
      fullscreen: false,
      fullscreenWeb: false,
      subtitleOffset: true,
      miniProgressBar: false,
      mutex: true,
      backdrop: true,
      playsInline: true,
      autoPlayback: true,
      airplay: true,
      theme: "#F5316F",
      moreVideoAttr: { crossOrigin: "anonymous" },
      subtitle: subtitleConfig,
      icons: {
        loading: `<img width="60" height="60" src="${loadingImage.src}" alt="Loading...">`,
      },
    };

    // --- Initialize ArtPlayer ---
    // Invalid provider metadata or a plugin regression must not bubble into
    // Next's route-level error boundary (the full-screen "Something went wrong").
    // Let the player section switch to its fallback instead.
    let art: Artplayer;
    try {
      art = new Artplayer(finalOptions);
    } catch (error) {
      console.error("ArtPlayer initialization failed; switching to fallback:", error);
      onError?.(error instanceof Error ? error.message : String(error));
      return;
    }
    artInstanceRef.current = art;

    // YouTube-style double tap: left half seeks back 10s, right half forward
    // 10s. Single taps still play/pause, but are delayed briefly so a second
    // tap can cancel the single-tap action. Controls/buttons remain untouched.
    const interactionContainer = artContainerRef.current;
    let lastVideoTapAt = 0;
    let videoTapTimer: number | null = null;
    const isVideoSurfaceTarget = (target: EventTarget | null): target is HTMLElement => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.closest("button, a, input, select, textarea, .art-controls, .art-control, .art-setting, .art-contextmenu")) {
        return false;
      }
      return target === art.video
        || target.classList.contains("art-video")
        || !!target.closest(".art-video");
    };
    const handleVideoClickCapture = (event: MouseEvent) => {
      if (!isVideoSurfaceTarget(event.target)) return;
      const videoRect = (art.video || interactionContainer)?.getBoundingClientRect();
      if (!videoRect || videoRect.width <= 0) return;

      // Intercept the player surface click so ArtPlayer doesn't treat a
      // double-tap as fullscreen or toggle twice.
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const now = Date.now();
      if (lastVideoTapAt > 0 && now - lastVideoTapAt <= 360) {
        lastVideoTapAt = 0;
        if (videoTapTimer) {
          window.clearTimeout(videoTapTimer);
          videoTapTimer = null;
        }
        const forward = event.clientX >= videoRect.left + videoRect.width / 2;
        const current = Math.max(0, Number(art.currentTime) || 0);
        const duration = Number(art.duration);
        const proposed = current + (forward ? 10 : -10);
        const targetTime = Math.max(
          0,
          Number.isFinite(duration) && duration > 0 ? Math.min(duration, proposed) : proposed,
        );
        art.seek = targetTime;
        setSeekFeedback(forward ? "forward" : "backward");
        if (seekFeedbackTimerRef.current) window.clearTimeout(seekFeedbackTimerRef.current);
        seekFeedbackTimerRef.current = window.setTimeout(() => {
          setSeekFeedback(null);
          seekFeedbackTimerRef.current = null;
        }, 700);
        return;
      }

      lastVideoTapAt = now;
      if (videoTapTimer) window.clearTimeout(videoTapTimer);
      videoTapTimer = window.setTimeout(() => {
        lastVideoTapAt = 0;
        videoTapTimer = null;
        if (artInstanceRef.current !== art) return;
        if (art.playing) art.pause();
        else void art.play();
      }, 360);
    };
    const suppressVideoDoubleClick = (event: MouseEvent) => {
      if (!isVideoSurfaceTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    interactionContainer?.addEventListener("click", handleVideoClickCapture, true);
    interactionContainer?.addEventListener("dblclick", suppressVideoDoubleClick, true);

    // --- Skip Logic Handler ---
    const handleTimeUpdate = () => {
      const art = artInstanceRef.current;
      if (!art || art.loading.show) return;

      const currentTime = art.currentTime;
      const duration = art.duration;
      const {
        introStart,
        introEnd,
        validIntro,
        outroStart,
        outroEnd,
        validOutro,
      } = skipTimesRef.current; // Use ref

      const resolvedOutroEnd =
        validOutro && outroEnd === 0 && duration > 0 ? duration : outroEnd;
      const inIntro =
        validIntro &&
        typeof introStart === "number" &&
        typeof introEnd === "number" &&
        currentTime >= introStart &&
        currentTime < introEnd;
      const inOutro =
        validOutro &&
        typeof outroStart === "number" &&
        typeof resolvedOutroEnd === "number" &&
        currentTime >= outroStart &&
        currentTime < resolvedOutroEnd;

      // Get the manual skip control instance *once* per update
      const manualSkip = art.controls["manual-skip"]; // Access by name

      if (isAutoSkipEnabledRef.current) {
        // Auto Skip Logic
        if (manualSkip?.style?.display !== "none") {
          // Ensure manual button is hidden
          if (manualSkip?.style) manualSkip.style.display = "none";
        }
        if (inIntro && typeof introEnd === "number") {
          art.seek = introEnd;
        } else if (inOutro && typeof resolvedOutroEnd === "number") {
          const seekTarget =
            resolvedOutroEnd === duration ? duration - 0.1 : resolvedOutroEnd;
          art.seek = Math.min(seekTarget, duration);
        }
      } else {
        // Manual Skip Button Logic
        if (!manualSkip) return; // Guard if control not found

        if (inIntro || inOutro) {
          // Show the button
          if (manualSkip.style?.display === "none") {
            if (manualSkip.style) manualSkip.style.display = "inline-flex";
          }
          // Update text/tooltip
          const skipText = inIntro ? "Intro" : "Outro";
          // Update HTML text if needed (more complex, might need querySelector)
          const textElement = manualSkip.querySelector(".art-skip-text");
          if (textElement && textElement.textContent !== `Skip ${skipText}`) {
            textElement.textContent = `Skip ${skipText}`;
          }
        } else {
          // Hide the button
          if (manualSkip.style?.display !== "none") {
            if (manualSkip.style) manualSkip.style.display = "none";
          }
        }
      }

      // --- Watch Progress Tracking ---
      // 1. Check if minimum watch time is met to potentially create record
      if (
        !hasMetMinWatchTimeRef.current &&
        currentTime >= WATCH_PROGRESS_MIN_WATCH_TIME
      ) {
        console.log("Minimum watch time met.");
        hasMetMinWatchTimeRef.current = true;
        // Immediately sync progress if min time just met and no record exists
        if (!watchedRecordIdRef.current) {
          console.log("Triggering initial sync after min watch time.");
          const episodeIdAtSync = serversDataRef.current.episodeId;
          const animeIdAtSync = animeInfoRef.current.id;
          persistWatchProgress(currentTime, duration).then((newId) => {
            const isStillCurrentEpisode =
              animeInfoRef.current.id === animeIdAtSync &&
              serversDataRef.current.episodeId === episodeIdAtSync;
            if (newId && isStillCurrentEpisode) {
              watchedRecordIdRef.current = newId;
              if (!watchHistoryIdsRef.current.includes(newId)) {
                watchHistoryIdsRef.current.push(newId);
              }
            }
          });
          lastUpdateTimeRef.current = Date.now(); // Prevent immediate throttled update
        }
      }

      // 2. Throttle updates if playing and min time met OR record already exists
      if (
        (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current) &&
        Date.now() - lastUpdateTimeRef.current > WATCH_PROGRESS_UPDATE_INTERVAL
      ) {
        // Call sync directly now, timer approach less reliable with state/refs
        // console.log("Updating progress via interval check")
        persistWatchProgress(currentTime, duration).then((id) => {
          if (id) watchedRecordIdRef.current = id; // Update ref just in case
        });
        lastUpdateTimeRef.current = Date.now(); // Reset timer
      }
    };

    // --- Event Listeners ---
    art.on("ready", () => {
      console.log("ArtPlayer ready. Duration:", art.duration);
      // Adjust subtitle size initially
      art.subtitle.style({
        fontSize: art.height * 0.04 + "px", // Adjust multiplier as needed
      });
      // --- SEEK TO LAST POSITION ---
      const seekTime = initialSeekTimeRef.current;
      // Check if seekTime is a valid number, greater than 0,
      // and less than the duration (minus a small buffer like 5s to avoid seeking to the very end)
      if (
        seekTime !== null &&
        seekTime > 0 &&
        art.duration > 0 &&
        seekTime < art.duration - 5
      ) {
        console.log(`Player ready, seeking to initial timestamp: ${seekTime}`);
        // Optional: Add a very small delay for HLS stability if needed
        setTimeout(() => {
          if (artInstanceRef.current) {
            // Check if instance still exists
            artInstanceRef.current.seek = seekTime;
          }
        }, 100);
        initialSeekTimeRef.current = null;
      } else {
        console.log(
          "Player ready, not seeking (no valid initial time found or near end).",
        );
        initialSeekTimeRef.current = null; // Clear ref even if not seeking
      }
    });

    art.on("resize", () => {
      if (!artInstanceRef.current) return; // Guard against destroyed instance
      // Clamp font size between reasonable min/max values
      const newSize = Math.max(
        14,
        Math.min(32, artInstanceRef.current.height * 0.04),
      );
      artInstanceRef.current.subtitle.style({ fontSize: `${newSize}px` });
    });

    art.on("error", (error, reconnectTime) => {
      console.error(
        "ArtPlayer Error:",
        error,
        "Reconnect attempt:",
        reconnectTime,
      );
      let detail = "The video element reported a media error.";
      if (error instanceof Error) {
        detail = error.message;
      } else if (typeof error === "string") {
        detail = error;
      } else if (error && typeof error === "object") {
        const event = error as { message?: string; code?: number; type?: string; details?: string };
        detail = event.message || [event.type, event.details, event.code ? `code ${event.code}` : ""]
          .filter(Boolean).join(": ") || detail;
      }
      // Save the latest native-player position synchronously before the parent
      // remounts this source or switches providers. Local progress lookup falls
      // back to anime + episode number, so a new provider can restore this point.
      if (art.duration > 0 && Number.isFinite(art.currentTime)) {
        void persistWatchProgress(art.currentTime, art.duration);
      }
      onError?.(detail);
    });

    const handlePlaybackReady = () => onPlaybackReady?.();
    art.on("video:playing", handlePlaybackReady);
    art.on("video:ended", () => onEpisodeEnded?.());
    art.on("video:timeupdate", handleTimeUpdate);

    const handleInteractionUpdate = () => {
      const art = artInstanceRef.current;
      if (!art || !art.duration || art.duration <= 0) return;
      // Only update if min time met or record exists
      if (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current) {
        console.log("Syncing progress on pause/seek.");
        // Clear any pending throttled update
        if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
        persistWatchProgress(art.currentTime, art.duration).then((id) => {
          if (id) watchedRecordIdRef.current = id;
        });
        lastUpdateTimeRef.current = Date.now();
      }
    };
    art.on("video:pause", handleInteractionUpdate);
    art.on("video:seeked", handleInteractionUpdate);

    // --- Callback for Parent ---
    if (getInstance && typeof getInstance === "function") {
      getInstance(art);
    }

    // --- Cleanup Function ---
    return () => {
      if (videoTapTimer) {
        window.clearTimeout(videoTapTimer);
        videoTapTimer = null;
      }
      interactionContainer?.removeEventListener("click", handleVideoClickCapture, true);
      interactionContainer?.removeEventListener("dblclick", suppressVideoDoubleClick, true);
      if (seekFeedbackTimerRef.current) {
        window.clearTimeout(seekFeedbackTimerRef.current);
        seekFeedbackTimerRef.current = null;
      }
      setSeekFeedback(null);

      console.log(
        "Running cleanup for ArtPlayer instance:",
        artInstanceRef.current?.id,
      );

      const art = artInstanceRef.current; // Get instance ref
      const hls = hlsInstanceRef.current; // Get HLS ref

      if (hls) {
        console.log("Cleanup: Detaching HLS media");
        // Although hls.destroy() calls detachMedia, being explicit can sometimes help timing
        if (hls.media) {
          hls.detachMedia();
        }
        console.log("Cleanup: Destroying HLS instance.");
        hls.destroy();
        hlsInstanceRef.current = null;
      }

      if (
        art &&
        art.duration > 0 &&
        (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current)
      ) {
        console.log("Syncing final progress on unmount.");
        // Use current values directly
        persistWatchProgress(art.currentTime, art.duration); // Saves locally or syncs to PocketBase.
      }

      // Clear throttle timer
      if (updateTimerRef.current) {
        clearTimeout(updateTimerRef.current);
        updateTimerRef.current = null;
      }

      if (art) {
        console.log("Cleanup: Destroying ArtPlayer instance.");
        art.off("video:pause", handleInteractionUpdate);
        art.off("video:seeked", handleInteractionUpdate);
        art.off("video:playing", handlePlaybackReady);
        art.off("video:timeupdate", handleTimeUpdate);

        console.log("Cleanup: Pausing player");
        art.pause(); // Explicitly pause

        if (art.video) {
          console.log("Cleanup: Removing video src and loading");
          art.video.removeAttribute("src"); // Remove source
          art.video.load(); // Force reload/reset state
        }

        if (currentHlsInstanceForCleanup) {
          console.log(
            "Cleanup: Destroying HLS instance specifically for ArtPlayer:",
            art.id,
          );
          currentHlsInstanceForCleanup.destroy();
          // If the global hlsInstanceRef still points to this one, nullify it.
          if (hlsInstanceRef.current === currentHlsInstanceForCleanup) {
            hlsInstanceRef.current = null;
          }
          currentHlsInstanceForCleanup = null; // Clear the closure variable
        } else if (hlsInstanceRef.current) {
          // Fallback: if currentHlsInstanceForCleanup wasn't set but global one exists,
          // it *might* be the one. This is less ideal but a safeguard.
          // The art.on('destroy') for HLS should have ideally handled this.
          console.warn(
            "Cleanup: currentHlsInstanceForCleanup was null, attempting to destroy hlsInstanceRef.current for ArtPlayer:",
            art.id,
          );
          hlsInstanceRef.current.destroy();
          hlsInstanceRef.current = null;
        }

        art.destroy(true);
        if (artInstanceRef.current === art) {
          artInstanceRef.current = null;
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, episodeInfoSignature, subOrDub, getInstance]);

  // --- Render ---
  return (
    <div
      className={cn(
        "relative w-full h-auto aspect-video min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] max-h-[500px] lg:max-h-[calc(100vh-150px)] bg-black overflow-hidden",
        rest.className ?? "",
      )}
    >
      <div ref={artContainerRef} className="h-full w-full">
        {!uri && (
          <div
            className="flex h-full w-full items-center justify-center bg-cover bg-center"
            style={{ backgroundImage: `url(${animeInfo.image})` }}
          >
            <Image
              width="60"
              height="60"
              src={loadingImage.src}
              alt="Loading..."
            />
          </div>
        )}
      </div>
      {seekFeedback && (
        <div
          aria-live="polite"
          className={`pointer-events-none absolute inset-y-0 z-40 flex w-1/3 items-center justify-center ${seekFeedback === "backward" ? "left-0" : "right-0"}`}
        >
          <div className="flex flex-col items-center gap-2 rounded-2xl bg-black/60 px-5 py-4 text-white shadow-lg backdrop-blur-sm">
            <span className="text-3xl font-black leading-none">{seekFeedback === "backward" ? "↶" : "↷"}</span>
            <span className="text-sm font-extrabold">{seekFeedback === "backward" ? "−10s" : "+10s"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default VideoPlayer;
