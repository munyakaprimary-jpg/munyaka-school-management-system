import React, { useMemo, useRef, useState } from 'react';
import {
  Image as Images,
  Plus,
  Pin,
  PinOff,
  Download,
  Maximize2,
  Pencil,
  Trash2,
  UploadCloud,
  X,
  Image as ImageIcon,
  CalendarClock,
  ShieldCheck,
  Megaphone,
  Phone,
  MessageCircle,
  Tag,
  Building2,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import Modal from '@/components/ui/Modal';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/context/AuthContext';
import {
  Poster,
  PosterCategory,
  PosterBoardTab,
  POSTER_CATEGORIES,
  POSTER_BOARD_TABS,
  isAdvertisement,
  isPosterExpired,
  posterMatchesTab,
  telHref,
  whatsappHref,
} from '@/types/poster';
import {
  POSTERS_COLLECTION,
  getVisiblePosters,
  newPosterId,
  normalizePoster,
  readPosters,
  sortPostersForBoard,
  upsertPoster,
  usePosters,
  writePosters,
} from '@/services/postersStore';
import { deleteEntity } from '@/services/cascadeDelete';
import {
  compressPosterImage,
  POSTER_ACCEPT_ATTR,
  POSTER_MAX_BYTES,
  type CompressedPosterImage,
} from '@/utils/posterCompression';
import { downloadPosterImage } from '@/utils/posterDownload';
import { PosterLightbox } from '@/components/posters/PosterLightbox';
import { showSuccess, showError } from '@/utils/toast';
import { capitalizeWords } from '@/utils/capitalize';
import { cn } from '@/lib/utils';
import { isFullAdmin as isUnifiedFullAdmin } from '@/utils/roleGuard';

// ─── Permission helpers ─────────────────────────────────────────────────────
// Admins (ADMIN / owner / HOI / DHOI / super_admin / school_admin) may pin
// any poster to the Dashboard and edit/delete any poster. Teachers
// (CLASS_TEACHER / SUBJECT_TEACHER / staff) may upload and edit/delete
// only their own posters. Everyone authenticated may view + download.

const ADMIN_ROLE_TOKENS = ['admin', 'owner', 'hoi', 'dhoi', 'super_admin', 'school_admin', 'administrator', 'developer'];

function roleTokensOf(user: any): string[] {
  if (!user) return [];
  const raw = [
    user.role,
    user.rbacRole,
    user.title,
    user.systemRole,
    user.category,
    user.designation,
  ]
    .map((v) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_'))
    .filter(Boolean);
  return raw;
}

function isAdminUser(user: any): boolean {
  // Unified full-admin check (owner + admin + aliases). A teacher
  // designation must never be treated as Admin even if a stale admin
  // flag rides along on the session (mirrors Layout/ProtectedRoute).
  if (isUnifiedFullAdmin(user)) return true;
  const tokens = roleTokensOf(user);
  const looksTeacher = tokens.some((t) => t.includes('teacher'));
  if (looksTeacher) return false;
  return tokens.some((t) => ADMIN_ROLE_TOKENS.includes(t) || t.includes('admin') || t === 'owner');
}

/** Stable identity candidates for ownership checks (case-insensitive). */
function identityKeysOf(user: any): string[] {
  if (!user) return [];
  const values = [
    user.id,
    user.staff_id,
    user.staffId,
    user.identifier,
    user.email,
    user.name,
  ];
  return values
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter(Boolean);
}

function isOwnPoster(poster: Poster, user: any): boolean {
  const keys = identityKeysOf(user);
  if (keys.length === 0) return false;
  const ownerKeys = [poster.uploadedById, poster.uploadedByEmail, poster.uploadedBy]
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter(Boolean);
  return ownerKeys.some((k) => keys.includes(k));
}

function canEditPoster(poster: Poster, user: any): boolean {
  return isAdminUser(user) || isOwnPoster(poster, user);
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

const CATEGORY_STYLES: Record<PosterCategory, string> = {
  Announcement: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  Event: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  Academic: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  Celebration: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
  General: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  Advertisement: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800',
};

interface PosterFormState {
  title: string;
  caption: string;
  category: PosterCategory;
  pinned: boolean;
  expiryDate: string;
  // Advertisement-only fields (shown when category === 'Advertisement').
  advertiserName: string;
  contactPhone: string;
  priceBadge: string;
}

const EMPTY_FORM: PosterFormState = {
  title: '',
  caption: '',
  category: 'Announcement',
  pinned: false,
  expiryDate: '',
  advertiserName: '',
  contactPhone: '',
  priceBadge: '',
};

export default function Posters() {
  const { user } = useAuth();
  const isAdmin = isAdminUser(user);
  const allPosters = usePosters({ includeExpired: true });
  const visiblePosters = useMemo(() => getVisiblePosters(allPosters), [allPosters]);
  const expiredCount = allPosters.length - visiblePosters.length;

  const [boardTab, setBoardTab] = useState<PosterBoardTab>('All');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [lightboxPoster, setLightboxPoster] = useState<Poster | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Poster | null>(null);

  // Upload / edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingPoster, setEditingPoster] = useState<Poster | null>(null);
  const [form, setForm] = useState<PosterFormState>(EMPTY_FORM);
  const [compressed, setCompressed] = useState<CompressedPosterImage | null>(null);
  const [existingImageUrl, setExistingImageUrl] = useState<string>('');
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tabCounts = useMemo(
    () => ({
      All: visiblePosters.length,
      'School Notices': visiblePosters.filter((p) => !isAdvertisement(p)).length,
      Advertisements: visiblePosters.filter((p) => isAdvertisement(p)).length,
    }),
    [visiblePosters],
  );

  const filteredPosters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return visiblePosters.filter((p) => {
      if (!posterMatchesTab(p, boardTab)) return false;
      if (categoryFilter !== 'All' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        String(p.title || '').toLowerCase().includes(q) ||
        String(p.caption || '').toLowerCase().includes(q) ||
        String(p.uploadedBy || '').toLowerCase().includes(q) ||
        String(p.advertiserName || '').toLowerCase().includes(q) ||
        String(p.priceBadge || '').toLowerCase().includes(q)
      );
    });
  }, [visiblePosters, boardTab, categoryFilter, search]);

  const openUpload = () => {
    setEditingPoster(null);
    setForm(EMPTY_FORM);
    setCompressed(null);
    setExistingImageUrl('');
    setFormOpen(true);
  };

  const openEdit = (poster: Poster) => {
    setEditingPoster(poster);
    setForm({
      title: poster.title || '',
      caption: poster.caption || '',
      category: (POSTER_CATEGORIES as string[]).includes(poster.category)
        ? poster.category
        : 'General',
      pinned: Boolean(poster.pinned) && isAdmin,
      expiryDate: poster.expiryDate || '',
      advertiserName: poster.advertiserName || '',
      contactPhone: poster.contactPhone || '',
      priceBadge: poster.priceBadge || '',
    });
    setCompressed(null);
    setExistingImageUrl(poster.imageUrl || '');
    setFormOpen(true);
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setIsCompressing(true);
    try {
      const result = await compressPosterImage(file);
      setCompressed(result);
      setExistingImageUrl('');
      if (!form.title.trim()) {
        const base = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
        if (base) setForm((f) => ({ ...f, title: capitalizeWords(base) }));
      }
    } catch (err: any) {
      showError(err?.message || 'Could not process that image. Please choose a JPG, PNG or WEBP file.');
    } finally {
      setIsCompressing(false);
    }
  };

  const handleSave = () => {
    const title = form.title.trim();
    if (!title) {
      showError('Please give the poster a title.');
      return;
    }
    const imageUrl = compressed?.dataUrl || existingImageUrl;
    if (!imageUrl) {
      showError('Please choose a poster image (JPG, PNG or WEBP).');
      return;
    }
    if (imageUrl.length > POSTER_MAX_BYTES * 2) {
      showError('That image is still too large after compression. Please try a smaller image.');
      return;
    }

    const now = new Date().toISOString();
    const base: Poster = editingPoster
      ? { ...editingPoster }
      : {
          id: newPosterId(),
          title,
          category: form.category,
          imageUrl,
          uploadedBy: String(user?.name || (user as any)?.fullName || 'Staff Member').trim(),
          uploadedById: String(
            (user as any)?.staff_id || (user as any)?.staffId || user?.id || user?.email || '',
          ).trim(),
          uploadedByEmail: user?.email || undefined,
          uploadedAt: now,
          createdAt: now,
          updatedAt: now,
        };

    const poster = normalizePoster({
      ...base,
      title,
      caption: form.caption.trim() || undefined,
      category: form.category,
      imageUrl,
      imageMimeType: compressed?.mimeType || base.imageMimeType,
      imageWidth: compressed?.width || base.imageWidth,
      imageHeight: compressed?.height || base.imageHeight,
      imageBytes: compressed?.bytes || base.imageBytes,
      fileName: compressed ? (base.fileName || undefined) : base.fileName,
      // Only Admins may pin; a teacher's pin toggle never reaches the record.
      pinned: isAdmin ? form.pinned : Boolean(base.pinned),
      pinnedAt: isAdmin && form.pinned ? now : base.pinnedAt,
      expiryDate: form.expiryDate || undefined,
      // Ad fields ride along only on Advertisement posts (normalizePoster
      // also strips them for any other category).
      advertiserName:
        form.category === 'Advertisement' ? form.advertiserName.trim() || undefined : undefined,
      contactPhone:
        form.category === 'Advertisement' ? form.contactPhone.trim() || undefined : undefined,
      priceBadge:
        form.category === 'Advertisement' ? form.priceBadge.trim() || undefined : undefined,
      updatedAt: now,
    });

    // Single-pin semantics: pinning one poster unpins every other poster
    // so the Dashboard always shows exactly one latest pinned poster.
    const current = readPosters();
    const next = current.map((p) => {
      if (p.id === poster.id) return poster;
      if (poster.pinned && p.pinned) return { ...p, pinned: false, pinnedAt: undefined, updatedAt: now };
      return p;
    });
    if (!next.some((p) => p.id === poster.id)) next.unshift(poster);
    writePosters(next);
    upsertPoster(poster);

    setFormOpen(false);
    setEditingPoster(null);
    setCompressed(null);
    setExistingImageUrl('');
    showSuccess(
      editingPoster
        ? `Poster "${poster.title}" updated.`
        : isAdvertisement(poster)
          ? `Advertisement "${poster.title}" published to the Advertisement Corner.`
          : `Poster "${poster.title}" published to the noticeboard.`,
    );
  };

  const handleTogglePin = (poster: Poster) => {
    if (!isAdmin) return;
    const now = new Date().toISOString();
    const pinning = !poster.pinned;
    const current = readPosters();
    const next = current.map((p) => {
      if (p.id === poster.id) {
        return {
          ...p,
          pinned: pinning,
          pinnedAt: pinning ? now : undefined,
          updatedAt: now,
        };
      }
      // Single-pin semantics: a newly pinned poster replaces the old one.
      if (pinning && p.pinned) return { ...p, pinned: false, pinnedAt: undefined, updatedAt: now };
      return p;
    });
    writePosters(next);
    const updated = next.find((p) => p.id === poster.id);
    if (updated) upsertPoster(updated);
    showSuccess(
      pinning
        ? `"${poster.title}" is now pinned to the Dashboard.`
        : `"${poster.title}" unpinned from the Dashboard.`,
    );
  };

  const handleDelete = async (poster: Poster) => {
    // Unified cascading delete: tombstone + local scrub + queued
    // 4-segment Firestore delete (schools/{schoolId}/posters/{id}) +
    // lastSyncedHashes cleanup. The local store write below keeps this
    // screen instant; deleteEntity owns the permanent removal.
    removePosterFromStore(poster.id);
    await deleteEntity(POSTERS_COLLECTION, poster.id, { record: poster });
    setPendingDelete(null);
    showSuccess(`Poster "${poster.title}" deleted.`);
  };

  const removePosterFromStore = (posterId: string) => {
    writePosters(readPosters().filter((p) => p.id !== posterId));
  };

  const previewUrl = compressed?.dataUrl || existingImageUrl;

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-32">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 bg-indigo-600 rounded-2xl flex items-center justify-center text-white shadow-xl shadow-indigo-100 dark:shadow-none shrink-0">
            <Images size={24} />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white tracking-tight truncate">
              Noticeboard &amp; Advertisement Corner
            </h1>
            <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Official school notices and community advertisements from Admins and Teachers — view, enlarge and download.
            </p>
          </div>
        </div>
        <Button
          onClick={openUpload}
          data-testid="upload-poster-button"
          className="rounded-2xl gap-2 h-12 px-6 bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-lg shadow-indigo-200 dark:shadow-none active:scale-95 transition-transform shrink-0"
        >
          <Plus size={18} /> Upload Poster
        </Button>
      </div>

      {/* Quick filter tabs: All / School Notices / Advertisements */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
          <div
            className="inline-flex flex-wrap gap-1 p-1 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-fit max-w-full"
            role="tablist"
            aria-label="Noticeboard filter"
          >
            {POSTER_BOARD_TABS.map((tab) => {
              const active = boardTab === tab;
              const isAdsTab = tab === 'Advertisements';
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setBoardTab(tab);
                    // Category chips only apply within School Notices.
                    if (tab !== 'School Notices') setCategoryFilter('All');
                  }}
                  data-testid={`board-tab-${tab.toLowerCase().replace(/\s+/g, '-')}`}
                  className={cn(
                    'px-3.5 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5',
                    active
                      ? isAdsTab
                        ? 'bg-violet-600 text-white shadow-md'
                        : 'bg-indigo-600 text-white shadow-md'
                      : 'text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300',
                  )}
                >
                  {isAdsTab ? <Megaphone size={13} /> : <Images size={13} />}
                  {tab}
                  <span
                    className={cn(
                      'text-[10px] font-black px-1.5 py-0.5 rounded-full',
                      active
                        ? 'bg-white/25 text-white'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-300',
                    )}
                  >
                    {tabCounts[tab]}
                  </span>
                </button>
              );
            })}
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notices, ads, businesses or uploaders…"
            className="sm:max-w-xs rounded-xl h-10 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 sm:ml-auto"
            aria-label="Search posters"
          />
          <span className="text-xs font-bold text-slate-400 shrink-0">
            {filteredPosters.length} item{filteredPosters.length === 1 ? '' : 's'}
            {expiredCount > 0 ? ` · ${expiredCount} expired hidden` : ''}
          </span>
        </div>

        {/* Category chips (School Notices tab only) */}
        {boardTab === 'School Notices' && (
          <div className="flex flex-wrap gap-2">
            {['All', ...POSTER_CATEGORIES.filter((c) => c !== 'Advertisement')].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={cn(
                  'px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors',
                  categoryFilter === cat
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-md'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300 hover:text-indigo-600',
                )}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Board */}
      {filteredPosters.length === 0 ? (
        <Card className="rounded-3xl border-2 border-dashed border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <CardContent className="py-16 flex flex-col items-center text-center gap-3 px-6">
            <div className="w-16 h-16 rounded-3xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-500 flex items-center justify-center">
              <ImageIcon size={30} />
            </div>
            <h2 className="text-lg font-black text-slate-900 dark:text-white">
              {allPosters.length === 0
                ? 'No notices or ads yet'
                : boardTab === 'Advertisements'
                  ? 'No advertisements yet'
                  : 'No posters match your filters'}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md">
              {allPosters.length === 0
                ? 'Upload the first poster — event flyers, announcements, celebrations and community advertisements appear here for the whole school, even offline.'
                : boardTab === 'Advertisements'
                  ? 'Publish the first advertisement with a business name, WhatsApp contact and offer badge.'
                  : 'Try a different category or search term.'}
            </p>
            <Button
              onClick={openUpload}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold gap-2 mt-1"
            >
              <Plus size={16} /> Upload Poster
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 items-start">
          {filteredPosters.map((poster) => {
            const expired = isPosterExpired(poster);
            const editable = canEditPoster(poster, user);
            const isAd = isAdvertisement(poster);
            const waHref = isAd ? whatsappHref(poster.contactPhone) : '';
            const callHref = isAd ? telHref(poster.contactPhone) : '';
            return (
              <Card
                key={poster.id}
                className={cn(
                  'rounded-3xl overflow-hidden shadow-sm hover:shadow-xl transition-all duration-300 bg-white dark:bg-slate-900 group',
                  isAd
                    ? 'border-2 border-violet-200 dark:border-violet-800/70'
                    : 'border border-slate-200/80 dark:border-slate-800',
                )}
                data-testid={`poster-card-${poster.id}`}
              >
                <button
                  type="button"
                  onClick={() => setLightboxPoster(poster)}
                  aria-label={`Enlarge poster: ${poster.title}`}
                  className="block w-full bg-slate-50 dark:bg-slate-800/60 cursor-zoom-in relative"
                >
                  <img
                    src={poster.imageUrl}
                    alt={poster.title}
                    className="w-full h-56 object-contain group-hover:scale-[1.02] transition-transform duration-300"
                    loading="lazy"
                  />
                  {poster.pinned && (
                    <span className="absolute top-3 left-3 inline-flex items-center gap-1 bg-amber-500 text-white text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full shadow-md">
                      <Pin size={11} /> Pinned
                    </span>
                  )}
                  {isAd && poster.priceBadge && (
                    <span className="absolute top-3 right-3 inline-flex items-center gap-1 bg-violet-600 text-white text-[11px] font-black px-2.5 py-1 rounded-full shadow-md max-w-[70%] truncate">
                      <Tag size={11} className="shrink-0" /> {poster.priceBadge}
                    </span>
                  )}
                  {expired && (
                    <span className="absolute bottom-3 right-3 bg-slate-900/80 text-white text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full">
                      Expired
                    </span>
                  )}
                </button>

                <CardContent className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge className={cn('border font-bold', CATEGORY_STYLES[poster.category] || CATEGORY_STYLES.General)}>
                      {poster.category}
                    </Badge>
                    {poster.expiryDate && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-400">
                        <CalendarClock size={12} /> Expires {poster.expiryDate}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0">
                    <h3 className="font-black text-slate-900 dark:text-white leading-snug line-clamp-2">
                      {capitalizeWords(poster.title)}
                    </h3>
                    {isAd && poster.advertiserName && (
                      <p className="flex items-center gap-1.5 text-xs font-bold text-violet-600 dark:text-violet-300 mt-1">
                        <Building2 size={13} className="shrink-0" />
                        <span className="truncate">{capitalizeWords(poster.advertiserName)}</span>
                      </p>
                    )}
                    {poster.caption && (
                      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-1 line-clamp-3 whitespace-pre-wrap">
                        {poster.caption}
                      </p>
                    )}
                    <p className="text-[11px] font-bold text-slate-400 mt-1.5">
                      Uploaded by {poster.uploadedBy}
                      {poster.uploadedAt
                        ? ` · ${new Date(poster.uploadedAt).toLocaleDateString(undefined, {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}`
                        : ''}
                      {poster.imageBytes ? ` · ${formatBytes(poster.imageBytes)}` : ''}
                    </p>
                  </div>

                  {/* Advertisement contact actions — one-click WhatsApp / Call */}
                  {isAd && poster.contactPhone && (waHref || callHref) && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {waHref && (
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`poster-whatsapp-${poster.id}`}
                          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-colors"
                        >
                          <MessageCircle size={14} /> WhatsApp {poster.contactPhone}
                        </a>
                      )}
                      {callHref && (
                        <a
                          href={callHref}
                          data-testid={`poster-call-${poster.id}`}
                          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-bold transition-colors"
                        >
                          <Phone size={14} /> Call
                        </a>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      onClick={() => setLightboxPoster(poster)}
                      className="rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold gap-1.5"
                      data-testid={`poster-enlarge-${poster.id}`}
                    >
                      <Maximize2 size={14} /> Enlarge
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void downloadPosterImage(poster)}
                      className="rounded-xl font-bold gap-1.5 border-indigo-200 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
                      data-testid={`poster-download-${poster.id}`}
                    >
                      <Download size={14} /> Download Poster
                    </Button>
                    {isAdmin && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleTogglePin(poster)}
                        className={cn(
                          'rounded-xl font-bold gap-1.5',
                          poster.pinned
                            ? 'border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 dark:border-amber-800 dark:text-amber-300 dark:bg-amber-950/40'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800',
                        )}
                        data-testid={`poster-pin-${poster.id}`}
                        aria-pressed={Boolean(poster.pinned)}
                      >
                        {poster.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                        {poster.pinned ? 'Unpin' : 'Pin to Dashboard'}
                      </Button>
                    )}
                    {editable && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openEdit(poster)}
                          className="rounded-xl font-bold gap-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                          data-testid={`poster-edit-${poster.id}`}
                        >
                          <Pencil size={14} /> Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setPendingDelete(poster)}
                          className="rounded-xl font-bold gap-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                          data-testid={`poster-delete-${poster.id}`}
                        >
                          <Trash2 size={14} /> Delete
                        </Button>
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Upload / Edit modal */}
      <Modal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        title={
          editingPoster
            ? isAdvertisement(editingPoster)
              ? 'Edit Advertisement'
              : 'Edit Poster'
            : 'Upload Poster or Advertisement'
        }
        description="Images are compressed automatically (max 1080px, under ~300 KB) so they sync safely offline and to the cloud."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)} className="rounded-xl font-bold">
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={isSaving || isCompressing}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold gap-2 shadow-lg shadow-indigo-100 dark:shadow-none"
              data-testid="poster-save-button"
            >
              {isSaving
                ? 'Saving…'
                : editingPoster
                  ? 'Save Changes'
                  : form.category === 'Advertisement'
                    ? 'Publish Advertisement'
                    : 'Publish Poster'}
            </Button>
          </>
        }
      >
        <div className="space-y-4 py-2">
          {/* Image picker / preview */}
          {previewUrl ? (
            <div className="space-y-2">
              <div className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60">
                <img
                  src={previewUrl}
                  alt="Poster preview"
                  className="w-full max-h-72 object-contain"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold text-slate-400">
                  {compressed
                    ? `Compressed to ${compressed.width}×${compressed.height} · ${formatBytes(compressed.bytes)} (from ${formatBytes(compressed.originalBytes)})`
                    : 'Current poster image'}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCompressed(null);
                    setExistingImageUrl('');
                  }}
                  className="rounded-lg font-bold gap-1.5 text-rose-600 border-rose-200 hover:bg-rose-50 dark:border-rose-800 dark:hover:bg-rose-950/40 ml-auto"
                >
                  <X size={14} /> Remove image
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg font-bold gap-1.5"
                >
                  <UploadCloud size={14} /> Replace
                </Button>
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
              }}
              data-testid="poster-upload-zone"
              className={cn(
                'flex flex-col items-center justify-center gap-2 px-4 py-8 rounded-2xl border-2 border-dashed cursor-pointer transition-colors',
                isDragging
                  ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 hover:border-indigo-400 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/30',
              )}
            >
              <div className="w-11 h-11 rounded-2xl bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shadow-sm border border-slate-100 dark:border-slate-700">
                <UploadCloud size={22} />
              </div>
              <div className="text-center">
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  <span className="text-indigo-600 dark:text-indigo-400">Click to upload</span> or drag and drop
                </p>
                <p className="text-[11px] font-bold text-slate-400 mt-0.5">
                  JPG, PNG or WEBP · auto-compressed to max 1080px / ~300 KB
                </p>
              </div>
              {isCompressing && (
                <p className="text-[11px] font-bold text-indigo-500">Compressing image…</p>
              )}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept={POSTER_ACCEPT_ATTR}
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
            className="hidden"
            aria-label="Choose poster image"
          />

          <div className="space-y-2">
            <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">Title *</Label>
            <Input
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="e.g. Inter-House Sports Day — Friday"
              className="rounded-xl h-11 border-slate-200 dark:border-slate-700"
              data-testid="poster-title-input"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">Caption (optional)</Label>
            <Textarea
              value={form.caption}
              onChange={(e) => setForm((f) => ({ ...f, caption: e.target.value }))}
              placeholder="Short supporting details shown under the poster…"
              className="rounded-2xl border-slate-200 dark:border-slate-700 min-h-[80px]"
              data-testid="poster-caption-input"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">Category</Label>
              <Select
                value={form.category}
                onValueChange={(v) => setForm((f) => ({ ...f, category: v as PosterCategory }))}
              >
                <SelectTrigger className="rounded-xl h-11 border-slate-200 dark:border-slate-700" data-testid="poster-category-select">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {POSTER_CATEGORIES.map((cat) => (
                    <SelectItem key={cat} value={cat}>
                      {cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {form.category === 'Advertisement' ? 'Expiry Date (optional)' : 'Expiry Date (optional)'}
              </Label>
              <Input
                type="date"
                value={form.expiryDate}
                onChange={(e) => setForm((f) => ({ ...f, expiryDate: e.target.value }))}
                className="rounded-xl h-11 border-slate-200 dark:border-slate-700"
                data-testid="poster-expiry-input"
              />
              {form.category === 'Advertisement' && (
                <p className="text-[11px] font-medium text-slate-400">
                  The ad automatically hides from the board once this date passes.
                </p>
              )}
            </div>
          </div>

          {/* Advertisement-only fields */}
          {form.category === 'Advertisement' && (
            <div
              className="space-y-4 p-4 rounded-2xl border border-violet-200 dark:border-violet-800 bg-violet-50/60 dark:bg-violet-950/30"
              data-testid="advertisement-fields"
            >
              <p className="flex items-center gap-2 text-sm font-black text-violet-700 dark:text-violet-300">
                <Megaphone size={16} /> Advertisement Details
                <span className="text-[10px] font-bold uppercase tracking-widest text-violet-400">Optional</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Advertiser / Business Name
                  </Label>
                  <Input
                    value={form.advertiserName}
                    onChange={(e) => setForm((f) => ({ ...f, advertiserName: e.target.value }))}
                    placeholder="e.g. Mama Njoroge Cyber & Printing"
                    className="rounded-xl h-11 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    data-testid="poster-advertiser-input"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                    Contact Phone / WhatsApp
                  </Label>
                  <Input
                    value={form.contactPhone}
                    onChange={(e) => setForm((f) => ({ ...f, contactPhone: e.target.value }))}
                    placeholder="e.g. 0712 345 678"
                    inputMode="tel"
                    className="rounded-xl h-11 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    data-testid="poster-contact-input"
                  />
                  <p className="text-[11px] font-medium text-slate-400">
                    Shown on the ad card with one-click WhatsApp / Call buttons.
                  </p>
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Price / Offer Badge (optional)
                </Label>
                <Input
                  value={form.priceBadge}
                  onChange={(e) => setForm((f) => ({ ...f, priceBadge: e.target.value }))}
                  placeholder="e.g. KSh 1,200 or Special Offer"
                  className="rounded-xl h-11 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  data-testid="poster-price-input"
                />
              </div>
            </div>
          )}

          {isAdmin ? (
            <div className="flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Pin size={14} className="text-amber-600 shrink-0" /> Pin to Dashboard
                </p>
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                  Shows as the latest pinned poster on the Admin &amp; Teacher dashboards.
                </p>
              </div>
              <Switch
                checked={form.pinned}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, pinned: checked }))}
                aria-label="Pin to Dashboard"
                data-testid="poster-pin-toggle"
              />
            </div>
          ) : (
            <p className="flex items-start gap-2 text-[11px] font-medium text-slate-400">
              <ShieldCheck size={14} className="shrink-0 mt-0.5" />
              Only Admins can pin a poster to the Dashboard. Your poster will still appear on this noticeboard for everyone.
            </p>
          )}

          <p className="text-[11px] font-bold text-slate-400">
            Uploaded by {user?.name || 'Staff Member'}
            {editingPoster ? ` · originally uploaded ${new Date(editingPoster.uploadedAt).toLocaleDateString()}` : ''}
          </p>
        </div>
      </Modal>

      {/* Delete confirmation */}
      <AlertDialog open={!!pendingDelete} onOpenChange={() => setPendingDelete(null)}>
        <AlertDialogContent className="rounded-3xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-xl font-black">
              {pendingDelete && isAdvertisement(pendingDelete) ? 'Delete Advertisement?' : 'Delete Poster?'}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm text-slate-500">
              This will permanently remove “<strong>{pendingDelete?.title}</strong>” from the
              noticeboard on every device. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="rounded-xl font-bold border-slate-200 dark:border-slate-700">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingDelete && void handleDelete(pendingDelete)}
              className="bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold gap-2 shadow-lg shadow-rose-100"
              data-testid="poster-delete-confirm"
            >
              <Trash2 size={16} /> Delete Poster
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PosterLightbox poster={lightboxPoster} onClose={() => setLightboxPoster(null)} />
    </div>
  );
}
