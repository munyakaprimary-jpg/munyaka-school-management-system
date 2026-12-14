import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Pin, Download, Maximize2, Image as Images } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Poster, getPinnedPoster } from '@/types/poster';
import { usePosters } from '@/services/postersStore';
import { PosterLightbox } from '@/components/posters/PosterLightbox';
import { downloadPosterImage } from '@/utils/posterDownload';
import { capitalizeWords } from '@/utils/capitalize';

/**
 * Dashboard / Teacher Portal pinned-poster spotlight.
 *
 * Shows the latest Admin-pinned poster (non-expired) with a
 * click-to-enlarge full-screen lightbox and a **Download Poster**
 * button. Renders nothing when no poster is pinned, so dashboards stay
 * clean until an Admin pins one from Posters & Noticeboard.
 */
export const PinnedPosterCard: React.FC = () => {
  const navigate = useNavigate();
  const posters = usePosters();
  const [lightboxPoster, setLightboxPoster] = useState<Poster | null>(null);

  const pinned = useMemo(() => getPinnedPoster(posters), [posters]);
  if (!pinned) return null;

  return (
    <>
      <Card
        className="border-2 border-amber-300 dark:border-amber-700/60 shadow-md rounded-3xl overflow-hidden bg-white dark:bg-slate-900"
        data-testid="pinned-poster-card"
      >
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Pin size={18} />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base font-black text-slate-900 dark:text-white truncate">
                Pinned Poster
              </CardTitle>
              <p className="text-[11px] font-bold text-slate-400 truncate">
                From the Posters &amp; Noticeboard
              </p>
            </div>
          </div>
          <Badge className="bg-indigo-600 text-white border-none font-bold shrink-0">
            {pinned.category}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <button
            type="button"
            onClick={() => setLightboxPoster(pinned)}
            aria-label={`Enlarge poster: ${pinned.title}`}
            className="block w-full rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 group cursor-zoom-in"
            data-testid="pinned-poster-image-button"
          >
            <img
              src={pinned.imageUrl}
              alt={pinned.title}
              className="w-full max-h-[420px] object-contain group-hover:scale-[1.01] transition-transform duration-300"
              loading="lazy"
            />
          </button>
          <div className="min-w-0">
            <h3 className="font-black text-slate-900 dark:text-white leading-snug">
              {capitalizeWords(pinned.title)}
            </h3>
            {pinned.caption && (
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-1 line-clamp-3 whitespace-pre-wrap">
                {pinned.caption}
              </p>
            )}
            <p className="text-[11px] font-bold text-slate-400 mt-1.5">
              Uploaded by {pinned.uploadedBy}
              {pinned.uploadedAt
                ? ` · ${new Date(pinned.uploadedAt).toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => setLightboxPoster(pinned)}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold gap-2"
              data-testid="pinned-poster-enlarge"
            >
              <Maximize2 size={16} /> Enlarge Poster
            </Button>
            <Button
              onClick={() => void downloadPosterImage(pinned)}
              variant="outline"
              className="rounded-xl font-bold gap-2 border-indigo-200 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:text-indigo-300 dark:hover:bg-indigo-950/40"
              data-testid="pinned-poster-download"
            >
              <Download size={16} /> Download Poster
            </Button>
            <Button
              onClick={() => navigate('/posters')}
              variant="ghost"
              className="rounded-xl font-bold gap-2 text-slate-500 hover:text-indigo-600"
              data-testid="pinned-poster-view-board"
            >
              <Images size={16} /> View Noticeboard
            </Button>
          </div>
        </CardContent>
      </Card>

      <PosterLightbox poster={lightboxPoster} onClose={() => setLightboxPoster(null)} />
    </>
  );
};

export default PinnedPosterCard;
