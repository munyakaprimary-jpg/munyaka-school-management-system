import React, { useEffect } from 'react';
import { X, Download, Pin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Poster } from '@/types/poster';
import { downloadPosterImage } from '@/utils/posterDownload';
import { capitalizeWords } from '@/utils/capitalize';

interface PosterLightboxProps {
  poster: Poster | null;
  onClose: () => void;
}

/**
 * Full-screen click-to-enlarge lightbox for a poster. Shows the image
 * at full size with its title/caption, uploader credit, and a
 * **Download Poster** action. Closes on backdrop click or Escape.
 */
export const PosterLightbox: React.FC<PosterLightboxProps> = ({ poster, onClose }) => {
  useEffect(() => {
    if (!poster) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [poster, onClose]);

  if (!poster) return null;

  return (
    <div
      className="fixed inset-0 z-[9999] bg-slate-950/95 backdrop-blur-sm flex flex-col animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={`Poster: ${poster.title}`}
      data-testid="poster-lightbox"
      onClick={onClose}
    >
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Badge className="bg-indigo-600 text-white border-none font-bold shrink-0">
            {poster.category}
          </Badge>
          {poster.pinned && (
            <Badge className="bg-amber-500 text-white border-none font-bold shrink-0 flex items-center gap-1">
              <Pin size={11} /> Pinned
            </Badge>
          )}
          <span className="text-xs font-bold text-slate-400 truncate hidden sm:inline">
            Uploaded by {poster.uploadedBy}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          <Button
            onClick={() => void downloadPosterImage(poster)}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold gap-2"
            data-testid="poster-lightbox-download"
          >
            <Download size={16} /> Download Poster
          </Button>
          <button
            onClick={onClose}
            aria-label="Close poster viewer"
            className="w-10 h-10 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      <div
        className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pb-6 flex flex-col items-center"
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={poster.imageUrl}
          alt={poster.title}
          className="max-w-full max-h-[72vh] w-auto h-auto object-contain rounded-2xl shadow-2xl bg-white"
          draggable={false}
        />
        <div className="mt-5 max-w-2xl w-full text-center space-y-1.5">
          <h3 className="text-lg sm:text-xl font-black text-white leading-snug">
            {capitalizeWords(poster.title)}
          </h3>
          {poster.caption && (
            <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {poster.caption}
            </p>
          )}
          <p className="text-[11px] font-bold text-slate-500">
            {poster.uploadedBy}
            {poster.uploadedAt
              ? ` · ${new Date(poster.uploadedAt).toLocaleDateString(undefined, {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}`
              : ''}
            {poster.expiryDate ? ` · Expires ${poster.expiryDate}` : ''}
          </p>
        </div>
      </div>
    </div>
  );
};

export default PosterLightbox;
