"use client";

/**
 * DigitalLiteracyVideos
 * ---------------------
 * Upgraded screen that lets learners find videos faster:
 *
 *   - Real-time search bar (with magnifier icon + clear button)
 *   - Category filter pills (All, Basics, Safety, Productivity, ...)
 *   - Source toggle: Curated Library ⇆ YouTube Live Search
 *   - Empty state with "Clear Search" CTA
 *   - Loading skeletons + error message for the YouTube tab
 *   - Refresh Library button re-fetches the underlying list
 *
 * Filtering and YouTube API logic live in `useVideoSearch` so this file
 * stays focused on UI/UX.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import BackButton from "@/components/ui/BackButton";
import SafeVideoPlayer from "@/components/media/SafeVideoPlayer";
import { buildSourcesFromUrl } from "@/components/media/videoSources";
import {
  BookOpen,
  Clock,
  Globe,
  Library as LibraryIcon,
  RefreshCw,
  Search,
  SearchX,
  Sparkles,
  Upload,
  Loader2,
  X,
  Lock,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  useVideoSearch,
  type VideoResource,
  type YouTubeVideo,
} from "@/hooks/useVideoSearch";
import {
  readDigitalHubMediaMeta,
  saveDigitalHubMediaFile,
  deleteDigitalHubMedia,
  resolveDigitalHubMediaPlayback,
  formatMediaSize,
  DIGITAL_HUB_MEDIA_CHANGED_EVENT,
  type DigitalHubMediaMeta,
} from "@/services/digitalHubMedia";
import { verifyActiveAdminPassword } from "@/services/adminCredentials";
import { toast } from "sonner";

/**
 * The curated library starts EMPTY (`[]`) — no hardcoded sample
 * videos, posters, or placeholder media ship with the portal.
 * Teachers populate it by uploading real files (stored offline in
 * IndexedDB via digitalHubMedia); uploaded videos are merged into
 * this list at runtime by `useTeacherUploads` below.
 */
const videoResources: VideoResource[] = [];

const CATEGORIES = [
  "All",
  "Basics",
  "Safety",
  "Productivity",
  "Communication",
  "Critical Thinking",
  "Device Maintenance",
];

// Optional: wire up a real key from env in a future build.
// When undefined, the YouTube tab is hidden and only the curated library shows.
const YOUTUBE_API_KEY: string | undefined = undefined;

/**
 * Teacher uploads from the offline Digital Hub library, mapped into
 * the VideoResource shape. Cards carry METADATA ONLY (no object URL):
 * the Blob is resolved from IndexedDB and a fresh object URL minted
 * when the teacher actually opens the video — never eagerly, so no
 * URL can be revoked out from under a rendered card or modal.
 */
function useTeacherUploads() {
  const [uploads, setUploadsState] = useState<DigitalHubMediaMeta[]>(() => readDigitalHubMediaMeta());
  const setUploads = useCallback(
    (updater: DigitalHubMediaMeta[] | ((prev: DigitalHubMediaMeta[]) => DigitalHubMediaMeta[])) => {
      setUploadsState((prev) =>
        typeof updater === "function"
          ? (updater as (p: DigitalHubMediaMeta[]) => DigitalHubMediaMeta[])(prev)
          : updater,
      );
    },
    [],
  );
  useEffect(() => {
    const refresh = () => setUploads(readDigitalHubMediaMeta());
    refresh();
    window.addEventListener(DIGITAL_HUB_MEDIA_CHANGED_EVENT, refresh);
    window.addEventListener("munyaka:data-changed", refresh as EventListener);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(DIGITAL_HUB_MEDIA_CHANGED_EVENT, refresh);
      window.removeEventListener("munyaka:data-changed", refresh as EventListener);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return { uploads, setUploads };
}

const DigitalLiteracyVideos = () => {
  const { uploads: teacherUploads, setUploads } = useTeacherUploads();
  const [isUploading, setIsUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // ── Admin password gate for uploads ───────────────────────────────
  // Clicking "Upload Media" opens this prompt FIRST; the file picker
  // only opens after the password verifies against the school's
  // configured admin password (Security & Authentication settings —
  // `verifyActiveAdminPassword` reads it fresh at call time, with the
  // built-in default applying only until an admin saves their own).
  // Nothing is written to IndexedDB or localStorage before a
  // successful verification, and browsing/watching existing videos
  // is never gated.
  const [isUploadGateOpen, setIsUploadGateOpen] = useState(false);
  const [uploadGatePassword, setUploadGatePassword] = useState("");
  const [uploadGateError, setUploadGateError] = useState<string | null>(null);
  const uploadGateInputRef = useRef<HTMLInputElement | null>(null);

  const openUploadGate = useCallback(() => {
    setUploadGatePassword("");
    setUploadGateError(null);
    setIsUploadGateOpen(true);
  }, []);

  const closeUploadGate = useCallback(() => {
    setIsUploadGateOpen(false);
    setUploadGatePassword("");
    setUploadGateError(null);
  }, []);

  const verifyUploadGate = useCallback(() => {
    if (!verifyActiveAdminPassword(uploadGatePassword)) {
      setUploadGateError("Incorrect admin password. Upload cancelled — nothing was saved.");
      setUploadGatePassword("");
      uploadGateInputRef.current?.focus();
      return;
    }
    closeUploadGate();
    uploadInputRef.current?.click();
  }, [uploadGatePassword, closeUploadGate]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    setIsUploading(true);
    let saved = 0;
    try {
      for (const file of files) {
        await saveDigitalHubMediaFile(file);
        saved += 1;
      }
      if (saved > 0) toast.success(`Saved ${saved} file(s) — available offline, even after a reload.`);
    } catch {
      toast.error("Could not save one or more files on this device.");
    } finally {
      setIsUploading(false);
    }
  };

  // Metadata-only cards for uploaded videos. The playable object URL
  // is resolved from IndexedDB at modal-open time (see below) — cards
  // never hold (and can never lose) a blob: URL.
  const uploadResources = useMemo<VideoResource[]>(
    () =>
      teacherUploads
        .filter((m) => m.type === "video")
        .map((m) => ({
          id: m.id,
          title: m.title,
          description: `${formatMediaSize(m.size)} • Saved on this device (offline)`,
          duration: "",
          category: "Basics",
          thumbnail: "",
          videoUrl: "",
          mimeType: m.mimeType,
        })),
    [teacherUploads],
  );
  const {
    filteredLibrary,
    youtubeResults,
    youtubeLoading,
    youtubeError,
    activeCategory,
    setActiveCategory,
    searchQuery,
    setSearchQuery,
    sourceTab,
    setSourceTab,
    refresh,
    isRefreshing,
    noResults,
    youtubeDisabled,
  } = useVideoSearch({
    library: [...videoResources, ...uploadResources],
    categories: CATEGORIES,
    youtubeApiKey: YOUTUBE_API_KEY,
  });

  const [selectedVideo, setSelectedVideo] = useState<
    VideoResource | YouTubeVideo | null
  >(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleWatchVideo = useCallback(
    (video: VideoResource | YouTubeVideo) => {
      setSelectedVideo(video);
      setIsModalOpen(true);
    },
    [],
  );

  const handleCloseModal = useCallback(() => {
    setIsModalOpen(false);
    setSelectedVideo(null);
  }, []);

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    setActiveCategory("All");
  }, [setSearchQuery, setActiveCategory]);

  // ── Unified cascading delete ──────────────────────────────────────
  // Same single delete path as the Media Library trash icon: tombstone
  // + queued remote delete, IndexedDB Blob removal (awaited), and the
  // localStorage mirror scrub — so the item also disappears from the
  // Digital Hub "Media Library" count immediately and can never be
  // resurrected by a later "Sync Now". Optimistic local removal keeps
  // this grid in sync without a refresh.
  const handleDeleteVideo = useCallback(async (video: VideoResource | YouTubeVideo) => {
    const title = video.title;
    setUploads((prev) => prev.filter((m) => m.id !== video.id));
    if (selectedVideo?.id === video.id) {
      setIsModalOpen(false);
      setSelectedVideo(null);
    }
    await deleteDigitalHubMedia(video.id);
    toast.success(`Removed "${title}" — deleted from the Media Library too.`);
  }, [selectedVideo?.id]);

  // ── Offline playback resolution ───────────────────────────────────
  // When a locally saved video is opened, look its Blob up in
  // IndexedDB and mint a FRESH object URL — and only render the
  // player once that lookup settles. The "no playable sources"
  // error state is never shown while resolution is still pending,
  // and the URL is revoked when the modal closes or the video
  // changes. A missing Blob (metadata synced from another device)
  // surfaces a clear, honest message instead of a dead player.
  const isLocalVideo = Boolean(
    selectedVideo && "mimeType" in selectedVideo && selectedVideo.mimeType,
  );
  const [localPlayback, setLocalPlayback] = useState<{
    url: string;
    mimeType: string;
  } | null>(null);
  const [localResolving, setLocalResolving] = useState(false);
  const [localMissing, setLocalMissing] = useState(false);
  const [codecError, setCodecError] = useState<string | null>(null);

  useEffect(() => {
    if (!isModalOpen || !selectedVideo || !isLocalVideo) {
      setLocalPlayback(null);
      setLocalMissing(false);
      setCodecError(null);
      setLocalResolving(false);
      return;
    }
    let cancelled = false;
    let mintedUrl: string | null = null;
    setLocalResolving(true);
    setLocalMissing(false);
    setCodecError(null);
    setLocalPlayback(null);
    void resolveDigitalHubMediaPlayback(
      selectedVideo.id,
      "mimeType" in selectedVideo ? selectedVideo.mimeType : undefined,
    ).then((resolved) => {
      if (cancelled) {
        if (resolved) URL.revokeObjectURL(resolved.url);
        return;
      }
      if (resolved) {
        mintedUrl = resolved.url;
        setLocalPlayback(resolved);
      } else {
        setLocalMissing(true);
      }
      setLocalResolving(false);
    });
    return () => {
      cancelled = true;
      if (mintedUrl) URL.revokeObjectURL(mintedUrl);
    };
  }, [isModalOpen, selectedVideo?.id, isLocalVideo]);

  const sources = useMemo(() => {
    if (isLocalVideo) {
      return localPlayback
        ? [{ url: localPlayback.url, mime: localPlayback.mimeType || "video/mp4" }]
        : [];
    }
    return buildSourcesFromUrl(selectedVideo?.videoUrl ?? "");
  }, [isLocalVideo, localPlayback, selectedVideo?.videoUrl]);

  const visibleVideos: Array<VideoResource | YouTubeVideo> =
    sourceTab === "library" ? filteredLibrary : youtubeResults;

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 action-bar">
        <div className="flex items-center gap-3">
          <BackButton fallback="/digital-hub" />
          <div>
            <h1 className="text-3xl font-black tracking-tight text-slate-900">
              Digital Literacy Videos
            </h1>
            <p className="text-muted-foreground font-medium">
              Videos uploaded by teachers on this device — stored offline and ready after a reload.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            accept="video/*,audio/*,image/*,.pdf"
            onChange={handleUpload}
            className="sr-only"
            data-testid="literacy-upload-input"
          />
          <Button
            variant="outline"
            size="sm"
            onClick={openUploadGate}
            disabled={isUploading}
            className="rounded-xl border-slate-200 text-slate-600 hover:bg-slate-100 h-10"
            data-testid="literacy-upload-button"
          >
            {isUploading ? <Loader2 size={16} className="mr-2 animate-spin" /> : <Upload size={16} className="mr-2" />}
            {isUploading ? "Saving…" : "Upload Media"}
          </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={isRefreshing}
          className="rounded-xl border-slate-200 text-slate-600 hover:bg-slate-100 h-10"
        >
          <RefreshCw
            size={16}
            className={cn("mr-2", isRefreshing && "animate-spin text-indigo-600")}
          />
          {isRefreshing ? "Syncing..." : "Refresh Library"}
        </Button>
        </div>
      </div>

      {/* Search + Filter Controls */}
      <div className="space-y-4">
        {/* Search bar */}
        <div className="relative w-full">
          <Search
            size={18}
            className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            aria-hidden
          />
          <Input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              sourceTab === "library"
                ? "Search the curated library…"
                : "Search live videos on YouTube…"
            }
            className="w-full h-12 pl-12 pr-12 rounded-2xl border-slate-200 bg-white shadow-sm focus-visible:ring-2 focus-visible:ring-indigo-500/30 focus-visible:border-indigo-500 text-base"
            aria-label="Search videos"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <X size={16} />
            </button>
          )}
        </div>

        {/* Source tab switcher (only when YouTube is configured) */}
        {!youtubeDisabled && (
          <div className="inline-flex p-1 bg-slate-100 rounded-xl gap-1">
            <button
              type="button"
              onClick={() => setSourceTab("library")}
              className={cn(
                "flex items-center gap-2 px-4 h-9 rounded-lg text-sm font-bold transition-all",
                sourceTab === "library"
                  ? "bg-white text-indigo-600 shadow-sm"
                  : "text-slate-600 hover:text-slate-900",
              )}
            >
              <LibraryIcon size={15} />
              Curated Library
            </button>
            <button
              type="button"
              onClick={() => setSourceTab("youtube")}
              className={cn(
                "flex items-center gap-2 px-4 h-9 rounded-lg text-sm font-bold transition-all",
                sourceTab === "youtube"
                  ? "bg-white text-rose-600 shadow-sm"
                  : "text-slate-600 hover:text-slate-900",
              )}
            >
              <Globe size={15} />
              YouTube Live
            </button>
          </div>
        )}

        {/* Category pills */}
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide">
          {CATEGORIES.map((cat) => {
            const isActive = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={cn(
                  "shrink-0 inline-flex items-center px-4 h-9 rounded-full text-sm font-bold border transition-all active:scale-95",
                  isActive
                    ? "bg-slate-900 text-white border-slate-900 shadow-sm"
                    : "bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50",
                )}
                aria-pressed={isActive}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Result count (subtle) */}
      <div className="flex items-center justify-between -mt-2">
        <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
          {sourceTab === "library"
            ? `${filteredLibrary.length} curated video${filteredLibrary.length === 1 ? "" : "s"}`
            : youtubeLoading
              ? "Searching YouTube…"
              : `${youtubeResults.length} live result${youtubeResults.length === 1 ? "" : "s"}`}
        </p>
        {(searchQuery || activeCategory !== "All") && (
          <button
            type="button"
            onClick={clearSearch}
            className="text-xs font-bold text-indigo-600 hover:text-indigo-700 hover:underline"
          >
            Reset filters
          </button>
        )}
      </div>

      {/* Loading skeletons (YouTube only) */}
      {sourceTab === "youtube" && youtubeLoading && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {Array.from({ length: 6 }).map((_, i) => (
            <Card
              key={`skeleton-${i}`}
              className="border-none shadow-md rounded-[2rem] overflow-hidden bg-white"
            >
              <div className="aspect-video bg-slate-100 animate-pulse" />
              <CardHeader className="p-6 pb-2">
                <div className="h-3 w-16 bg-slate-100 rounded-full animate-pulse mb-3" />
                <div className="h-5 w-3/4 bg-slate-100 rounded-lg animate-pulse" />
              </CardHeader>
              <CardContent className="p-6 pt-2">
                <div className="space-y-2 mb-4">
                  <div className="h-3 w-full bg-slate-100 rounded animate-pulse" />
                  <div className="h-3 w-5/6 bg-slate-100 rounded animate-pulse" />
                </div>
                <div className="h-11 w-full bg-slate-100 rounded-xl animate-pulse" />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* YouTube error state */}
      {sourceTab === "youtube" && youtubeError && !youtubeLoading && (
        <div className="flex flex-col items-center justify-center text-center py-16 px-6 rounded-[2rem] bg-rose-50 border border-rose-100">
          <div className="w-14 h-14 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mb-4">
            <SearchX size={26} />
          </div>
          <h3 className="text-lg font-black text-rose-900">
            YouTube search failed
          </h3>
          <p className="text-sm text-rose-700 max-w-md mt-1">{youtubeError}</p>
          <Button
            onClick={refresh}
            variant="outline"
            className="mt-5 rounded-xl border-rose-200 text-rose-700 hover:bg-rose-100 font-bold"
          >
            <RefreshCw size={16} className="mr-2" /> Try Again
          </Button>
        </div>
      )}

      {/* Empty state — clean `[]` library (no sample media) or no search hits */}
      {sourceTab === "library" && filteredLibrary.length === 0 && (
        <div
          className="flex flex-col items-center justify-center text-center py-16 px-6 rounded-[2rem] bg-slate-50 border-2 border-dashed border-slate-200"
          data-testid="literacy-empty"
        >
          <div className="w-16 h-16 rounded-full bg-white text-slate-400 flex items-center justify-center mb-4 shadow-sm">
            <SearchX size={28} />
          </div>
          <h3 className="text-xl font-black text-slate-900">
            {searchQuery || activeCategory !== "All"
              ? "No videos found matching your search"
              : "No videos uploaded yet"}
          </h3>
          <p className="text-sm text-slate-500 max-w-sm mt-1">
            {searchQuery || activeCategory !== "All"
              ? "Try a different keyword or pick another category from the filter row above."
              : "This library starts empty. Upload a lesson video and it will be stored on this device — ready to play offline, even after a reload."}
          </p>
          {searchQuery || activeCategory !== "All" ? (
            <Button
              onClick={clearSearch}
              className="mt-5 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-bold h-11 px-6"
            >
              <X size={16} className="mr-2" /> Clear Search
            </Button>
          ) : (
            <Button
              onClick={openUploadGate}
              disabled={isUploading}
              className="mt-5 rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-bold h-11 px-6"
              data-testid="literacy-empty-upload"
            >
              <Upload size={16} className="mr-2" /> Upload Media
            </Button>
          )}
        </div>
      )}

      {/* Video grid */}
      {filteredLibrary.length > 0 && sourceTab === "library" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {filteredLibrary.map((video) => (
            <VideoCard
              key={video.id}
              video={video}
              onWatch={handleWatchVideo}
              variant="library"
              onDelete={handleDeleteVideo}
            />
          ))}
        </div>
      )}

      {!noResults && sourceTab === "youtube" && !youtubeLoading && !youtubeError && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {youtubeResults.map((video) => (
            <VideoCard
              key={video.id}
              video={video}
              onWatch={handleWatchVideo}
              variant="youtube"
            />
          ))}
        </div>
      )}

      {/* Admin password gate — shown before the upload file picker */}
      <Dialog
        open={isUploadGateOpen}
        onOpenChange={(open) => {
          if (!open) closeUploadGate();
        }}
      >
        <DialogContent
          className="sm:max-w-md rounded-3xl p-6 shadow-2xl"
          data-testid="literacy-upload-gate"
        >
          <DialogHeader className="space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 flex items-center justify-center text-indigo-600 mx-auto">
              <Lock size={24} />
            </div>
            <DialogTitle className="text-center text-xl font-black text-slate-950">
              Admin Password Required
            </DialogTitle>
            <DialogDescription className="text-center text-xs text-slate-500 font-medium">
              Enter the school admin password to upload media to this library.
              Watching existing videos stays available offline — no password needed.
            </DialogDescription>
          </DialogHeader>

          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              verifyUploadGate();
            }}
          >
            <Input
              ref={uploadGateInputRef}
              type="password"
              value={uploadGatePassword}
              onChange={(e) => {
                setUploadGatePassword(e.target.value);
                if (uploadGateError) setUploadGateError(null);
              }}
              placeholder="Enter admin password…"
              aria-label="Admin password"
              autoComplete="current-password"
              autoFocus
              className={cn(
                "h-12 rounded-2xl border-slate-200 bg-white shadow-sm focus-visible:ring-2 focus-visible:ring-indigo-500/30 focus-visible:border-indigo-500",
                uploadGateError && "border-rose-300 focus-visible:border-rose-500 focus-visible:ring-rose-500/20",
              )}
              data-testid="literacy-upload-gate-password"
            />
            {uploadGateError && (
              <p
                className="text-sm font-semibold text-rose-600"
                role="alert"
                data-testid="literacy-upload-gate-error"
              >
                {uploadGateError}
              </p>
            )}
            <DialogFooter className="flex justify-end gap-3 sm:justify-end pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={closeUploadGate}
                className="rounded-xl font-bold text-slate-600 hover:bg-slate-100"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="rounded-xl bg-slate-900 hover:bg-indigo-600 text-white font-bold px-6 shadow-lg shadow-indigo-200"
                data-testid="literacy-upload-gate-submit"
              >
                <ShieldCheck size={16} className="mr-2" />
                Verify &amp; Upload
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Video Player Modal */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="w-full max-w-4xl p-0 bg-slate-950 border-none rounded-[2rem] shadow-2xl overflow-hidden">
          <DialogHeader className="flex flex-row items-center justify-between p-5 border-b border-white/5 bg-slate-900/50 backdrop-blur-md">
            <DialogTitle className="text-white text-xl font-black truncate max-w-[80%]">
              {selectedVideo?.title}
            </DialogTitle>
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleCloseModal}
                className="text-slate-400 hover:text-white hover:bg-white/10 rounded-xl h-10 w-10 shrink-0"
              >
                <X size={20} />
              </Button>
            </DialogClose>
          </DialogHeader>

          <div className="relative aspect-video bg-black">
            {selectedVideo && isLocalVideo && localResolving && (
              <div
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/90"
                data-testid="literacy-video-loading"
              >
                <Loader2 size={36} className="animate-spin" />
                <span className="text-xs font-semibold uppercase tracking-widest">
                  Loading saved video…
                </span>
              </div>
            )}
            {selectedVideo && isLocalVideo && !localResolving && localMissing && (
              <div
                className="absolute inset-0 flex flex-col items-center justify-center text-center p-8"
                role="alert"
                data-testid="literacy-video-missing"
              >
                <p className="text-white font-black text-lg">Video file not on this device</p>
                <p className="text-slate-400 text-sm max-w-md mt-2 leading-relaxed">
                  Only this video's title and details were synced — the file itself stays on
                  the device where it was uploaded. Open it on that device, or re-upload it
                  here to watch offline.
                </p>
              </div>
            )}
            {selectedVideo && (!isLocalVideo || localPlayback) && (
              <SafeVideoPlayer
                sources={sources}
                youtubeId={selectedVideo.youtubeId}
                poster={selectedVideo.thumbnail}
                title={selectedVideo.title}
                autoPlay
                muted
                loop={false}
                onNativeError={(reason) => {
                  if (/decode|codec|not supported|format/i.test(reason)) {
                    setCodecError(reason);
                  }
                }}
              />
            )}
          </div>

          {codecError && (
            <div
              className="px-8 py-4 bg-amber-500/10 border-t border-amber-500/20 text-amber-200 text-sm leading-relaxed"
              role="alert"
              data-testid="literacy-codec-error"
            >
              <strong className="font-bold">This device couldn't decode the video.</strong>{" "}
              The file may use a codec this browser doesn't support (for example HEVC/H.265
              or AV1). For reliable offline playback, re-upload the lesson as an{" "}
              <strong className="font-bold">H.264 MP4</strong> (MP4 container, H.264 video +
              AAC audio) — that format plays on every phone, tablet, and computer.
            </div>
          )}

          <div className="p-8 bg-slate-900">
            <div className="flex items-center gap-2 mb-4 flex-wrap">
              <Badge className="bg-indigo-600 text-white border-none font-black text-[10px] uppercase tracking-widest px-3 py-1">
                {selectedVideo?.category}
              </Badge>
              {selectedVideo?.duration && (
                <Badge
                  variant="outline"
                  className="text-slate-400 border-white/10 font-bold text-[10px]"
                >
                  {selectedVideo.duration} Mins
                </Badge>
              )}
              {"channelTitle" in (selectedVideo ?? {}) && (
                <Badge
                  variant="outline"
                  className="text-slate-400 border-white/10 font-bold text-[10px]"
                >
                  {('channelTitle' in selectedVideo ? selectedVideo.channelTitle : '')}
                </Badge>
              )}
            </div>
            <p className="text-slate-300 text-base leading-relaxed font-medium">
              {selectedVideo?.description}
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

// ────────────────────────────────────────────────────────────────────
// Reusable card component
// ────────────────────────────────────────────────────────────────────

interface VideoCardProps {
  video: VideoResource | YouTubeVideo;
  onWatch: (v: VideoResource | YouTubeVideo) => void;
  variant: "library" | "youtube";
  /** Locally uploaded videos only — YouTube results are never deletable. */
  onDelete?: (v: VideoResource | YouTubeVideo) => void;
}

const VideoCard: React.FC<VideoCardProps> = ({ video, onWatch, variant, onDelete }) => {
  return (
    <Card className="border-none shadow-lg rounded-[2rem] overflow-hidden group hover:shadow-xl transition-all duration-300 bg-white">
      <div
        className="relative aspect-video overflow-hidden cursor-pointer bg-slate-900"
        onClick={() => onWatch(video)}
      >
        {video.thumbnail ? (
          <img
            src={video.thumbnail}
            alt={video.title}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-indigo-300">
            <BookOpen size={40} />
          </div>
        )}
        <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/30 transition-colors duration-300">
          <div
            className={cn(
              "w-14 h-14 backdrop-blur-sm rounded-full flex items-center justify-center shadow-xl group-hover:scale-110 transition-all active:scale-95",
              variant === "youtube"
                ? "bg-rose-600/95 text-white"
                : "bg-white/90 text-indigo-600",
            )}
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="currentColor"
              className="ml-0.5"
            >
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
          </div>
        </div>
        {video.duration && (
          <div className="absolute bottom-3 right-3 bg-black/70 text-white px-2 py-1 rounded-lg text-xs font-bold flex items-center gap-1">
            <Clock size={14} />
            {video.duration}
          </div>
        )}
        {variant === "youtube" && (
          <div className="absolute top-3 left-3 bg-rose-600/95 text-white px-2 py-1 rounded-lg text-[10px] font-black flex items-center gap-1">
            <Globe size={12} />
            LIVE
          </div>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(video);
            }}
            aria-label={`Delete ${video.title}`}
            title="Delete permanently (also removes it from the Media Library)"
            data-testid="literacy-delete-video"
            className="absolute top-3 right-3 h-9 w-9 rounded-xl bg-white/90 backdrop-blur-sm text-slate-500 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center shadow-lg transition-all active:scale-95"
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>
      <CardHeader className="p-6 pb-2">
        <div className="flex items-center gap-2 mb-2">
          <Badge
            variant="secondary"
            className={cn(
              "rounded-full border-none font-bold text-[10px] uppercase tracking-wider",
              variant === "youtube"
                ? "bg-rose-50 text-rose-600 hover:bg-rose-100"
                : "bg-indigo-50 text-indigo-600 hover:bg-indigo-100",
            )}
          >
            {variant === "youtube" ? (
              <Sparkles size={10} className="mr-1" />
            ) : (
              <BookOpen size={10} className="mr-1" />
            )}
            {video.category}
          </Badge>
        </div>
        <CardTitle className="text-xl font-bold text-slate-900 leading-tight group-hover:text-indigo-600 transition-colors">
          {video.title}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-6 pt-2">
        <p className="text-slate-500 text-sm line-clamp-2 mb-4">
          {video.description}
        </p>
        <Button
          className={cn(
            "w-full text-white rounded-xl font-bold h-11 transition-colors",
            variant === "youtube"
              ? "bg-rose-600 hover:bg-rose-700"
              : "bg-slate-900 hover:bg-slate-800 group-hover:bg-indigo-600",
          )}
          onClick={() => onWatch(video)}
        >
          Watch Video
        </Button>
      </CardContent>
    </Card>
  );
};

export default DigitalLiteracyVideos;