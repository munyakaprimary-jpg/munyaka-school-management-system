"use client";

import React, { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Upload,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  X,
  Music,
  Video,
  Trash2,
  Shuffle,
  Repeat,
  Plus,
  Clock,
} from "lucide-react";
import {
  useMediaPlayer,
  extractYouTubeId,
  type MediaTrack,
} from "@/context/MediaPlayerContext";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const ALLOWED_TYPES = [
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/x-wav",
  "audio/x-m4a",
  "video/mp4",
  "video/webm",
  "video/ogg",
];

function isAllowedFile(file: File): boolean {
  return ALLOWED_TYPES.includes(file.type);
}

export default function MediaPlayerPage() {
  const {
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
    currentTrack,
    isActive,
    togglePlay,
    playTrack,
    nextTrack,
    prevTrack,
    setVolume,
    toggleMute,
    toggleLoop,
    toggleShuffle,
    toggleVideoPreview,
    clearQueue,
    addLocalFile,
    addUrl,
    removeTrack,
    presets,
    addPreset,
    removePreset,
    seekTo,
    registerMediaHost,
  } = useMediaPlayer();

  const track = currentTrack;
  const isAudio = track?.type === "audio";
  const isYoutube = track?.type === "youtube";
  const isVideo = track?.type === "video";

  const [activeTab, setActiveTab] = useState("player");
  const [fileInput, setFileInput] = useState<HTMLInputElement | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [presetInput, setPresetInput] = useState("");
  const [presetTitle, setPresetTitle] = useState("");

  // Stage host slot for the single shared media element (portaled in by
  // the provider). While this page is mounted it is the active host, so
  // the one <video>/<audio> in the DOM lives here — never duplicated in
  // the floating mini-player (which is hidden on this route).
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const showStageHost = isVideoExpanded && isVideo && !!track;
  useEffect(() => {
    if (showStageHost) {
      registerMediaHost("stage", stageHostRef.current);
    }
    return () => {
      registerMediaHost("stage", null);
    };
  }, [showStageHost, registerMediaHost]);

  const formatTime = (seconds: number) => {
    if (isNaN(seconds) || seconds < 0) return "0:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    let valid = 0;
    for (const file of files) {
      if (!isAllowedFile(file)) {
        toast.error(`${file.name} is not a supported audio/video file.`);
        continue;
      }
      addLocalFile(file);
      valid += 1;
    }
    if (valid > 0) {
      setActiveTab("player");
      toast.success(`Added ${valid} file(s) to the queue.`);
    }
    e.target.value = "";
  };

  const handleAddUrl = () => {
    if (!urlInput.trim()) return;
    addUrl(urlInput);
    setUrlInput("");
    setActiveTab("player");
    toast.success("Added to queue.");
  };

  const handleAddPreset = () => {
    if (!presetInput.trim() || !presetTitle.trim()) return;
    const youtubeId = extractYouTubeId(presetInput);
    if (!youtubeId) {
      toast.error("Please enter a valid YouTube link.");
      return;
    }
    const newTrack: MediaTrack = {
      id: `preset-${Date.now()}`,
      title: presetTitle.trim(),
      type: "youtube",
      source: `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1`,
      youtubeId,
      addedAt: Date.now(),
    };
    addPreset(newTrack);
    setPresetInput("");
    setPresetTitle("");
    toast.success("Stream preset saved.");
  };

  const handleRemovePreset = (id: string) => {
    removePreset(id);
    toast.success("Preset removed.");
  };

  const handleTrackClick = (index: number) => {
    playTrack(index);
  };

  const renderTrackItem = (t: MediaTrack, index: number) => {
    const isCurrent = index === currentIndex;
    const isPlayingNow = isCurrent && isPlaying;
    return (
      <div
        key={t.id}
        className={cn(
          "flex items-center gap-3 p-3 rounded-xl border transition-all cursor-pointer select-none",
          isCurrent
            ? "bg-indigo-600/20 border-indigo-500/50 shadow-sm shadow-indigo-200/40"
            : "bg-slate-800/50 border-slate-700/50 hover:bg-slate-700/50"
        )}
        onClick={() => handleTrackClick(index)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleTrackClick(index);
        }}
      >
        <div className="w-10 h-10 rounded-lg bg-slate-700 flex items-center justify-center shrink-0 border border-slate-600">
          {t.type === "audio" ? (
            <Music size={16} className="text-indigo-400" />
          ) : (
            <Video size={16} className="text-indigo-400" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium truncate">{t.title}</div>
          <div className="text-[10px] text-slate-400 capitalize truncate">
            {t.type === "youtube" ? "YouTube" : t.type === "video" ? "Video" : "Audio"}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isPlayingNow ? (
            <Pause size={14} className="text-indigo-400" />
          ) : isCurrent ? (
            <Play size={14} className="text-slate-400" />
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            className="text-slate-400 hover:text-rose-400 shrink-0 h-7 w-7 p-0 ml-1"
            onClick={(e) => {
              e.stopPropagation();
              removeTrack(t.id);
            }}
            aria-label="Remove from queue"
          >
            <Trash2 size={14} />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-6 pb-24 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold text-lg shadow-lg shadow-indigo-200/30">
            <Music size={20} />
          </div>
          <div>
            <h1 className="text-2xl font-black tracking-tight text-slate-900">Media & Player</h1>
            <p className="text-muted-foreground font-medium">
              Play music and videos across any module — playback continues when you switch pages.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => clearQueue()}
            className="text-slate-600 hover:text-rose-600 hover:bg-rose-50 rounded-xl"
            disabled={!isActive}
          >
            <X size={16} /> Clear Queue
          </Button>
          <Button
            className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold shadow-lg shadow-indigo-200 gap-2"
            onClick={() => setActiveTab("library")}
          >
            <Music size={16} /> Library
          </Button>
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        className="w-full max-w-2xl"
      >
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="player" className="min-w-0">
            <Play size={16} /> Player
          </TabsTrigger>
          <TabsTrigger value="library" className="min-w-0">
            <Music size={16} /> Library
          </TabsTrigger>
        </TabsList>

        {/* ── Player Tab ── */}
        <TabsContent value="player" className="mt-4 space-y-6">
          {/* Now Playing */}
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardHeader className="flex flex-row items-center gap-4 p-0 pb-1">
              <div className="w-16 h-16 rounded-2xl bg-slate-800 flex items-center justify-center shrink-0 border border-slate-700 relative overflow-hidden">
                {isAudio ? (
                  <Music size={32} className="text-indigo-400" />
                ) : isYoutube ? (
                  <Video size={32} className="text-indigo-400" />
                ) : (
                  <Video size={32} className="text-indigo-400" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600">
                    {isYoutube ? "YouTube" : isVideo ? "Video" : "Audio"}
                  </span>
                  {isActive && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  )}
                </div>
                <h2 className="text-lg font-bold text-slate-900 leading-tight">
                  {track?.title || "No media loaded"}
                </h2>
                <p className="text-sm text-slate-500">
                  {isActive ? "Playback persists across pages" : "Add files or links to get started"}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0"
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause" : "Play"}
                >
                  {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0"
                  onClick={toggleVideoPreview}
                  aria-label="Toggle video preview"
                  title="Video preview"
                >
                  {isVideoExpanded ? <Minimize size={20} /> : <Maximize size={20} />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-600 hover:text-rose-600 hover:bg-rose-50 shrink-0 h-10 w-10 p-0"
                  onClick={clearQueue}
                  aria-label="Close player"
                  title="Close"
                  disabled={!isActive}
                >
                  <X size={20} />
                </Button>
              </div>
            </CardHeader>

            <CardContent className="p-0 pt-4 pb-6">
              {/* Video / YouTube preview (expanded only) */}
              {isVideoExpanded && isYoutube && track && (
                <div className="mx-6 mb-4 w-[calc(100%-3rem)] aspect-video rounded-xl overflow-hidden bg-black">
                  <iframe
                    key={track.id}
                    src={track.source}
                    title={track.title}
                    className="w-full h-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                </div>
              )}
              {showStageHost && (
                <div
                  ref={stageHostRef}
                  data-testid="media-stage"
                  className="mx-6 mb-4 w-[calc(100%-3rem)] aspect-video rounded-xl overflow-hidden bg-black"
                />
              )}

              <div className="flex items-center gap-2 text-[11px] text-slate-500 font-bold px-6">
                <span>{formatTime(currentTime)}</span>
                <input
                  type="range"
                  min="0"
                  max={Math.max(duration, 1)}
                  value={currentTime}
                  className="flex-1 h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-indigo-600"
                  onChange={(e) => seekTo(Number(e.target.value))}
                />
                <span>{formatTime(duration)}</span>
              </div>

              <div className="flex items-center justify-between gap-4 px-6 pt-4">
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0"
                    onClick={prevTrack}
                    aria-label="Previous"
                  >
                    <SkipBack size={20} fill="currentColor" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0"
                    onClick={nextTrack}
                    aria-label="Next"
                  >
                    <SkipForward size={20} fill="currentColor" />
                  </Button>
                </div>

                <div className="flex items-center gap-2 flex-1 justify-center">
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0",
                      isShuffle ? "text-indigo-600 bg-indigo-50" : ""
                    )}
                    onClick={toggleShuffle}
                    aria-label="Shuffle"
                    title="Shuffle"
                  >
                    <Shuffle size={20} fill="currentColor" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(
                      "text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0",
                      isLoop ? "text-indigo-600 bg-indigo-50" : ""
                    )}
                    onClick={toggleLoop}
                    aria-label="Loop"
                    title="Loop"
                  >
                    <Repeat size={20} fill="currentColor" />
                  </Button>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-slate-600 hover:text-white hover:bg-slate-100 shrink-0 h-10 w-10 p-0"
                    onClick={toggleMute}
                    aria-label={isMuted ? "Unmute" : "Mute"}
                    title="Mute"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX size={20} fill="currentColor" />
                    ) : (
                      <Volume2 size={20} fill="currentColor" />
                    )}
                  </Button>
                  <div className="w-32 shrink-0">
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={isMuted ? 0 : volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                      className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-indigo-600"
                    />
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Queue / Playlist */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                Queue ({queue.length})
              </h3>
            </div>
            <div className="space-y-1" data-testid="media-queue">
              {queue.length === 0 ? (
                <div className="py-8 text-center text-slate-400 text-sm">
                  Your queue is empty. Add local files or stream links to get started.
                </div>
              ) : (
                queue.map((t, index) => renderTrackItem(t, index))
              )}
            </div>
          </div>

          {/* Add media */}
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardHeader className="p-0 pb-1">
              <div className="flex items-center gap-2 px-6 pt-4">
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                  Add Media
                </h3>
              </div>
            </CardHeader>
            <CardContent className="p-0 pb-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-6 pt-4 pb-2">
                <div className="space-y-3">
                  <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Local File (MP3, WAV, OGG, MP4, WEBM)
                  </Label>
                  <div className="flex items-center gap-2">
                    <input
                      ref={setFileInput}
                      type="file"
                      multiple
                      accept=".mp3,.wav,.ogg,.mp4,.webm"
                      onChange={handleFileChange}
                      className="sr-only"
                      data-testid="media-file-input"
                    />
                    <Button
                      variant="outline"
                      className="w-full rounded-xl text-sm font-semibold"
                      onClick={() => fileInput?.click()}
                    >
                      <Upload size={16} /> Choose Files
                    </Button>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    Files play offline via browser object URLs — nothing is uploaded.
                  </p>
                </div>

                <div className="space-y-3">
                  <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    YouTube or Stream URL
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://youtu.be/... or direct .mp3/.mp4 link"
                      className="text-sm rounded-xl"
                      data-testid="media-url-input"
                    />
                    <Button
                      onClick={handleAddUrl}
                      className="rounded-xl text-sm font-semibold px-4"
                      disabled={!urlInput.trim()}
                      data-testid="media-add-url"
                    >
                      <Plus size={16} /> Add
                    </Button>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    YouTube links open in privacy-enhanced embed mode.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Library Tab ── */}
        <TabsContent value="library" className="mt-4 space-y-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                Saved Stream Presets
              </h3>
            </div>

            <div className="space-y-1" data-testid="media-presets">
              {presets.length === 0 ? (
                <div className="py-6 text-center text-slate-400 text-sm">
                  No saved presets yet. Add a YouTube stream below.
                </div>
              ) : (
                presets.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-slate-800/50 border border-slate-700/50"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded bg-indigo-600 flex items-center justify-center text-white text-xs shrink-0">
                        <Video size={14} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">{p.title}</div>
                        <div className="text-[10px] text-slate-400 capitalize truncate">
                          YouTube Stream
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-slate-400 hover:text-indigo-600 shrink-0 h-7 w-7 p-0"
                        onClick={() => {
                          addUrl(p.source);
                          setActiveTab("player");
                          toast.success("Added to queue.");
                        }}
                        title="Add to queue"
                      >
                        <Plus size={14} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-slate-400 hover:text-rose-400 shrink-0 h-7 w-7 p-0"
                        onClick={() => handleRemovePreset(p.id)}
                        title="Remove preset"
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardHeader className="p-0 pb-1">
              <div className="flex items-center gap-2 px-6 pt-4">
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                  Save New Preset
                </h3>
              </div>
            </CardHeader>
            <CardContent className="p-0 pb-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 px-6 pt-4 pb-2">
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    YouTube Link
                  </Label>
                  <Input
                    value={presetInput}
                    onChange={(e) => setPresetInput(e.target.value)}
                    placeholder="https://youtu.be/... "
                    className="text-sm rounded-xl"
                    data-testid="preset-url-input"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Preset Name
                  </Label>
                  <Input
                    value={presetTitle}
                    onChange={(e) => setPresetTitle(e.target.value)}
                    placeholder="e.g. Lofi Radio"
                    className="text-sm rounded-xl"
                    data-testid="preset-title-input"
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    onClick={handleAddPreset}
                    className="rounded-xl text-sm font-semibold px-4"
                    disabled={!presetInput.trim() || !presetTitle.trim()}
                    data-testid="preset-save-button"
                  >
                    <Clock size={16} /> Save Preset
                  </Button>
                </div>
              </div>
              <p className="text-[10px] text-slate-400 px-6 pt-2">
                Presets are saved to your browser only (localStorage). Media files are never synced to the cloud.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <div className="fixed bottom-0 left-0 right-0 pt-2 pb-4">
        <p className="text-[10px] text-slate-500 text-center uppercase tracking-wider">
          Media & Player • Playback continues across Dashboard, Learners, Marks, Attendance & Report Cards
        </p>
      </div>
    </div>
  );
}
