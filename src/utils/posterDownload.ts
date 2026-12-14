/**
 * posterDownload.ts — Download a poster image to the device.
 *
 * Poster images are stored as base64 data-URLs inside the poster
 * record, so downloading is a pure client-side operation: decode the
 * data-URL to a Blob and trigger a save (web) — on native platforms the
 * shared `downloadDocument` helper writes it via the Capacitor
 * Filesystem instead. Falls back to opening the image in a new tab if
 * the programmatic download is blocked.
 */

import { Poster } from '@/types/poster';
import { parseDataUrl } from '@/utils/posterCompression';
import { downloadDocument } from '@/utils/downloadHelper';
import { showSuccess, showError } from '@/utils/toast';

/** File extension for a poster MIME type. */
export function posterExtension(mimeType?: string): string {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  return 'jpg';
}

/** Safe download filename for a poster (`<title-slug>.<ext>`). */
export function posterFileName(poster: Poster): string {
  const slug =
    String(poster.title || 'poster')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'poster';
  const ext = posterExtension(poster.imageMimeType);
  return `${slug}.${ext}`;
}

/** Download a poster's image to the device. */
export async function downloadPosterImage(poster: Poster): Promise<boolean> {
  if (!poster?.imageUrl) {
    showError('This poster has no image to download.');
    return false;
  }
  const filename = posterFileName(poster);
  try {
    const { mimeType, base64 } = parseDataUrl(poster.imageUrl);
    const result = await downloadDocument({
      base64,
      filename,
      mimeType: mimeType || poster.imageMimeType || 'image/jpeg',
    });
    if (result.success) return true;
    throw new Error(result.message || 'Download failed');
  } catch (err) {
    console.warn('[posterDownload] Download helper failed, falling back to anchor download:', err);
    try {
      const link = document.createElement('a');
      link.href = poster.imageUrl;
      link.download = filename;
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showSuccess(`Downloading ${filename}`);
      return true;
    } catch {
      window.open(poster.imageUrl, '_blank', 'noopener,noreferrer');
      return true;
    }
  }
}
