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
import { capitalizeWords } from "@/utils/capitalize";

/** A single track in the media queue. */
export interface MediaTrack {
  id: string;
  title: string;
  type: "audio" | "video" | "youtube";
  source: string; // object URL, direct stream URL, or youtube-nocookie embed URL
  youtubeId?: string;
  duration?: number;
  addedAt: number;
}

/** LocalStorage key for persisted stream presets (never media blobs). */
const PRESETS_KEY = "munyaka_media_presets";

/** Default stream presets shipped with the portal. */
const DEFAULT_PRESETS: MediaTrack[] = [
  {
    id: "preset-lofi-radio",
    title: "Lofi Hip Hop Radio",
    type: "audio",
    source: "https://www.youtube-nocookie.com/embed/jfKfPfyJRdk?autoplay=1",
    youtubeId: "jfKfPfyJRdk",
    addedAt: Date.now(),
  },
  {
    id: "preset-classical-radio",
    title: "Classical Study Radio",
    type: "audio",
    source: "https://www.youtube-nocookie.com/embed/e5TslYZp1qo?autoplay=1",
    youtubeId: "e5TslYZp1qo",
    addedAt: Date.now(),
  },
];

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

  // Provider-owned media elements: mounted once at the root so playback
  // persists seamlessly when navigating between pages.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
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
  const [presets, setPresets] = useState<MediaTrack[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PRESETS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setPresets(parsed);
      } else {
        setPresets(DEFAULT_PRESETS);
        localStorage.setItem(PRESETS_KEY, JSON.stringify(DEFAULT_PRESETS));
      }
    } catch {
      /* localStorage unavailable — non-fatal */
    }
  }, []);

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
    queueRef.current.forEach((t) => {
      if (t.type !== "youtube" && t.source.startsWith("blob:")) {
        URL.revokeObjectURL(t.source);
      }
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
    const el = audioRef.current ?? videoRef.current;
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

  // ── Drive the provider-owned media elements ───────────────────────────
  // These elements live at the root (outside route switches), so playback
  // continues seamlessly when the teacher navigates between modules.

  useEffect(() => {
    const track = queue[currentIndex];
    const audio = audioRef.current;
    const video = videoRef.current;
    if (!audio || !video) return;

    if (!track || track.type === "youtube") {
      audio.pause();
      video.pause();
      return;
    }

    const el = track.type === "video" ? video : audio;
    const other = track.type === "video" ? audio : video;
    other.pause();

    if (el.getAttribute("src") !== track.source) {
      el.src = track.source;
      el.load();
    }
    el.volume = isMuted ? 0 : volume;

    if (isPlaying) {
      el.play().catch(() => {
        /* Autoplay may be blocked until user interaction. */
      });
    } else {
      el.pause();
    }
  }, [queue, currentIndex, isPlaying, volume, isMuted]);

  // Wire native media events to context time/duration + auto-advance.
  useEffect(() => {
    const audio = audioRef.current;
    const video = videoRef.current;
    if (!audio || !video) return;

    const onTimeUpdate = (e: Event) => {
      const el = e.currentTarget as HTMLMediaElement;
      setCurrentTime(el.currentTime);
    };
    const onLoadedMetadata = (e: Event) => {
      const el = e.currentTarget as HTMLMediaElement;
      if (Number.isFinite(el.duration)) setDuration(el.duration);
    };
    const onEnded = () => {
      if (isLoopRef.current) {
        const el = audioRef.current ?? videoRef.current;
        if (el) {
          el.currentTime = 0;
          el.play().catch(() => {});
        }
        return;
      }
      nextTrack();
    };

    [audio, video].forEach((el) => {
      el.addEventListener("timeupdate", onTimeUpdate);
      el.addEventListener("loadedmetadata", onLoadedMetadata);
      el.addEventListener("ended", onEnded);
    });
    return () => {
      [audio, video].forEach((el) => {
        el.removeEventListener("timeupdate", onTimeUpdate);
        el.removeEventListener("loadedmetadata", onLoadedMetadata);
        el.removeEventListener("ended", onEnded);
      });
    };
  }, [nextTrack]);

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
    ]
  );

  return (
    <MediaPlayerContext.Provider value={value}>
      {children}
      {/* Persistent media elements — mounted once at the root so playback
          survives page navigation. Hidden; the MiniPlayer and the Media &
          Player page render their own visual previews. */}
      <audio ref={audioRef} preload="auto" className="hidden" aria-hidden="true" />
      <video ref={videoRef} preload="auto" playsInline className="hidden" aria-hidden="true" />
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
