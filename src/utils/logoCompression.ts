/**
 * logoCompression.ts — Compress an uploaded school logo/crest before it
 * is saved as a base64 data-URL in `settings.logoUrl`.
 *
 * Why this exists
 * ───────────────
 * The Settings page used to store the raw `FileReader` data-URL of
 * whatever image the admin picked — often a multi-megabyte photo. That
 * blob then rode along in every settings cloud push: the Firestore
 * write timed out (`20 — signal is aborted without reason`) and the
 * `settings/logoUrl` item stayed stuck in the Sync Queue modal forever.
 *
 * This helper downscales the image on an offscreen `<canvas>` to at
 * most 300×300 px and re-encodes it (PNG for images with transparency,
 * WebP otherwise) stepping the quality down until the data-URL is
 * under 150 KB. A crest is displayed at ~64–128 px, so 300×300 is
 * visually lossless for its purpose while keeping the settings
 * document small enough to push reliably.
 *
 * Failure policy: if the image cannot be decoded (corrupt file,
 * unsupported format) or canvas is unavailable, the promise rejects so
 * the caller can show an error instead of saving a broken logo. If the
 * compressed result is somehow still larger than the original, the
 * smaller of the two is returned.
 */

/** Maximum edge length (px) of the compressed crest. */
export const LOGO_MAX_DIMENSION = 300;
/** Maximum accepted size of the compressed data-URL, in bytes. */
export const LOGO_MAX_BYTES = 150 * 1024;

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
      reject(new Error('Could not decode the selected image file.'));
    };
    img.src = url;
  });
}

/** Encode the canvas, preferring WebP and falling back to PNG. */
function encodeCanvas(
  canvas: HTMLCanvasElement,
  preferWebp: boolean,
  quality: number,
): string {
  if (preferWebp) {
    const webp = canvas.toDataURL('image/webp', quality);
    // Some browsers silently fall back to PNG when WebP encoding is
    // unsupported — detect that and keep the PNG result.
    if (webp.startsWith('data:image/webp')) return webp;
  }
  return canvas.toDataURL('image/png');
}

/**
 * Compress an uploaded logo image file into a small data-URL suitable
 * for `settings.logoUrl`: max 300×300 px, under 150 KB.
 *
 * @param file - The image `File` chosen in the upload input.
 * @returns A `data:image/...` URL string.
 * @throws When the file cannot be decoded as an image.
 */
export async function compressLogoImage(file: File | Blob): Promise<string> {
  if (typeof document === 'undefined') {
    throw new Error('Image compression is unavailable in this environment.');
  }
  const img = await loadImage(file);
  const naturalWidth = img.naturalWidth || img.width;
  const naturalHeight = img.naturalHeight || img.height;
  if (!naturalWidth || !naturalHeight) {
    throw new Error('Could not read the dimensions of the selected image.');
  }

  const scale = Math.min(1, LOGO_MAX_DIMENSION / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas is unavailable — cannot compress the logo.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  // Transparency (PNG logos with alpha) must stay PNG; opaque photos
  // compress far better as WebP. Sample the corners for alpha.
  let hasAlpha = false;
  try {
    const pixels = ctx.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 255) {
        hasAlpha = true;
        break;
      }
    }
  } catch {
    /* tainted canvas — treat as opaque */
  }

  let best = encodeCanvas(canvas, !hasAlpha, 0.85);
  if (best.length > LOGO_MAX_BYTES && !hasAlpha) {
    // Step quality down until under the budget (or floor reached).
    for (const quality of [0.7, 0.55, 0.4, 0.25]) {
      const candidate = encodeCanvas(canvas, true, quality);
      if (candidate.length < best.length) best = candidate;
      if (best.length <= LOGO_MAX_BYTES) break;
    }
  }

  // Never return something larger than the raw upload: fall back to
  // the original data-URL when compression did not help (e.g. a tiny
  // already-optimized SVG/PNG). SVG sources are returned as-is since
  // rasterizing them at 300px would lose their vector sharpness.
  const isSvg =
    (file instanceof File && file.type === 'image/svg+xml') ||
    (file instanceof Blob && file.type === 'image/svg+xml');
  if (isSvg || file.size <= best.length) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.readAsDataURL(file);
    });
  }
  return best;
}
