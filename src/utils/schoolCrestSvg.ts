/**
 * schoolCrestSvg.ts — Single source of truth for the Munyaka circular crest.
 *
 * The emblem is a 240×282 vector design: the circular crest occupies the
 * top 240×240 and a dedicated motto ribbon sits cleanly below the ring:
 *   - Widened royal-blue outer ring (#1B3687) bordered by clean gold trim
 *     rings (#D4AF37 / #EAB308).
 *   - Curved white bold uppercase <textPath> lettering along the top arc of
 *     the ring: "MUNYAKA PRIMARY & JUNIOR SCHOOL", flanked by two small gold
 *     five-pointed stars on the left and right sides.
 *   - Inner green shield (#1E5B2A) with a gold star at the top, the live
 *     analogue clock hands, and gold side markers (torches).
 *   - Curved white bold uppercase <textPath> lettering along the bottom arc
 *     of the ring: "P.O. BOX 5239-30100, ELDORET".
 *   - Royal-blue motto ribbon ("KNOWLEDGE IS POWER") with gold trim and
 *     notched/folded ends, centred BELOW the bottom of the circular ring —
 *     it never covers the shield.
 *
 * The same builder feeds the React component (SchoolShieldClock), the
 * certificate HTML template, the shared print headers, and the jsPDF
 * certificate fallback (via a rasterised PNG data URL), so the crest is
 * pixel-identical everywhere and scales crisply at every size — large on
 * the landing/login screen, compact in the sidebar, and high-resolution on
 * printed A4 report cards and certificates — without clipping text paths.
 *
 * Geometry notes (viewBox 0 0 240 282, ring centre 120,120):
 *   - Outer gold trim ring r=117, royal-blue band r=114 → r=84, inner gold
 *     trim ring r=84, crisp white inner disc r=81. The blue band is 30 units
 *     wide so the curved text sits comfortably inside it.
 *   - Top text: wide arc (baseline r=100, ±88°) drawn left→right over the
 *     top (sweep-flag 1) with an adaptive font size so the full school name
 *     fits without clipping; glyphs rise outward to r≈109.
 *   - Bottom text: arc (baseline r=100, 180°±70°) drawn right→left under the
 *     bottom (sweep-flag 0, counter-clockwise) so "P.O. BOX 5239-30100,
 *     ELDORET" reads upright left-to-right — glyph tops point toward the
 *     centre, never inverted, and the arc is fully separated from the top
 *     arc (no collision at the top of the ring).
 *   - The shield sits on the white disc. The motto ribbon hangs below the
 *     ring: its top edge (y=243) clears the ring's bottom gold border
 *     (y=237) by 6 units, the body spans y=243–267, and the folded tails
 *     end at y=275 — all inside the 282-tall viewBox, so nothing clips.
 */

export const CREST_VIEWBOX = '0 0 240 282';
/** Width ÷ height of the full crest (ring + motto ribbon below it). */
export const CREST_ASPECT_RATIO = 240 / 282;
export const CREST_DEFAULT_SCHOOL_NAME = 'MUNYAKA PRIMARY & JUNIOR SCHOOL';
export const CREST_DEFAULT_LOCATION = 'P.O. BOX 5239-30100, ELDORET';
export const CREST_DEFAULT_MOTTO = 'KNOWLEDGE IS POWER';

export const CREST_COLORS = {
  royalBlue: '#1B3687',
  royalBlueDeep: '#16296B',
  gold: '#D4AF37',
  goldBright: '#EAB308',
  goldDeep: '#B45309',
  shieldGreen: '#1E5B2A',
  shieldGreenDeep: '#15532A',
  white: '#FFFFFF',
  red: '#EF4444',
} as const;

export interface SchoolCrestSvgOptions {
  /** Unique id prefix for the <defs> arc paths (must differ per instance). */
  idPrefix: string;
  /** School name curved along the top arc (uppercased automatically). */
  schoolName?: string;
  /** Location curved along the bottom arc (uppercased automatically). */
  location?: string;
  /** Motto shown on the ribbon (uppercased automatically). */
  motto?: string;
  /** Clock hand angles in degrees (0 = pointing up). Omit for a static crest. */
  hourDeg?: number;
  minuteDeg?: number;
  secondDeg?: number;
  /** Extra attributes for the root <svg> element (class, aria-label, test id…). */
  svgAttrs?: string;
  /** Include the XML declaration (needed for standalone SVG data URLs). */
  standalone?: boolean;
}

const round2 = (n: number): string => String(Math.round(n * 100) / 100);

/** Point on a circle: angle measured clockwise from 12 o'clock. */
function polar(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
}

/** Five-pointed star polygon points centred at (cx, cy). */
function starPoints(cx: number, cy: number, outerR: number, innerR: number, rotationDeg = -90): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const rad = ((rotationDeg + i * 36) * Math.PI) / 180;
    pts.push(`${round2(cx + r * Math.cos(rad))},${round2(cy + r * Math.sin(rad))}`);
  }
  return pts.join(' ');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeIdPrefix(value: string): string {
  const cleaned = String(value || 'crest').replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned.length > 0 ? cleaned : 'crest';
}

function cleanText(value: string | undefined, fallback: string): string {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  return (text.length > 0 ? text : fallback).toUpperCase();
}

/**
 * Build the circular crest as a standalone SVG string.
 *
 * When clock angles are supplied the hands are drawn at those rotations
 * (used by the live React component); otherwise a static 10:10 display time
 * is drawn (used for print/PDF so documents never depend on render timing).
 */
export function buildSchoolCrestSvg(options: SchoolCrestSvgOptions): string {
  const id = sanitizeIdPrefix(options.idPrefix);
  const schoolName = cleanText(options.schoolName, CREST_DEFAULT_SCHOOL_NAME);
  const location = cleanText(options.location, CREST_DEFAULT_LOCATION);
  const motto = cleanText(options.motto, CREST_DEFAULT_MOTTO);

  const hourDeg = options.hourDeg ?? 305;
  const minuteDeg = options.minuteDeg ?? 60;
  const secondDeg = options.secondDeg ?? 180;
  const showSecondHand = options.secondDeg !== undefined;

  const C = CREST_COLORS;
  const cx = 120;
  const cy = 120;

  // ── Arc paths for the curved ring lettering ──────────────────────────────
  // The two arcs are fully separated by the gold side stars at 9 and 3
  // o'clock:
  //   • Top arc passes over the top of the ring (0°±88°), drawn left → right
  //     (clockwise, sweep-flag 1) — glyphs rise outward.
  //   • Bottom arc passes under the bottom of the ring (180°±70°), drawn
  //     right → left (counter-clockwise, sweep-flag 0) — glyph tops point
  //     toward the centre, so the text reads upright left-to-right (never
  //     inverted) and never collides with the top arc or the motto ribbon.
  // Font sizes are adapted to each text's length so both fit without clipping.
  const topStart = polar(cx, cy, 100, -88);
  const topEnd = polar(cx, cy, 100, 88);
  const topArc = `M ${round2(topStart[0])} ${round2(topStart[1])} A 100 100 0 0 1 ${round2(topEnd[0])} ${round2(topEnd[1])}`;
  const bottomStart = polar(cx, cy, 100, 250);
  const bottomEnd = polar(cx, cy, 100, 110);
  const bottomArc = `M ${round2(bottomStart[0])} ${round2(bottomStart[1])} A 100 100 0 0 0 ${round2(bottomEnd[0])} ${round2(bottomEnd[1])}`;

  // Adaptive font sizes: the top name must fit the ±88° arc (length ≈ 307
  // units) and the bottom text the 140° arc (length ≈ 244 units). Estimate
  // ~0.72em average glyph advance plus letter-spacing, then shrink if needed
  // (floors keep both legible). The bottom text is longer now that it carries
  // ", ELDORET", so its size shrinks to stay centred between the side stars
  // without touching the inner or outer gold borders.
  const topFontSize = Math.max(
    10.5,
    Math.min(15.5, 307 / Math.max(1, schoolName.length * 0.8)),
  );
  const bottomFontSize = Math.max(
    9.5,
    Math.min(15, 244 / Math.max(1, location.length * 0.8)),
  );

  // Motto ribbon text: fit inside the ribbon body (x=44–196, 152 units wide)
  // so the motto never spills past the folded ends. Same adaptive estimate
  // as the ring lettering, capped at the ribbon's design size.
  const mottoFontSize = Math.max(
    8,
    Math.min(12.5, 152 / Math.max(1, motto.length * 0.8)),
  );

  // Side stars sit on the horizontal diameter of the blue band (r = 99).
  const leftStar = starPoints(21, 120, 7.5, 3.1);
  const rightStar = starPoints(219, 120, 7.5, 3.1);
  // Gold star at the top of the shield.
  const shieldStar = starPoints(120, 52, 11, 4.6);

  // Clock dial ticks inside the shield (centre 120,116, radius 44).
  const ticks: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const a1 = polar(120, 116, 40, i * 30);
    const a2 = polar(120, 116, 44, i * 30);
    ticks.push(
      `<line x1="${round2(a1[0])}" y1="${round2(a1[1])}" x2="${round2(a2[0])}" y2="${round2(a2[1])}" stroke="${C.gold}" stroke-width="2" stroke-linecap="round"/>`,
    );
  }

  const secondHand = showSecondHand
    ? `<line x1="120" y1="116" x2="120" y2="76" stroke="${C.red}" stroke-width="1.6" stroke-linecap="round" transform="rotate(${round2(secondDeg)} 120 116)"/>`
    : '';

  const attrs = options.svgAttrs ? ` ${options.svgAttrs}` : '';
  const declaration = options.standalone ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '';

  return (
    `${declaration}<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CREST_VIEWBOX}" fill="none"${attrs}>` +
    `<defs>` +
    `<path id="${id}-top-arc" d="${topArc}"/>` +
    `<path id="${id}-bottom-arc" d="${bottomArc}"/>` +
    `</defs>` +

    // ── Outer gold trim ring + widened royal-blue band ──
    `<circle cx="120" cy="120" r="117" fill="${C.gold}"/>` +
    `<circle cx="120" cy="120" r="114" fill="${C.royalBlue}"/>` +
    `<circle cx="120" cy="120" r="114" fill="none" stroke="${C.goldBright}" stroke-width="1.6"/>` +
    `<circle cx="120" cy="120" r="84" fill="${C.gold}"/>` +
    `<circle cx="120" cy="120" r="81" fill="${C.white}"/>` +

    // ── Curved ring lettering ──
    `<text font-family="Georgia, 'Times New Roman', serif" font-size="${round2(topFontSize)}" font-weight="bold" fill="${C.white}" letter-spacing="1.2">` +
    `<textPath href="#${id}-top-arc" startOffset="50%" text-anchor="middle">${escapeXml(schoolName)}</textPath>` +
    `</text>` +
    `<text font-family="Georgia, 'Times New Roman', serif" font-size="${round2(bottomFontSize)}" font-weight="bold" fill="${C.white}" letter-spacing="1.2">` +
    `<textPath href="#${id}-bottom-arc" startOffset="50%" text-anchor="middle">${escapeXml(location)}</textPath>` +
    `</text>` +

    // ── Gold side stars flanking the school name ──
    `<polygon points="${leftStar}" fill="${C.goldBright}"/>` +
    `<polygon points="${rightStar}" fill="${C.goldBright}"/>` +

    // ── Inner green shield ──
    `<path d="M120 44 L168 66 L168 118 C168 146 148 168 120 184 C92 168 72 146 72 118 L72 66 Z" fill="${C.shieldGreen}" stroke="${C.gold}" stroke-width="3"/>` +
    `<path d="M120 52 L160 71 L160 117 C160 141 143 160 120 174 C97 160 80 141 80 117 L80 71 Z" fill="${C.shieldGreenDeep}" stroke="${C.gold}" stroke-width="1.4" opacity="0.95"/>` +

    // ── Clock dial ticks + gold star at the top of the shield ──
    `<g opacity="0.75">${ticks.join('')}</g>` +
    `<polygon points="${shieldStar}" fill="${C.goldBright}" stroke="${C.goldDeep}" stroke-width="0.8"/>` +

    // ── Gold side markers (torches) ──
    `<rect x="86" y="132" width="6" height="20" rx="2.5" fill="${C.gold}" opacity="0.95"/>` +
    `<ellipse cx="89" cy="128" rx="6" ry="8" fill="#FFB300" opacity="0.95"/>` +
    `<rect x="148" y="132" width="6" height="20" rx="2.5" fill="${C.gold}" opacity="0.95"/>` +
    `<ellipse cx="151" cy="128" rx="6" ry="8" fill="#FFB300" opacity="0.95"/>` +

    // ── Clock hands & centre pin (centre 120,116) ──
    `<line x1="120" y1="116" x2="120" y2="90" stroke="${C.white}" stroke-width="4.5" stroke-linecap="round" transform="rotate(${round2(hourDeg)} 120 116)"/>` +
    `<line x1="120" y1="116" x2="120" y2="80" stroke="#FCD34D" stroke-width="3" stroke-linecap="round" transform="rotate(${round2(minuteDeg)} 120 116)"/>` +
    secondHand +
    `<circle cx="120" cy="116" r="4" fill="#F59E0B" stroke="${C.goldDeep}" stroke-width="1"/>` +

    // ── Royal-blue motto ribbon BELOW the circular ring ──
    // The ribbon hangs under the ring's bottom gold border (ring bottom
    // y=237; ribbon top y=243) so it never covers the shield. Folded tails
    // with swallowtail notches peek out behind the body (drawn first), the
    // body carries gold trim, and the motto is centred inside it.
    `<path d="M44 251 L14 251 L22 259 L14 267 L44 267 Z" fill="${C.royalBlueDeep}" stroke="${C.gold}" stroke-width="2"/>` +
    `<path d="M196 251 L226 251 L218 259 L226 267 L196 267 Z" fill="${C.royalBlueDeep}" stroke="${C.gold}" stroke-width="2"/>` +
    `<path d="M44 243 L196 243 L196 267 L44 267 Z" fill="${C.royalBlue}" stroke="${C.gold}" stroke-width="2.4"/>` +
    `<path d="M44 251 L196 251 L196 259 L44 259 Z" fill="${C.gold}" opacity="0.18"/>` +
    `<path d="M44 243 L44 267 L52 259 Z" fill="${C.royalBlueDeep}"/>` +
    `<path d="M196 243 L196 267 L188 259 Z" fill="${C.royalBlueDeep}"/>` +
    `<text x="120" y="255" text-anchor="middle" dominant-baseline="central" fill="${C.goldBright}" font-size="${round2(mottoFontSize)}" font-family="Georgia, serif" font-weight="bold" letter-spacing="1">${escapeXml(motto)}</text>` +

    `</svg>`
  );
}

/** Rasterise the crest SVG to a PNG data URL (for jsPDF image embedding). */
export function schoolCrestPngDataUrl(
  options: Omit<SchoolCrestSvgOptions, 'standalone' | 'svgAttrs'> & { size?: number },
): string {
  const size = options.size ?? 480;
  const svg = buildSchoolCrestSvg({
    ...options,
    standalone: true,
    // Height follows the 240×282 viewBox so the ribbon below the ring is
    // never squashed or clipped in PDF embeds.
    svgAttrs: `width="${size}" height="${round2(size / CREST_ASPECT_RATIO)}"`,
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
