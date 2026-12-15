"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import BackButton from '@/components/ui/BackButton';
import {
  Laptop,
  Wifi,
  HardDrive,
  Cpu,
  Globe,
  BookOpen,
  Video,
  Download,
  ExternalLink,
  Monitor,
  Activity,
  ShieldCheck,
  Loader2,
  WifiOff,
  CheckCircle2,
  Upload,
  Play,
  Trash2,
  Music,
  FileText,
  Image as ImageIcon,
  X,
  Eye,
} from 'lucide-react';
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { stripLegacyMockIctAssets } from '@/components/ICTLabManagement';
import { filterIctHardwareItems, isIctItemOperational } from '@/utils/ictAssetFilter';
import {
  readDigitalHubMediaMeta,
  saveDigitalHubMediaFile,
  deleteDigitalHubMedia,
  createDigitalHubMediaObjectUrl,
  formatMediaSize,
  DIGITAL_HUB_MEDIA_CHANGED_EVENT,
  type DigitalHubMediaMeta,
} from '@/services/digitalHubMedia';
import { useMediaPlayer } from '@/context/MediaPlayerContext';
import { syncNowUniversal } from '@/services/universalFirestoreSync';

const DigitalHub = () => {
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const navigate = useNavigate();
  const { addLibraryMedia } = useMediaPlayer();

  // ── Offline-first media library ─────────────────────────────────────
  // Blobs live in IndexedDB; this state holds ONLY lightweight
  // metadata. An untouched store is a clean `[]` — no sample media.
  const [mediaItems, setMediaItems] = useState<DigitalHubMediaMeta[]>(() => readDigitalHubMediaMeta());
  const [isUploading, setIsUploading] = useState(false);
  const mediaFileInputRef = useRef<HTMLInputElement | null>(null);
  const [previewItem, setPreviewItem] = useState<DigitalHubMediaMeta | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setMediaItems(readDigitalHubMediaMeta());
    refresh();
    window.addEventListener(DIGITAL_HUB_MEDIA_CHANGED_EVENT, refresh);
    window.addEventListener('munyaka:data-changed', refresh as EventListener);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(DIGITAL_HUB_MEDIA_CHANGED_EVENT, refresh);
      window.removeEventListener('munyaka:data-changed', refresh as EventListener);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  // Mint a fresh object URL for the previewed item; revoke on close/unmount.
  useEffect(() => {
    if (!previewItem) {
      setPreviewUrl(null);
      return;
    }
    let cancelled = false;
    let minted: string | null = null;
    void createDigitalHubMediaObjectUrl(previewItem.id).then((url) => {
      if (cancelled) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      minted = url;
      setPreviewUrl(url);
    });
    return () => {
      cancelled = true;
      if (minted) URL.revokeObjectURL(minted);
    };
  }, [previewItem]);

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setIsUploading(true);
    let saved = 0;
    try {
      for (const file of files) {
        // Instant + offline: Blob → IndexedDB, metadata → localStorage.
        await saveDigitalHubMediaFile(file);
        saved += 1;
      }
      if (saved > 0) {
        toast.success(`Saved ${saved} file(s) to the Digital Hub library (offline-ready).`);
      }
    } catch {
      toast.error('Could not save one or more files on this device.');
    } finally {
      setIsUploading(false);
    }
  };

  const handlePlayMedia = useCallback(async (item: DigitalHubMediaMeta) => {
    if (item.type === 'audio' || item.type === 'video') {
      await addLibraryMedia(item.id);
      navigate('/media-player');
    } else {
      setPreviewItem(item);
    }
  }, [addLibraryMedia, navigate]);

  const handleDeleteMedia = async (item: DigitalHubMediaMeta) => {
    // Optimistic: drop the row (and the "N Files Saved" count) right
    // away, then run the unified cascading delete — IndexedDB Blob,
    // localStorage mirror, tombstone + queued remote delete — so the
    // item is gone everywhere permanently, no refresh needed.
    setMediaItems((prev) => prev.filter((m) => m.id !== item.id));
    if (previewItem?.id === item.id) setPreviewItem(null);
    await deleteDigitalHubMedia(item.id);
    toast.success(`Removed "${item.title}" from the Digital Hub library.`);
  };

  const mediaIconFor = (item: DigitalHubMediaMeta) => {
    if (item.type === 'audio') return Music;
    if (item.type === 'video') return Video;
    if (item.type === 'image') return ImageIcon;
    return FileText;
  };

  // Strictly record-derived ICT metrics: read the canonical local ICT
  // store (`munyaka_ict_assets`) — legacy seeded devices stripped,
  // genuine ICT hardware only. Empty/cleared storage → 0 counts and a
  // clean empty state, never fabricated units, labs, or percentages.
  const [ictAssets, setIctAssets] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('munyaka_ict_assets');
      const parsed = raw ? JSON.parse(raw) : [];
      return filterIctHardwareItems(stripLegacyMockIctAssets(Array.isArray(parsed) ? parsed : []));
    } catch {
      return [];
    }
  });

  useEffect(() => {
    const refresh = () => {
      try {
        const raw = localStorage.getItem('munyaka_ict_assets');
        const parsed = raw ? JSON.parse(raw) : [];
        setIctAssets(filterIctHardwareItems(stripLegacyMockIctAssets(Array.isArray(parsed) ? parsed : [])));
      } catch {
        setIctAssets([]);
      }
    };
    window.addEventListener('storage', refresh);
    window.addEventListener('munyaka:data-changed', refresh as EventListener);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('munyaka:data-changed', refresh as EventListener);
    };
  }, []);

  const totalIctUnits = ictAssets.length;
  const operationalIctUnits = ictAssets.filter(isIctItemOperational).length;
  const operationalPct = totalIctUnits > 0 ? Math.round((operationalIctUnits / totalIctUnits) * 100) : 0;
  const labNames = Array.from(new Set(
    ictAssets
      .map((a: any) => String(a.lab || a.location || a.room || '').trim())
      .filter(Boolean)
  ));
  const labsCount = labNames.length;

  const catalogResources = [
    {
      title: "Virtual Science Lab",
      category: "INTERACTIVE • Simulations",
      url: "https://phet.colorado.edu/",
      icon: Cpu
    },
    {
      title: "KICD E-Learning Portal",
      category: "CURRICULUM • Kenya National",
      url: "https://kicd.ac.ke/",
      icon: BookOpen
    },
    {
      title: "Digital Literacy Videos",
      category: "MEDIA • YouTube Library",
      url: "/digital-literacy-videos",
      icon: Video
    }
  ];

  // Lab rows derive strictly from distinct lab/location values on real
  // stored ICT records — no hardcoded facilities, station counts, or
  // utilization percentages. Each row's load bar is that lab's real
  // operational share (operational devices ÷ devices in the lab).
  const labs = labNames.map((name) => {
    const inLab = ictAssets.filter((a: any) => String(a.lab || a.location || a.room || '').trim() === name);
    const operational = inLab.filter(isIctItemOperational).length;
    return {
      name,
      stations: inLab.length,
      status: operational === inLab.length ? 'Active' : operational > 0 ? 'Partially Operational' : 'Needs Attention',
      load: inLab.length > 0 ? Math.round((operational / inLab.length) * 100) : 0,
    };
  });

  // Network status listener
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    setIsOnline(navigator.onLine);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleNetworkStatusClick = () => {
    toast.success("System connected to local network.");
  };

  const handleSyncResources = async () => {
    setIsSyncing(true);
    try {
      // Manual "Sync Now": pulls first (5-minute cooldown bypassed),
      // then pushes the local delta queue. Only lightweight metadata
      // (incl. the Digital Hub media metadata mirror) ever syncs —
      // raw media Blobs stay in IndexedDB on this device, always.
      const result = await syncNowUniversal();
      if (!navigator.onLine) {
        toast.info("You're offline — media stays saved on this device and will sync metadata when back online.");
      } else if (result.failedCount > 0) {
        toast.warning(`Sync finished with ${result.failedCount} item(s) still pending — they retry automatically.`);
      } else {
        toast.success("Local ICT resources, asset logs, and media metadata synced successfully.");
      }
    } catch {
      toast.info("Sync will retry automatically — your media is safe on this device.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleOpenLink = (url: string) => {
      try {
        if (url.startsWith('/')) {
          // Internal navigation
          navigate(url);
        } else {
          // External link
          const win = window.open(url, '_blank');
          if (!win) {
            window.location.href = url;
          }
        }
      } catch (e) {
        window.location.href = url;
      }
    };

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 action-bar">
        <div className="flex items-center gap-3">
          <BackButton parentPath="/" />
          <div>
            <h1 className="text-3xl font-black tracking-tight text-slate-900">Digital Hub</h1>
            <p className="text-muted-foreground font-medium">ICT infrastructure and e-learning resource management.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button 
            variant="outline" 
            className="rounded-2xl border-slate-200 bg-white font-bold text-slate-700 shadow-sm gap-2"
            onClick={handleNetworkStatusClick}
          >
            {isOnline ? (
              <>
                <Wifi size={18} className="text-emerald-500" /> 
                <span className="text-emerald-600 font-medium">Online</span>
              </>
            ) : (
              <>
                <WifiOff size={18} className="text-amber-500" /> 
                <span className="text-amber-600 font-medium">Offline Mode</span>
              </>
            )}
          </Button>
          <Button
            className="rounded-2xl bg-indigo-600 hover:bg-indigo-700 font-bold shadow-lg shadow-indigo-100 gap-2"
            onClick={handleSyncResources}
            disabled={isSyncing}
            data-testid="digital-hub-sync"
          >
            {isSyncing ? (
              <>
                <Loader2 className="animate-spin" size={18} /> Syncing...
              </>
            ) : (
              <>
                <Download size={18} /> Sync Now
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Connectivity & Usage Stats — device/lab figures derive strictly
          from stored ICT records; network figures reflect the live
          browser connection state only (never invented speeds/uptime). */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Network Status', value: isOnline ? 'Online' : 'Offline', icon: Globe, color: 'text-blue-600', bg: 'bg-blue-50', sub: isOnline ? 'Connected' : 'Offline mode' },
          { label: 'Active Devices', value: `${operationalIctUnits} Units`, icon: Laptop, color: 'text-indigo-600', bg: 'bg-indigo-50', sub: totalIctUnits > 0 ? `${operationalPct}% of ${totalIctUnits} registered` : 'No devices registered' },
          { label: 'Registered ICT Units', value: `${totalIctUnits} Units`, icon: Activity, color: 'text-emerald-600', bg: 'bg-emerald-50', sub: labsCount > 0 ? `Across ${labsCount} ${labsCount === 1 ? 'lab' : 'labs'}` : 'No labs recorded' },
          { label: 'Labs Recorded', value: `${labsCount} ${labsCount === 1 ? 'Lab' : 'Labs'}`, icon: HardDrive, color: 'text-amber-600', bg: 'bg-amber-50', sub: labNames.length > 0 ? labNames.slice(0, 2).join(', ') : 'Register a device location' },
        ].map((s, i) => (
          <Card key={i} className="border-none shadow-sm rounded-[2rem] bg-white p-6">
            <div className="flex items-center gap-4">
              <div className={cn("p-3 rounded-2xl", s.bg)}>
                <s.icon className={s.color} size={24} />
              </div>
              <div>
                <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest">{s.label}</p>
                <h3 className="text-2xl font-black text-slate-900 leading-none mt-1">{s.value}</h3>
                <p className="text-[10px] font-bold text-slate-400 mt-1">{s.sub}</p>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {/* ── Offline Media Library ─────────────────────────────────── */}
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-black text-slate-900">Media Library</h2>
            <p className="text-xs text-slate-500 font-medium">
              Uploaded audio, video, posters, and documents are stored on this device (IndexedDB) and play offline — even after a reload. Only titles/metadata sync; files never leave the device.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Badge variant="outline" className="rounded-lg border-slate-200 font-bold">
              {mediaItems.length} {mediaItems.length === 1 ? 'File' : 'Files'} Saved
            </Badge>
            <input
              ref={mediaFileInputRef}
              type="file"
              multiple
              accept="audio/*,video/*,image/*,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx"
              onChange={handleMediaUpload}
              className="sr-only"
              data-testid="digital-hub-file-input"
            />
            <Button
              className="rounded-2xl bg-slate-900 hover:bg-indigo-600 font-bold shadow-lg gap-2"
              onClick={() => mediaFileInputRef.current?.click()}
              disabled={isUploading}
              data-testid="digital-hub-upload"
            >
              {isUploading ? <Loader2 className="animate-spin" size={18} /> : <Upload size={18} />}
              {isUploading ? 'Saving…' : 'Upload Media'}
            </Button>
          </div>
        </div>

        {mediaItems.length === 0 ? (
          <div
            className="p-8 text-center text-sm text-slate-500 bg-white rounded-[2.5rem] border border-dashed border-slate-200"
            data-testid="digital-hub-empty"
          >
            <p className="font-bold text-slate-700">No media uploaded yet</p>
            <p className="text-xs mt-1">
              Upload audio, video, poster images, or documents and they will appear here — stored offline on this device and ready to play after a reload.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" data-testid="digital-hub-library">
            {mediaItems.map((item) => {
              const Icon = mediaIconFor(item);
              const playable = item.type === 'audio' || item.type === 'video';
              return (
                <Card key={item.id} className="border-none shadow-sm rounded-[1.5rem] bg-white p-4 flex items-center gap-3">
                  <div className="p-3 rounded-2xl bg-indigo-50 text-indigo-600 shrink-0">
                    <Icon size={22} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-900 truncate">{item.title}</p>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      {item.type} • {formatMediaSize(item.size)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-indigo-600 hover:bg-indigo-50 rounded-xl"
                      onClick={() => void handlePlayMedia(item)}
                      aria-label={playable ? `Play ${item.title}` : `Preview ${item.title}`}
                      title={playable ? 'Play' : 'Preview'}
                    >
                      {playable ? <Play size={16} /> : <Eye size={16} />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl"
                      onClick={() => void handleDeleteMedia(item)}
                      aria-label={`Delete ${item.title}`}
                      title="Delete"
                    >
                      <Trash2 size={16} />
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Poster / document preview (fresh object URL, revoked on close) ── */}
      <Dialog open={!!previewItem} onOpenChange={(open) => { if (!open) setPreviewItem(null); }}>
        <DialogContent className="w-full max-w-3xl p-0 bg-white border-none rounded-[2rem] shadow-2xl overflow-hidden">
          <DialogHeader className="flex flex-row items-center justify-between p-5 border-b border-slate-100">
            <DialogTitle className="text-slate-900 text-lg font-black truncate max-w-[80%]">
              {previewItem?.title}
            </DialogTitle>
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setPreviewItem(null)}
                className="text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl h-10 w-10 shrink-0"
                aria-label="Close preview"
              >
                <X size={20} />
              </Button>
            </DialogClose>
          </DialogHeader>
          <div className="p-6 bg-slate-50 flex items-center justify-center min-h-[240px]">
            {!previewUrl ? (
              <p className="text-sm text-slate-500 font-medium flex items-center gap-2">
                <Loader2 className="animate-spin" size={16} /> Loading preview…
              </p>
            ) : previewItem?.type === 'image' ? (
              <img src={previewUrl} alt={previewItem.title} className="max-h-[60vh] w-auto rounded-xl object-contain" />
            ) : previewItem?.type === 'video' ? (
              <video src={previewUrl} controls className="max-h-[60vh] w-full rounded-xl bg-black" />
            ) : previewItem?.type === 'audio' ? (
              <audio src={previewUrl} controls className="w-full" />
            ) : (
              <iframe src={previewUrl} title={previewItem?.title} className="w-full h-[60vh] rounded-xl bg-white" />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Lab Status Section */}
        <div className="lg:col-span-2 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-black text-slate-900">Lab Infrastructure</h2>
            <Badge variant="outline" className="rounded-lg border-slate-200 font-bold">
              {labsCount} {labsCount === 1 ? 'Lab' : 'Labs'} Recorded
            </Badge>
          </div>

          {labs.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 bg-white rounded-[2.5rem] border border-slate-100">
              <p className="font-bold text-slate-700">No ICT labs recorded yet</p>
              <p className="text-xs mt-1">Register devices with a lab/location in ICT Lab Management and each lab will appear here with its real device counts.</p>
            </div>
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {labs.map((lab, i) => (
              <Card key={i} className="border-none shadow-sm rounded-[2.5rem] bg-white overflow-hidden group">
                <CardHeader className="p-8 pb-4 border-b border-slate-50 flex flex-row items-center justify-between space-y-0">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-indigo-600 group-hover:bg-indigo-600 group-hover:text-white transition-colors duration-300">
                      <Monitor size={24} />
                    </div>
                    <div>
                      <CardTitle className="text-lg font-bold">{lab.name}</CardTitle>
                      <p className="text-xs text-slate-400 font-medium">{lab.stations} {lab.stations === 1 ? 'Device' : 'Devices'}</p>
                    </div>
                  </div>
                  <Badge className={cn(
                    "rounded-xl border-none font-bold text-[10px] uppercase",
                    lab.status === 'Active' ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-600"
                  )}>
                    {lab.status}
                  </Badge>
                </CardHeader>
                <CardContent className="p-8 space-y-6">
                  <div className="flex justify-between items-center text-[10px] font-black uppercase text-slate-400 tracking-widest">
                    <span>Operational Share</span>
                    <span className="text-slate-900">{lab.load}%</span>
                  </div>
                  <Progress value={lab.load} className="h-2 bg-slate-50" />

                  <div className="grid grid-cols-2 gap-4 pt-2">
                    <div className="p-4 bg-slate-50 rounded-2xl">
                      <p className="text-[9px] font-black text-slate-400 uppercase">Devices</p>
                      <p className="text-sm font-black text-slate-900">{lab.stations} registered</p>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl">
                      <p className="text-[9px] font-black text-slate-400 uppercase">Status</p>
                      <p className="text-sm font-black text-emerald-600 flex items-center gap-1">
                        <ShieldCheck size={12} /> {lab.status}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
          )}
        </div>

        {/* E-Learning Resources Sidebar */}
        <div className="space-y-6">
          <h2 className="text-xl font-black text-slate-900">Digital Catalog</h2>
          
          <div className="flex flex-col gap-4">
            {catalogResources.map((item, idx) => (
              <div
                key={idx}
                onClick={() => handleOpenLink(item.url)}
                className="flex items-center justify-between p-4 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm hover:shadow-md transition-all cursor-pointer group"
              >
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 rounded-xl">
                    <item.icon size={22} />
                  </div>
                  <div>
                    <h4 className="font-semibold text-slate-900 dark:text-white group-hover:text-indigo-600 transition-colors">
                      {item.title}
                    </h4>
                    <p className="text-xs uppercase font-bold tracking-wider text-slate-400">
                      {item.category}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-slate-400 group-hover:text-indigo-600 text-sm font-medium">
                  <span>Open</span>
                  <ExternalLink className="w-4 h-4" />
                </div>
              </div>
            ))}
          </div>

          <Card 
            className="border-none shadow-sm rounded-[2rem] bg-indigo-900 text-white p-8 relative overflow-hidden cursor-pointer hover:bg-indigo-800 transition-all group"
            onClick={() => handleOpenLink("https://kec.ac.ke/")}
          >
            <div className="absolute right-[-20px] bottom-[-20px] opacity-10 rotate-12 group-hover:scale-110 transition-transform duration-500">
              <Laptop size={120} />
            </div>
            <div className="relative z-10">
              <h3 className="text-lg font-black mb-2">Teacher Training</h3>
              <p className="text-indigo-200 text-xs leading-relaxed mb-6 font-medium">
                Access self-paced modules on Digital Literacy and ICT integration in CBC.
              </p>
              <Button className="w-full bg-white text-indigo-900 hover:bg-indigo-50 rounded-2xl font-black h-12 pointer-events-none">
                Open Academy
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};

export default DigitalHub;