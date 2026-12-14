/**
 * posterCompression.ts — Client-side poster image compression.
 *
 * Poster images are stored as base64 data-URLs inside the poster record
 * itself (offline-first `munyaka_posters` store + Firestore
 * `posters/{posterId}` documents). A raw phone photo is often several
 * megabytes, which would overflow localStorage/IndexedDB and blow
 * Firestore's 1 MB document limit — so every upload is resized and
 * re-encoded in the browser on an offscreen `<canvas>` first:
 *
 *   • max width 1080 px (aspect ratio preserved, never upscaled)
 *   • WebP at quality 0.78 (JPEG fallback where WebP encoding is
 *     unsupported), stepping quality — and finally width — down until
 *     the payload is well under 300 KB
 *
 * The result is a `data:image/...` URL small enough to sync safely.
 * Mirrors the proven approach in `logoCompression.ts`, tuned for
 * full-page posters instead of crests.
 */

/** Maximum width (px) of a compressed poster; height scales proportionally. */
export const POSTER_MAX_WIDTH = 1080;
/** Primary encode quality (WebP/JPEG). */
export const POSTER_QUALITY = 0.78;
/** Target ceiling for the compressed payload, in bytes (~300 KB). */
export const POSTER_MAX_BYTES = 300 * 1024;
/** Accepted upload MIME types. */
export const POSTER_ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Accepted upload file extensions (for the file picker). */
export const POSTER_ACCEPT_ATTR = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';

export interface CompressedPosterImage {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  /** Approximate byte size of the encoded image payload. */
  bytes: number;
  /** Original file size in bytes. */
  originalBytes: number;
}

/** Load a `File`/`Blob` into an `HTMLImageElement` via an object URL. */
function loadImage(source: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(source);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode the selected image file. Please choose a JPG, PNG or WEBP image.'));
    };
    img.src = url;
  });
}

/** Approximate decoded byte size of a base64 data-URL. */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** Extract the base64 payload + MIME type from a data-URL. */
export function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl || '');
  if (!match) return { mimeType: 'application/octet-stream', base64: dataUrl || '' };
  return { mimeType: match[1] || 'application/octet-stream', base64: match[3] || '' };
}

/** Encode the canvas as WebP (preferred) with a JPEG fallback. */
function encodeCanvas(canvas: HTMLCanvasElement, quality: number): string {
  const webp = canvas.toDataURL('image/webp', quality);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Resize + compress an uploaded poster image to at most 1080 px wide,
 * WebP/JPEG quality 0.78, stepping down until the payload is under
 * ~300 KB so it can never overflow local storage or Firestore's 1 MB
 * document limit.
 *
 * @param file - The JPG/PNG/WEBP `File` chosen in the upload input.
 * @returns The compressed image as a data-URL plus its metadata.
 * @throws When the file is not an accepted image type or cannot be decoded.
 */
export async function compressPosterImage(file: File | Blob): Promise<CompressedPosterImage> {
  if (typeof document === 'undefined') {
    throw new Error('Image compression is unavailable in this environment.');
  }
  const type = (file as File).type || '';
  const name = (file as File).name || '';
  const looksAccepted =
    (POSTER_ACCEPTED_TYPES as readonly string[]).includes(type) ||
    /\.(jpe?g|png|webp)$/i.test(name);
  if (!looksAccepted) {
    throw new Error('Only JPG, PNG and WEBP poster images are supported.');
  }

  const img = await loadImage(file);
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;
  if (!naturalWidth || !naturalHeight) {
    throw new Error('Could not read the dimensions of the selected image.');
  }

  const drawAtWidth = (targetWidth: number): HTMLCanvasElement => {
    const scale = Math.min(1, targetWidth / naturalWidth);
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable — cannot compress the poster image.');
    // White matte so transparent PNGs survive the JPEG fallback intact.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas;
  };

  let width = Math.min(naturalWidth, POSTER_MAX_WIDTH);
  let canvas = drawAtWidth(width);
  let dataUrl = encodeCanvas(canvas, POSTER_QUALITY);

  // Step quality down until under the ~300 KB budget…
  if (estimateDataUrlBytes(dataUrl) > POSTER_MAX_BYTES) {
    for (const quality of [0.65, 0.52, 0.4]) {
      const candidate = encodeCanvas(canvas, quality);
      if (estimateDataUrlBytes(candidate) < estimateDataUrlBytes(dataUrl)) dataUrl = candidate;
      if (estimateDataUrlBytes(dataUrl) <= POSTER_MAX_BYTES) break;
    }
  }
  // …and finally shrink the width itself for very dense images.
  while (estimateDataUrlBytes(dataUrl) > POSTER_MAX_BYTES && width > 360) {
    width = Math.max(360, Math.floor(width * 0.75));
    canvas = drawAtWidth(width);
    dataUrl = encodeCanvas(canvas, 0.6);
  }

  const mimeType = dataUrl.startsWith('data:image/webp')
    ? 'image/webp'
    : dataUrl.startsWith('data:image/png')
      ? 'image/png'
      : 'image/jpeg';

  return {
    dataUrl,
    mimeType,
    width: canvas.width,
    height: canvas.height,
    bytes: estimateDataUrlBytes(dataUrl),
    originalBytes: file.size || 0,
  };
}
