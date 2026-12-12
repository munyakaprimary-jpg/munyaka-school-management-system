"use client";

import React, { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  ChevronDown,
  X,
  Music,
  Video,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useMediaPlayer } from "@/context/MediaPlayerContext";
import { cn } from "@/lib/utils";

export function MiniPlayer() {
  const {
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    isVideoExpanded,
    isMiniPlayerMinimized,
    currentTrack,
    isActive,
    togglePlay,
    nextTrack,
    prevTrack,
    setVolume,
    toggleMute,
    toggleVideoPreview,
    toggleMiniPlayer,
    clearQueue,
    seekTo,
    registerMediaHost,
  } = useMediaPlayer();

  const location = useLocation();
  const onMediaRoute = location.pathname === "/media-player";

  const track = currentTrack;
  const isAudio = track?.type === "audio";
  const isYoutube = track?.type === "youtube";
  const isVideo = track?.type === "video";
  const hasVideo = isVideo || isYoutube;

  // Host slot for the single shared media element (portaled in by the
  // provider). Registered only while this mini-player is the visible
  // surface — on the Media & Player route the stage hosts it instead.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const showVideoHost =
    !onMediaRoute &&
    !isMiniPlayerMinimized &&
    isActive &&
    isVideoExpanded &&
    isVideo &&
    !!track;
  useEffect(() => {
    if (showVideoHost) {
      registerMediaHost("mini", hostRef.current);
    }
    return () => {
      registerMediaHost("mini", null);
    };
  }, [showVideoHost, registerMediaHost]);

  const formatTime = (seconds: number) => {
    if (isNaN(seconds) || seconds < 0) return "0:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  // Hidden entirely while the Media & Player workspace is on screen —
  // the main stage player is the only visible/active player there.
  // Navigating away docks this mini-player back automatically.
  if (!isActive || onMediaRoute) return null;

  // "Show Video" from pill mode: un-minimize and make sure the video
  // preview is expanded so the frame appears in the compact widget.
  const handleShowVideo = () => {
    if (isMiniPlayerMinimized) toggleMiniPlayer();
    if (!isVideoExpanded) toggleVideoPreview();
  };

  return (
    <div
      data-testid="mini-player"
      className="fixed bottom-4 right-4 z-40 w-[320px] max-w-[90vw] pointer-events-auto"
    >
      {/* ── Pill mode: slim 56px audio-only bar ── */}
      {isMiniPlayerMinimized && (
        <div
          data-testid="mini-player-pill"
          className="h-14 w-full flex items-center gap-2 bg-slate-900 border border-slate-700 text-slate-200 rounded-full pl-3 pr-2 shadow-2xl hover:bg-slate-800 transition-colors cursor-pointer"
          onClick={toggleMiniPlayer}
          title="Expand media player"
        >
          <div className="w-7 h-7 rounded-full bg-indigo-600 flex items-center justify-center text-white shrink-0">
            {isAudio ? <Music size={14} /> : <Video size={14} />}
          </div>
          <div className="min-w-0 flex-1 text-xs font-semibold truncate">
            {track?.title || "Media"}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="text-slate-400 hover:text-white shrink-0 h-8 w-8 p-0"
            onClick={(e) => {
              e.stopPropagation();
              togglePlay();
            }}
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
          </Button>
          {hasVideo && (
            <Button
              variant="ghost"
              size="icon"
              className="text-slate-400 hover:text-white shrink-0 h-8 w-8 p-0"
              onClick={(e) => {
                e.stopPropagation();
                handleShowVideo();
              }}
              aria-label="Show video"
              title="Show video"
            >
              <Video size={15} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={(e) => {
              e.stopPropagation();
              clearQueue();
            }}
            className="text-slate-400 hover:text-rose-400 shrink-0 h-8 w-8 p-0"
            aria-label="Close player"
            title="Close"
          >
            <X size={15} />
          </Button>
        </div>
      )}

      {/* ── Expanded compact widget (320px max, never covers the page) ── */}
      {!isMiniPlayerMinimized && (
        <div className="w-full bg-slate-900 border border-slate-700 text-slate-200 rounded-2xl px-4 py-3 shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-300">
          {/* Header: track info + controls */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-lg bg-slate-800 flex items-center justify-center shrink-0 border border-slate-700 overflow-hidden">
                {isAudio ? (
                  <Music size={20} className="text-indigo-400" />
                ) : isYoutube ? (
                  <Video size={20} className="text-indigo-400" />
                ) : (
                  <Video size={20} className="text-indigo-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold truncate">{track?.title || "Media"}</div>
                <div className="text-xs text-slate-400 truncate capitalize">
                  {track?.type === "youtube" ? "YouTube Stream" : track?.type === "video" ? "Video" : "Audio"}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-8 w-8 p-0"
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause" : "Play"}
                >
                  {isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-8 w-8 p-0"
                  onClick={toggleVideoPreview}
                  aria-label="Toggle video preview"
                  title="Video preview"
                >
                  {isVideoExpanded ? <Minimize size={16} /> : <Maximize size={16} />}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-8 w-8 p-0"
                  onClick={toggleMiniPlayer}
                  aria-label="Minimize player"
                  title="Minimize to pill"
                >
                  <ChevronDown size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-rose-400 shrink-0 h-8 w-8 p-0"
                  onClick={clearQueue}
                  aria-label="Close player"
                  title="Close"
                >
                  <X size={16} />
                </Button>
              </div>
            </div>

            {/* Video preview — host slot for the single shared <video>
                element (portaled in by the provider; never a second
                <video> of our own). Height capped so the floating
                widget stays small in the corner. */}
            {showVideoHost && (
              <div
                ref={hostRef}
                data-testid="mini-video-host"
                className="w-full aspect-video max-h-[180px] rounded-lg overflow-hidden bg-black"
              />
            )}
            {isVideoExpanded && isYoutube && track && (
              <div className="w-full aspect-video max-h-[180px] rounded-lg overflow-hidden bg-black">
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

            {/* Progress bar */}
            <div className="flex items-center gap-2 text-[10px] text-slate-500">
              <span>{formatTime(currentTime)}</span>
              <input
                type="range"
                min="0"
                max={Math.max(duration, 1)}
                value={currentTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="flex-1 h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-600"
              />
              <span>{formatTime(duration)}</span>
            </div>

            {/* Playback controls row */}
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800/50">
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-9 w-9 p-0"
                  onClick={prevTrack}
                  aria-label="Previous"
                >
                  <SkipBack size={18} fill="currentColor" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-9 w-9 p-0"
                  onClick={nextTrack}
                  aria-label="Next"
                >
                  <SkipForward size={18} fill="currentColor" />
                </Button>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-slate-400 hover:text-white shrink-0 h-9 w-9 p-0"
                  onClick={toggleMute}
                  aria-label={isMuted ? "Unmute" : "Mute"}
                  title="Mute"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX size={18} fill="currentColor" />
                  ) : (
                    <Volume2 size={18} fill="currentColor" />
                  )}
                </Button>
                <div className="w-24 shrink-0">
                  <Slider
                    value={[isMuted ? 0 : volume]}
                    onValueChange={(values) => setVolume(values[0] ?? 0)}
                    max={1}
                    step={0.05}
                    className="h-1.5 bg-slate-700 accent-indigo-600"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
