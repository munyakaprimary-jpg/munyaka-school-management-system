"use client";

import React, {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useState,
  useEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { capitalizeWords } from "@/utils/capitalize";
import {
  saveDigitalHubMediaFile,
  getDigitalHubMediaBlob,
  deleteDigitalHubMedia,
} from "@/services/digitalHubMedia";

/** A single track in the media queue. */
export interface MediaTrack {
  id: string;
  title: string;
  type: "audio" | "video" | "youtube";
  source: string; // object URL, direct stream URL, or youtube-nocookie embed URL
  youtubeId?: string;
  duration?: number;
  addedAt: number;
  /**
   * Offline-first local files: the raw Blob lives in IndexedDB
   * (`digital_hub_media`) under this id; `source` is a fresh object URL
   * minted on demand and revoked on unmount/close. Only metadata
   * (id/title/type/mimeType/size/createdAt) is ever persisted.
   */
  mediaId?: string;
  mimeType?: string;
  size?: number;
}

/** LocalStorage key for persisted stream presets (never media blobs). */
const PRESETS_KEY = "munyaka_media_presets";

/** LocalStorage key for the persisted queue METADATA (never blobs/object URLs). */
const QUEUE_KEY = "munyaka_media_queue_v1";

/** Legacy hardcoded preset ids — purged on load so no sample media ships. */
const LEGACY_PRESET_IDS = new Set(["preset-lofi-radio", "preset-classical-radio"]);

/** Strip a track to its persistable metadata (no ephemeral object URLs). */
function toPersistedTrack(track: MediaTrack): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: track.id,
    title: track.title,
    type: track.type,
    addedAt: track.addedAt,
  };
  if (track.mediaId) {
    out.mediaId = track.mediaId;
    out.mimeType = track.mimeType || "";
    out.size = track.size || 0;
    // Local files resolve their source from IndexedDB on demand — the
    // persisted record never carries a (dead-after-reload) blob: URL.
    out.source = "";
  } else {
    out.source = track.source;
  }
  if (track.youtubeId) out.youtubeId = track.youtubeId;
  if (track.duration) out.duration = track.duration;
  return out;
}

function isPersistableTrack(raw: any): raw is MediaTrack {
  if (!raw || typeof raw !== "object") return false;
  if (typeof raw.id !== "string" || !raw.id) return false;
  if (raw.type !== "audio" && raw.type !== "video" && raw.type !== "youtube") return false;
  // Ephemeral blob: URLs die on reload — never resurrect them.
  if (typeof raw.source === "string" && raw.source.startsWith("blob:")) return false;
  return true;
}

interface MediaPlayerContextValue {
  /** Current queue of tracks. */
  queue: MediaTrack[];
  /** Index of the currently playing track. */
  currentIndex: number;
  /** Whether media is currently playing. */
  isPlaying: boolean;
  /** Current playback time in seconds. */
  currentTime: number;
  /** Total duration in seconds. */
  duration: number;
  /** Volume level (0-1). */
  volume: number;
  /** Whether audio is muted. */
  isMuted: boolean;
  /** Whether the video preview is expanded. */
  isVideoExpanded: boolean;
  /** Whether shuffle is enabled. */
  isShuffle: boolean;
  /** Whether loop is enabled. */
  isLoop: boolean;
  /** Whether the mini-player is minimized. */
  isMiniPlayerMinimized: boolean;
  /** The active track (or null). */
  currentTrack: MediaTrack | null;
  /** Whether any media is loaded/active. */
  isActive: boolean;
  /** Saved stream presets (persisted to localStorage only). */
  presets: MediaTrack[];

  /** Add a local file track (creates an object URL). */
  addLocalFile: (file: File) => void;
  /**
   * Add a previously uploaded Digital Hub library item to the queue.
   * The Blob is resolved from IndexedDB on demand (fresh object URL),
   * so playback works after a full page reload, fully offline.
   */
  addLibraryMedia: (mediaId: string) => Promise<void>;
  /** Add a YouTube or direct stream URL. */
  addUrl: (url: string) => void;
  /** Remove a track by id. */
  removeTrack: (id: string) => void;
  /** Reorder tracks (move from index to index). */
  reorderTrack: (fromIndex: number, toIndex: number) => void;
  /** Play/pause toggle. */
  togglePlay: () => void;
  /** Play a specific track index. */
  playTrack: (index: number) => void;
  /** Next track. */
  nextTrack: () => void;
  /** Previous track. */
  prevTrack: () => void;
  /** Set volume (0-1). */
  setVolume: (volume: number) => void;
  /** Toggle mute. */
  toggleMute: () => void;
  /** Toggle loop. */
  toggleLoop: () => void;
  /** Toggle shuffle. */
  toggleShuffle: () => void;
  /** Toggle video preview expanded state. */
  toggleVideoPreview: () => void;
  /** Toggle mini-player minimized state. */
  toggleMiniPlayer: () => void;
  /** Clear the whole queue. */
  clearQueue: () => void;
  /** Seek the active media element to a time in seconds. */
  seekTo: (time: number) => void;
  /** Update playback time (called by the media element). */
  setPlaybackTime: (time: number) => void;
  /** Update duration (called by the media element). */
  setPlaybackDuration: (duration: number) => void;
  /** Save a stream preset (localStorage only). */
  addPreset: (track: MediaTrack) => void;
  /** Remove a saved stream preset. */
  removePreset: (id: string) => void;
  /**
   * Register/unregister a DOM host for the single shared media element.
   * The Media & Player stage ("stage") and the floating mini-player
   * ("mini") take turns hosting the one `<video>`/`<audio>` element via
   * a portal, so there is never more than one media element in the DOM
   * and playback position is preserved when it moves between hosts.
   */
  registerMediaHost: (id: string, el: HTMLElement | null) => void;
}

const MediaPlayerContext = createContext<MediaPlayerContextValue | null>(null);

export function MediaPlayerProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [queue, setQueue] = useState<MediaTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoExpanded, setIsVideoExpanded] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isLoop, setIsLoop] = useState(false);
  const [isMiniPlayerMinimized, setIsMiniPlayerMinimized] = useState(false);

  // ── Single shared media element ───────────────────────────────────────
  // Exactly ONE `<video>` or `<audio>` element exists in the DOM at any
  // time. It is rendered by the provider and portaled into whichever host
  // is active: the Media & Player stage, the floating mini-player, or a
  // hidden fallback container (when no surface is showing video). Moving
  // hosts never remounts the node, so play/pause/currentTime/volume stay
  // perfectly in sync — no frozen duplicate frames.
  const mediaElRef = useRef<HTMLMediaElement | null>(null);
  const [mediaEl, setMediaEl] = useState<HTMLMediaElement | null>(null);
  const mediaRefCallback = useCallback((el: HTMLMediaElement | null) => {
    mediaElRef.current = el;
    setMediaEl(el);
  }, []);

  const [fallbackHost, setFallbackHost] = useState<HTMLElement | null>(null);
  const [mediaHost, setMediaHost] = useState<{ id: string; el: HTMLElement } | null>(null);

  const registerMediaHost = useCallback((id: string, el: HTMLElement | null) => {
    setMediaHost((prev) => {
      if (el) return { id, el };
      // A host unmounted — only clear if it is the currently active host,
      // so a stale unregister can never evict a freshly registered host.
      return prev && prev.id === id ? null : prev;
    });
  }, []);

  const savedVolumeRef = useRef(1);

  // Synchronous mirrors so callbacks never read stale state.
  const queueRef = useRef<MediaTrack[]>([]);
  const currentIndexRef = useRef(0);
  const isShuffleRef = useRef(false);
  const isLoopRef = useRef(false);
  const isPlayingRef = useRef(false);
  const volumeRef = useRef(1);
  const isMutedRef = useRef(false);

  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { currentIndexRef.current = currentIndex; }, [currentIndex]);
  useEffect(() => { isShuffleRef.current = isShuffle; }, [isShuffle]);
  useEffect(() => { isLoopRef.current = isLoop; }, [isLoop]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  useEffect(() => { isMutedRef.current = isMuted; }, [isMuted]);

  // Persist stream presets to localStorage (never media files/blobs).
  // No hardcoded sample presets ship with the portal: an untouched
  // store is a clean `[]`, and legacy seeded presets are purged.
  const [presets, setPresets] = useState<MediaTrack[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const clean = parsed.filter(
            (p: any) => p && typeof p.id === "string" && !LEGACY_PRESET_IDS.has(p.id),
          );
          setPresets(clean);
          if (clean.length !== parsed.length) {
            localStorage.setItem(PRESETS_KEY, JSON.stringify(clean));
          }
        }
      }
    } catch {
      /* localStorage unavailable — non-fatal */
    }
  }, []);

  // ── Reload-safe queue hydration ─────────────────────────────────────
  // The queue persists as METADATA ONLY. On boot, local tracks have
  // their Blobs re-resolved from IndexedDB and a fresh object URL is
  // minted on demand — so a teacher's uploaded lesson still plays
  // after a full page reload, fully offline. Tracks whose Blob is
  // gone (e.g. metadata synced from another device) stay listed with
  // an empty source and simply cannot play on this device.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const raw = localStorage.getItem(QUEUE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        const stored = parsed.filter(isPersistableTrack);
        if (stored.length === 0) return;
        const resolved: MediaTrack[] = [];
        for (const t of stored) {
          if (t.mediaId) {
            const blob = await getDigitalHubMediaBlob(t.mediaId);
            resolved.push({
              ...t,
              source: blob ? URL.createObjectURL(blob) : "",
            });
          } else {
            resolved.push(t);
          }
        }
        if (cancelled || resolved.length === 0) return;
        queueRef.current = resolved;
        setQueue(resolved);
      } catch {
        /* queue hydration is best-effort — the player still boots clean */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist queue metadata on every change (never blobs/object URLs).
  useEffect(() => {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.map(toPersistedTrack)));
    } catch {
      /* quota — queue persistence is best-effort */
    }
  }, [queue]);

  const currentTrack = queue[currentIndex] ?? null;
  const isActive = queue.length > 0;

  // ── Playback control helpers ──────────────────────────────────────────

  const playTrack = useCallback((index: number) => {
    const q = queueRef.current;
    if (index < 0 || index >= q.length) return;
    setCurrentIndex(index);
    currentIndexRef.current = index;
    setIsPlaying(true);
    isPlayingRef.current = true;
    setCurrentTime(0);
  }, []);

  const nextTrack = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;
    if (isShuffleRef.current) {
      playTrack(Math.floor(Math.random() * q.length));
      return;
    }
    const next = currentIndexRef.current + 1;
    if (next >= q.length) {
      if (isLoopRef.current) playTrack(0);
      return;
    }
    playTrack(next);
  }, [playTrack]);

  const prevTrack = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;
    if (isShuffleRef.current) {
      playTrack(Math.floor(Math.random() * q.length));
      return;
    }
    const prev = currentIndexRef.current - 1;
    if (prev < 0) {
      if (isLoopRef.current) playTrack(q.length - 1);
      return;
    }
    playTrack(prev);
  }, [playTrack]);

  const togglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      isPlayingRef.current = !prev;
      return !prev;
    });
  }, []);

  // ── Queue management ──────────────────────────────────────────────────

  const addLocalFile = useCallback((file: File) => {
    const objectUrl = URL.createObjectURL(file);
    const type = file.type.startsWith("video/") ? "video" : "audio";
    const track: MediaTrack = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: file.name.replace(/\.[^/.]+$/, "") || "Untitled",
      type,
      source: objectUrl,
      addedAt: Date.now(),
    };
    const wasEmpty = queueRef.current.length === 0;
    queueRef.current = [...queueRef.current, track];
    setQueue(queueRef.current);
    if (wasEmpty) playTrack(0);
    // Offline-first persistence: park the Blob in IndexedDB and stamp
    // the track with its media id so the queue survives a reload.
    // Instant local playback above never waits on storage.
    void saveDigitalHubMediaFile(file)
      .then((meta) => {
        const next = queueRef.current.map((t) =>
          t.id === track.id
            ? { ...t, mediaId: meta.id, mimeType: meta.mimeType, size: meta.size }
            : t,
        );
        queueRef.current = next;
        setQueue(next);
      })
      .catch(() => {
        /* IDB unavailable — track still plays this session via object URL */
      });
  }, [playTrack]);

  const addLibraryMedia = useCallback(async (mediaId: string) => {
    if (!mediaId) return;
    // Already queued? Just play it.
    const existingIndex = queueRef.current.findIndex((t) => t.mediaId === mediaId);
    if (existingIndex >= 0) {
      playTrack(existingIndex);
      return;
    }
    const blob = await getDigitalHubMediaBlob(mediaId);
    if (!blob) return;
    const type: MediaTrack["type"] = blob.type.startsWith("video/")
      ? "video"
      : blob.type.startsWith("audio/")
        ? "audio"
        : "video";
    const track: MediaTrack = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: "Digital Hub Media",
      type,
      source: URL.createObjectURL(blob),
      mediaId,
      mimeType: blob.type,
      size: blob.size,
      addedAt: Date.now(),
    };
    const wasEmpty = queueRef.current.length === 0;
    queueRef.current = [...queueRef.current, track];
    setQueue(queueRef.current);
    if (wasEmpty) playTrack(0);
  }, [playTrack]);

  const addUrl = useCallback((url: string) => {
    const trimmed = url.trim();
    if (!trimmed) return;

    const youtubeId = extractYouTubeId(trimmed);
    if (youtubeId) {
      const track: MediaTrack = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: `YouTube: ${youtubeId}`,
        type: "youtube",
        source: `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1`,
        youtubeId,
        addedAt: Date.now(),
      };
      const wasEmpty = queueRef.current.length === 0;
      queueRef.current = [...queueRef.current, track];
      setQueue(queueRef.current);
      if (wasEmpty) playTrack(0);
      return;
    }

    // Direct audio/video stream URL (e.g. .mp3, .mp4, radio stream).
    const lower = trimmed.toLowerCase();
    const isAudio =
      lower.endsWith(".mp3") ||
      lower.endsWith(".wav") ||
      lower.endsWith(".ogg") ||
      lower.includes("stream") ||
      lower.includes("icecast") ||
      lower.includes("shoutcast");
    const type = isAudio ? "audio" : "video";
    const track: MediaTrack = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: capitalizeWords(trimmed.split("/").pop() || "Stream") || "Stream",
      type,
      source: trimmed,
      addedAt: Date.now(),
    };
    const wasEmpty = queueRef.current.length === 0;
    queueRef.current = [...queueRef.current, track];
    setQueue(queueRef.current);
    if (wasEmpty) playTrack(0);
  }, [playTrack]);

  const removeTrack = useCallback((id: string) => {
    const prev = queueRef.current;
    const removed = prev.find((t) => t.id === id);
    if (!removed) return;
    if (removed.type !== "youtube" && removed.source.startsWith("blob:")) {
      URL.revokeObjectURL(removed.source);
    }
    // Removing the last queue reference to a library file also deletes
    // its IndexedDB Blob + metadata, so the Digital Hub library and
    // the player queue can never drift apart.
    if (removed.mediaId && !prev.some((t) => t.id !== id && t.mediaId === removed.mediaId)) {
      void deleteDigitalHubMedia(removed.mediaId).catch(() => {});
    }
    const filtered = prev.filter((t) => t.id !== id);
    queueRef.current = filtered;
    setQueue(filtered);

    const curr = currentIndexRef.current;
    let nextIndex = curr;
    if (filtered.length === 0) {
      nextIndex = 0;
      setIsPlaying(false);
      isPlayingRef.current = false;
    } else if (curr >= filtered.length) {
      nextIndex = filtered.length - 1;
    } else {
      const currentId = prev[curr]?.id;
      if (currentId) {
        const found = filtered.findIndex((t) => t.id === currentId);
        nextIndex = found >= 0 ? found : Math.min(curr, filtered.length - 1);
      } else {
        nextIndex = Math.min(curr, filtered.length - 1);
      }
    }
    setCurrentIndex(nextIndex);
    currentIndexRef.current = nextIndex;
  }, []);

  const reorderTrack = useCallback((fromIndex: number, toIndex: number) => {
    const next = [...queueRef.current];
    if (fromIndex < 0 || fromIndex >= next.length || toIndex < 0 || toIndex >= next.length) return;
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    queueRef.current = next;
    setQueue(next);
    setCurrentIndex((curr) => {
      const adjusted =
        curr === fromIndex ? toIndex : curr === toIndex ? fromIndex : curr;
      currentIndexRef.current = adjusted;
      return adjusted;
    });
  }, []);

  const clearQueue = useCallback(() => {
    const mediaIds = new Set<string>();
    queueRef.current.forEach((t) => {
      if (t.type !== "youtube" && t.source.startsWith("blob:")) {
        URL.revokeObjectURL(t.source);
      }
      if (t.mediaId) mediaIds.add(t.mediaId);
    });
    // Clearing the queue also clears the offline library files it owned.
    mediaIds.forEach((mediaId) => {
      void deleteDigitalHubMedia(mediaId).catch(() => {});
    });
    queueRef.current = [];
    setQueue([]);
    setCurrentIndex(0);
    currentIndexRef.current = 0;
    setIsPlaying(false);
    isPlayingRef.current = false;
    setCurrentTime(0);
    setDuration(0);
  }, []);

  // ── Volume / mute ─────────────────────────────────────────────────────

  const setVolume = useCallback((vol: number) => {
    const v = Math.max(0, Math.min(1, vol));
    setVolumeState(v);
    volumeRef.current = v;
    savedVolumeRef.current = v;
    setIsMuted(false);
    isMutedRef.current = false;
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      if (!prev) {
        savedVolumeRef.current = volumeRef.current;
      }
      isMutedRef.current = !prev;
      return !prev;
    });
  }, []);

  const seekTo = useCallback((time: number) => {
    const el = mediaElRef.current;
    if (el) {
      try {
        el.currentTime = time;
      } catch {
        /* media not ready yet */
      }
    }
    setCurrentTime(time);
  }, []);

  // ── Presets ───────────────────────────────────────────────────────────

  const addPreset = useCallback((track: MediaTrack) => {
    setPresets((prev) => {
      const next = [...prev, track];
      try {
        localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
      } catch {
        /* non-fatal */
      }
      return next;
    });
  }, []);

  const removePreset = useCallback((id: string) => {
    setPresets((prev) => {
      const next = prev.filter((t) => t.id !== id);
      try {
        localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
      } catch {
        /* non-fatal */
      }
      return next;
    });
  }, []);

  // ── Drive the single shared media element ─────────────────────────────
  // The element lives at the root (outside route switches) and is portaled
  // into the active host, so playback continues seamlessly when the
  // teacher navigates between modules or the element moves hosts.

  useEffect(() => {
    if (!mediaEl) return;
    const track = queue[currentIndex];
    if (!track || track.type === "youtube") {
      mediaEl.pause();
      return;
    }
    // Local track whose Blob is not on this device (metadata-only):
    // never point the element at an empty/dead source.
    if (!track.source) {
      mediaEl.pause();
      return;
    }

    if (mediaEl.getAttribute("src") !== track.source) {
      mediaEl.src = track.source;
      mediaEl.load();
    }
    mediaEl.volume = isMuted ? 0 : volume;

    if (isPlaying) {
      mediaEl.play().catch(() => {
        /* Autoplay may be blocked until user interaction. */
      });
    } else {
      mediaEl.pause();
    }
  }, [mediaEl, queue, currentIndex, isPlaying, volume, isMuted]);

  // Wire native media events to context time/duration + auto-advance.
  useEffect(() => {
    if (!mediaEl) return;

    const onTimeUpdate = () => {
      setCurrentTime(mediaEl.currentTime);
    };
    const onLoadedMetadata = () => {
      if (Number.isFinite(mediaEl.duration)) setDuration(mediaEl.duration);
    };
    const onEnded = () => {
      if (isLoopRef.current) {
        mediaEl.currentTime = 0;
        mediaEl.play().catch(() => {});
        return;
      }
      nextTrack();
    };

    mediaEl.addEventListener("timeupdate", onTimeUpdate);
    mediaEl.addEventListener("loadedmetadata", onLoadedMetadata);
    mediaEl.addEventListener("ended", onEnded);
    return () => {
      mediaEl.removeEventListener("timeupdate", onTimeUpdate);
      mediaEl.removeEventListener("loadedmetadata", onLoadedMetadata);
      mediaEl.removeEventListener("ended", onEnded);
    };
  }, [mediaEl, nextTrack]);

  // ── Cleanup on unmount ────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      queueRef.current.forEach((t) => {
        if (t.type !== "youtube" && t.source.startsWith("blob:")) {
          URL.revokeObjectURL(t.source);
        }
      });
    };
  }, []);

  const value = useMemo<MediaPlayerContextValue>(
    () => ({
      queue,
      currentIndex,
      isPlaying,
      currentTime,
      duration,
      volume,
      isMuted,
      isVideoExpanded,
      isShuffle,
      isLoop,
      isMiniPlayerMinimized,
      currentTrack,
      isActive,
      addLocalFile,
      addLibraryMedia,
      addUrl,
      removeTrack,
      reorderTrack,
      togglePlay,
      playTrack,
      nextTrack,
      prevTrack,
      setVolume,
      toggleMute,
      toggleLoop: () => {
        setIsLoop((p) => {
          isLoopRef.current = !p;
          return !p;
        });
      },
      toggleShuffle: () => {
        setIsShuffle((p) => {
          isShuffleRef.current = !p;
          return !p;
        });
      },
      toggleVideoPreview: () => setIsVideoExpanded((p) => !p),
      toggleMiniPlayer: () => setIsMiniPlayerMinimized((p) => !p),
      clearQueue,
      seekTo,
      setPlaybackTime: setCurrentTime,
      setPlaybackDuration: setDuration,
      addPreset,
      removePreset,
      presets,
      registerMediaHost,
    }),
    [
      queue,
      currentIndex,
      isPlaying,
      currentTime,
      duration,
      volume,
      isMuted,
      isVideoExpanded,
      isShuffle,
      isLoop,
      isMiniPlayerMinimized,
      currentTrack,
      isActive,
      addLocalFile,
      addLibraryMedia,
      addUrl,
      removeTrack,
      reorderTrack,
      togglePlay,
      playTrack,
      nextTrack,
      prevTrack,
      setVolume,
      toggleMute,
      clearQueue,
      seekTo,
      addPreset,
      removePreset,
      presets,
      registerMediaHost,
    ]
  );

  // The one and only media element. Tag follows the active track type;
  // YouTube tracks render no element here (hosts render their own iframe).
  const mediaElement =
    currentTrack && currentTrack.type !== "youtube" ? (
      currentTrack.type === "video" ? (
        <video
          ref={mediaRefCallback}
          className="w-full h-full object-contain"
          preload="auto"
          playsInline
          controls
        />
      ) : (
        <audio ref={mediaRefCallback} className="hidden" preload="auto" aria-hidden="true" />
      )
    ) : null;

  // Always portal (even into the hidden fallback) so the element's fiber
  // never changes type — React moves the same DOM node between hosts
  // without remounting, preserving playback position and state.
  const activeHost = mediaHost?.el ?? fallbackHost;

  return (
    <MediaPlayerContext.Provider value={value}>
      {children}
      <div ref={setFallbackHost} className="hidden" aria-hidden="true" />
      {activeHost ? createPortal(mediaElement, activeHost) : null}
    </MediaPlayerContext.Provider>
  );
}

export function useMediaPlayer() {
  const ctx = useContext(MediaPlayerContext);
  if (!ctx) {
    throw new Error("useMediaPlayer must be used within a MediaPlayerProvider");
  }
  return ctx;
}

/** Extract a YouTube video id from watch?v=, youtu.be/, or embed URLs. */
export function extractYouTubeId(url: string): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtu.be")) {
      return u.pathname.slice(1) || undefined;
    }
    if (u.hostname.includes("youtube.com")) {
      const v = u.searchParams.get("v");
      if (v) return v;
      const m = u.pathname.match(/\/embed\/([\w-]+)/);
      if (m) return m[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}
