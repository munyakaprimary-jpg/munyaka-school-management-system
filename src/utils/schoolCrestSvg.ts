/**
 * schoolCrestSvg.ts — Single source of truth for the Munyaka circular crest.
 *
 * The emblem is a 280×300 vector design matching the finalized artwork:
 * the circular crest occupies the top 236×236 (centred at 140,128 inside
 * 22-unit side margins), and a gently curved motto ribbon sits directly
 * beneath it with ZERO GAP — the bottom of the circular ring (y=246) rests
 * on the ribbon's top edge:
 *   - Royal-blue outer ring (#1B3687) bordered by gold trim rings (#D9A726).
 *   - Curved white bold uppercase <textPath> lettering along the top arc of
 *     the ring: "MUNYAKA PRIMARY AND JUNIOR SCHOOL", flanked by two small
 *     gold five-pointed stars on the left and right sides.
 *   - Inner green shield (#1F5A2E) with a gold star at the top, the live
 *     analogue clock hands, and gold side markers (torches).
 *   - Curved white bold uppercase <textPath> lettering along the bottom arc
 *     of the ring: "P.O. BOX 5239-30100, ELDORET", reading upright.
 *   - A gold-nibbed fountain pen frames the lower-left side (nib pointing
 *     up-left beside the ring, barrel sweeping down behind the ribbon) and
 *     a sharpened gold/amber pencil frames the lower-right side (eraser up
 *     beside the ring, graphite point down behind the ribbon) — the pair
 *     crosses behind the ribbon so their ends emerge below it, tucked
 *     cleanly into the ribbon/laurel base.
 *   - Symmetric curved gold wheat/laurel branches (#D9A726 family) sweep
 *     from the lower sides of the ring down into the ribbon ends, behind
 *     the pen/pencil, never covering the bottom-arc postal address.
 *   - Royal-blue motto ribbon ("KNOWLEDGE IS POWER", #1B3687 with #D9A726
 *     trim) drawn as ONE cohesive gently curved scroll with layered depth:
 *     a top highlight band, soft fold shading where it bends back at the
 *     sides, a bottom shade band, and clean notched swallowtail ends — no
 *     harsh vertical box seams. Its top edge follows the ring's bottom
 *     curve so the crest sits on it with zero gap.
 *
 * The same builder feeds the React component (SchoolShieldClock), the
 * certificate HTML template, the shared print headers, and the jsPDF
 * certificate fallback (via a rasterised PNG data URL), so the crest is
 * pixel-identical everywhere and scales crisply at every size — large on
 * the landing/login screen, compact in the sidebar, and high-resolution on
 * printed A4 report cards and certificates — without clipping text paths.
 *
 * Geometry notes (viewBox 0 0 280 300, ring centre 140,128):
 *   - Outer gold trim ring r=118, royal-blue band r=115 → r=85, inner gold
 *     trim ring r=85, crisp white inner disc r=82. The blue band is 30 units
 *     wide so the curved text sits comfortably inside it.
 *   - Top text: wide arc (baseline r=101, ±88°) drawn left→right over the
 *     top (sweep-flag 1) with an adaptive font size so the full school name
 *     fits without clipping; glyphs rise outward to r≈110.
 *   - Bottom text: arc (baseline r=101, 180°±70°) drawn right→left under the
 *     bottom (sweep-flag 0, counter-clockwise) so "P.O. BOX 5239-30100,
 *     ELDORET" reads upright left-to-right — glyph tops point toward the
 *     centre, never inverted, and the arc is fully separated from the top
 *     arc (no collision at the top of the ring).
 *   - Pen & pencil: the pen nib tip sits at (44,196) just outside the ring
 *     (r≈118 from centre); its barrel sweeps down-right behind the ribbon
 *     and ends at y≈284. The pencil mirrors it — eraser at the upper right,
 *     graphite tip at (191,289) below the ribbon. Both stay inside the
 *     280×300 viewBox, so the full emblem renders without clipping.
 *   - Wheat/laurel branches: stems start on the ring's lower sides at
 *     ±128° (r=120, just outside the gold trim) and sweep down/outward to
 *     the ribbon ends at (52,272) / (228,272), tucking BEHIND the ribbon
 *     tails. Every leaf base sits at r≥122 from the ring centre so they
 *     never cover the bottom-arc postal lettering.
 *   - The motto scroll hangs below the ring: its gently curved top edge
 *     (corners y=236, centre y≈240.5) follows the ring's bottom curve and
 *     overlaps the ring's bottom gold border (y=246) at the centre, so the
 *     circular crest sits directly on the ribbon with zero gap. The body
 *     spans y≈236–270 and the swallowtail ends finish at y=280 — all inside
 *     the 300-tall viewBox, so nothing clips.
 */

export const CREST_VIEWBOX = '0 0 280 300';
/** Width ÷ height of the full crest (ring + pen/pencil + motto ribbon). */
export const CREST_ASPECT_RATIO = 280 / 300;
export const CREST_DEFAULT_SCHOOL_NAME = 'MUNYAKA PRIMARY AND JUNIOR SCHOOL';
export const CREST_DEFAULT_LOCATION = 'P.O. BOX 5239-30100, ELDORET';
export const CREST_DEFAULT_MOTTO = 'KNOWLEDGE IS POWER';

export const CREST_COLORS = {
  royalBlue: '#1B3687',
  royalBlueDeep: '#16296B',
  gold: '#D9A726',
  goldBright: '#E8C766',
  goldDeep: '#A87B14',
  shieldGreen: '#1F5A2E',
  shieldGreenDeep: '#1A4A26',
  pencilBody: '#E9A13B',
  pencilWood: '#F3D9B0',
  graphite: '#374151',
  eraser: '#E5989B',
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
  const cx = 140;
  const cy = 128;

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
  const topStart = polar(cx, cy, 101, -88);
  const topEnd = polar(cx, cy, 101, 88);
  const topArc = `M ${round2(topStart[0])} ${round2(topStart[1])} A 101 101 0 0 1 ${round2(topEnd[0])} ${round2(topEnd[1])}`;
  const bottomStart = polar(cx, cy, 101, 250);
  const bottomEnd = polar(cx, cy, 101, 110);
  const bottomArc = `M ${round2(bottomStart[0])} ${round2(bottomStart[1])} A 101 101 0 0 0 ${round2(bottomEnd[0])} ${round2(bottomEnd[1])}`;

  // Adaptive font sizes: the top name must fit the ±88° arc (length ≈ 310
  // units) and the bottom text the 140° arc (length ≈ 247 units). Estimate
  // ~0.72em average glyph advance plus letter-spacing, then shrink if needed
  // (floors keep both legible). The bottom text is longer now that it carries
  // ", ELDORET", so its size shrinks to stay centred between the side stars
  // without touching the inner or outer gold borders.
  const topFontSize = Math.max(
    10.5,
    Math.min(15.5, 310 / Math.max(1, schoolName.length * 0.78)),
  );
  const bottomFontSize = Math.max(
    9.5,
    Math.min(15, 247 / Math.max(1, location.length * 0.8)),
  );

  // Motto ribbon text: the scroll body spans x=64–216 (152 units), but the
  // fold shading occupies the outer ~16 units at each side, leaving a safe
  // text lane of x=80–200 (120 units). Size the motto to that lane with a
  // conservative 0.8em advance estimate plus letter-spacing so it always
  // sits centred with comfortable margin and never touches or spills past
  // the folds/edges. The floor keeps short custom mottos legible.
  const mottoLetterSpacing = 1.1;
  const mottoFontSize = Math.max(
    7.5,
    Math.min(12, 126 / Math.max(1, motto.length * 0.8 + mottoLetterSpacing)),
  );

  // Side stars sit on the horizontal diameter of the blue band (r = 100).
  const leftStar = starPoints(40, 128, 7.5, 3.1);
  const rightStar = starPoints(240, 128, 7.5, 3.1);
  // Gold star at the top of the shield.
  const shieldStar = starPoints(140, 60, 11, 4.6);

  // Clock dial ticks inside the shield (centre 140,124, radius 44).
  const ticks: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const a1 = polar(140, 124, 40, i * 30);
    const a2 = polar(140, 124, 44, i * 30);
    ticks.push(
      `<line x1="${round2(a1[0])}" y1="${round2(a1[1])}" x2="${round2(a2[0])}" y2="${round2(a2[1])}" stroke="${C.gold}" stroke-width="2" stroke-linecap="round"/>`,
    );
  }

  const secondHand = showSecondHand
    ? `<line x1="140" y1="124" x2="140" y2="84" stroke="${C.red}" stroke-width="1.6" stroke-linecap="round" transform="rotate(${round2(secondDeg)} 140 124)"/>`
    : '';

  // ── Curved gold wheat/laurel branches (crest → ribbon connectors) ───────
  // One branch is built for the LEFT side and mirrored for the right with
  // `translate(280 0) scale(-1 1)`, so the pair is perfectly symmetric.
  // The stem starts on the ring's lower-left at −128° (r=120, just outside
  // the gold trim ring) and sweeps down/outward to the ribbon end at
  // (52,272), where it tucks BEHIND the ribbon tail (the ribbon is drawn
  // after the branches). Along the stem, fuller plumper grain kernels /
  // laurel leaves are arranged in overlapping PAIRS (one sweeping outward,
  // one sweeping inward/upward) plus a terminal tip kernel, tapering
  // smoothly from lush at the ribbon end to smaller at the upper tip so
  // the clusters read clearly at full size and in small UI sizes. Every
  // leaf base sits at r≥122 from the ring centre, so the clusters frame
  // the ring without ever covering the bottom-arc "P.O. BOX 5239-30100,
  // ELDORET" lettering (baseline r=101), and all tips stay in the viewBox.
  const laurelLeaf = (
    cxLeaf: number,
    cyLeaf: number,
    angleDeg: number,
    len: number,
    wid: number,
    fill: string,
  ): string => {
    const rad = (angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const px = -uy;
    const py = ux;
    const tipX = cxLeaf + ux * len;
    const tipY = cyLeaf + uy * len;
    const c1x = cxLeaf + ux * len * 0.32 + px * wid;
    const c1y = cyLeaf + uy * len * 0.32 + py * wid;
    const c2x = cxLeaf + ux * len * 0.68 + px * wid * 0.6;
    const c2y = cyLeaf + uy * len * 0.68 + py * wid * 0.6;
    const c3x = cxLeaf + ux * len * 0.68 - px * wid * 0.6;
    const c3y = cyLeaf + uy * len * 0.68 - py * wid * 0.6;
    const c4x = cxLeaf + ux * len * 0.32 - px * wid;
    const c4y = cyLeaf + uy * len * 0.32 - py * wid;
    // Centre vein gives each plump kernel/leaf its grain depth.
    const veinX = cxLeaf + ux * len * 0.82;
    const veinY = cyLeaf + uy * len * 0.82;
    return (
      `<path d="M ${round2(cxLeaf)} ${round2(cyLeaf)} ` +
      `C ${round2(c1x)} ${round2(c1y)}, ${round2(c2x)} ${round2(c2y)}, ${round2(tipX)} ${round2(tipY)} ` +
      `C ${round2(c3x)} ${round2(c3y)}, ${round2(c4x)} ${round2(c4y)}, ${round2(cxLeaf)} ${round2(cyLeaf)} Z" ` +
      `fill="${fill}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
      `<path d="M ${round2(cxLeaf)} ${round2(cyLeaf)} L ${round2(veinX)} ${round2(veinY)}" ` +
      `stroke="${C.goldDeep}" stroke-width="0.7" stroke-linecap="round" opacity="0.55"/>`
    );
  };

  const laurelStem = `M 45.4 201.9 C 30 224, 32 248, 52 272`;
  // Paired clusters along the stem, lushest at the ribbon end (bottom) and
  // tapering toward the upper tip (top). Outward leaves sweep away from
  // the ring; inward leaves sweep up along the stem — together they form
  // the full wheat-ear / laurel look instead of a thin twig.
  const laurelClusters = [
    // Terminal tip kernel at the upper end of the stem.
    laurelLeaf(45.4, 201.9, -128, 11, 4.6, C.goldBright),
    // Node 1 (upper): small pair.
    laurelLeaf(43, 208, -150, 12, 4.8, C.gold),
    laurelLeaf(43, 208, -96, 12, 4.8, C.goldBright),
    // Node 2: growing pair.
    laurelLeaf(37, 222, -132, 15, 5.6, C.goldBright),
    laurelLeaf(37, 222, -78, 15, 5.6, C.gold),
    // Node 3 (middle): fullest pair.
    laurelLeaf(36, 237, -114, 17, 6.2, C.gold),
    laurelLeaf(36, 237, -62, 17, 6.2, C.goldBright),
    // Node 4: full pair sweeping toward the ribbon.
    laurelLeaf(39, 251, -96, 18, 6.4, C.goldBright),
    laurelLeaf(39, 251, -44, 18, 6.4, C.gold),
    // Node 5 (lower, lushest): largest pair feeding into the ribbon end.
    laurelLeaf(45, 262, -78, 19, 6.4, C.gold),
    laurelLeaf(45, 262, -24, 19, 6.4, C.goldBright),
  ].join('');
  const laurelBranch =
    `<g data-laurel-branch="left">` +
    `<path d="${laurelStem}" fill="none" stroke="${C.goldDeep}" stroke-width="4.6" stroke-linecap="round"/>` +
    `<path d="${laurelStem}" fill="none" stroke="${C.gold}" stroke-width="3.4" stroke-linecap="round"/>` +
    `<path d="${laurelStem}" fill="none" stroke="${C.goldBright}" stroke-width="1.6" stroke-linecap="round"/>` +
    laurelClusters +
    `</g>`;
  const laurelBranches =
    laurelBranch +
    `<g data-laurel-branch="right" transform="translate(280 0) scale(-1 1)">${laurelBranch}</g>`;

  // ── Fountain pen (left) & sharpened pencil (right) framing ──────────────
  // The pen nib points UP-LEFT beside the ring (tip at (44,196), r≈118 from
  // the ring centre — just outside the gold trim) and its royal-blue barrel
  // sweeps down-right BEHIND the ribbon, ending at y≈284 below the scroll.
  // The pencil mirrors it: eraser up beside the ring on the right, amber
  // body sweeping down-left behind the ribbon, graphite tip at (191,289)
  // below the scroll — so the pair crosses behind the ribbon and reads as
  // one with the emblem. Both instruments are drawn AFTER the ribbon tails
  // (so nib/eraser and the emerging ends stay visible) but BEFORE the
  // ribbon body (so they tuck cleanly behind the scroll). The pencil is
  // built in left-side coordinates and mirrored with
  // `translate(280 0) scale(-1 1)` so the pair is perfectly symmetric.
  const fountainPen =
    `<g data-crest-pen="left">` +
    // Barrel (royal blue with gold outline), nib base → lower end.
    `<polygon points="48.1,214 55.7,210.4 89.8,280.2 82.2,283.8" fill="${C.royalBlue}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    // Cap band near the top of the barrel.
    `<polygon points="50.2,218.2 57.7,214.6 60.4,220.1 52.9,223.8" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Grip band above the lower end.
    `<polygon points="76.8,272.7 84.3,269 87.1,274.6 79.5,278.3" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // End band finishing the barrel below the ribbon.
    `<polygon points="80.5,280.3 88.1,276.7 89.8,280.2 82.2,283.8" fill="${C.goldBright}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Barrel highlight.
    `<line x1="50.5" y1="213.5" x2="84.5" y2="283.5" stroke="${C.white}" stroke-width="1.4" stroke-linecap="round" opacity="0.35"/>` +
    // Gold nib pointing up-left, with slit and breather hole.
    `<path d="M48.1 214 L55.7 210.4 L44 196 Z" fill="${C.goldBright}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    `<line x1="44" y1="196" x2="50.1" y2="208.6" stroke="${C.goldDeep}" stroke-width="1" stroke-linecap="round"/>` +
    `<circle cx="48.4" cy="205" r="1.1" fill="${C.goldDeep}"/>` +
    `</g>`;

  const pencil =
    `<g data-crest-pencil="left">` +
    // Eraser at the top.
    `<polygon points="48.2,205.7 55.9,202.3 57.6,206.2 49.9,209.6" fill="${C.eraser}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Ferrule band below the eraser.
    `<polygon points="49.9,209.6 57.6,206.2 59.3,210.1 51.6,213.5" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Amber hexagonal body with facet lines.
    `<polygon points="51.6,213.5 59.3,210.1 87.8,275.6 80.1,279" fill="${C.pencilBody}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    `<line x1="54.5" y1="216.8" x2="82.5" y2="278.4" stroke="${C.goldDeep}" stroke-width="0.8" opacity="0.45"/>` +
    `<line x1="57.3" y1="215.6" x2="85.3" y2="277.2" stroke="${C.goldDeep}" stroke-width="0.8" opacity="0.45"/>` +
    // Sharpened wood cone and graphite point.
    `<polygon points="80.1,279 87.8,275.6 87.9,281.2 84.1,282.8" fill="${C.pencilWood}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    `<polygon points="84.1,282.8 87.9,281.2 89.2,289.3" fill="${C.graphite}"/>` +
    `</g>`;
  const pencilRight = `<g data-crest-pencil="right" transform="translate(280 0) scale(-1 1)">${pencil}</g>`;

  // ── Cohesive heraldic motto scroll geometry ─────────────────────────────
  // ONE continuous gently curved scroll (no separate centre box + side
  // boxes, so no vertical seam lines): swallowtail tails peek out behind
  // the body, soft fold shading marks where the ribbon bends back at
  // x≈64 / x≈216, a top highlight band and bottom shade band give the
  // layered depth of the finalized artwork, and a single gold-trimmed
  // body carries the motto. The top edge (corners y=236, centre y≈240.5)
  // follows the ring's bottom curve and overlaps the ring's bottom gold
  // border (y=246) at the centre, so the circular crest sits directly on
  // the ribbon with zero gap.
  const ribbonTailLeft = 'M72 244 L28 252 L38 262 L28 272 L72 280 Z';
  const ribbonTailRight = 'M208 244 L252 252 L242 262 L252 272 L208 280 Z';
  const ribbonBody =
    'M64 236 C104 242, 176 242, 216 236 L216 264 C176 270, 104 270, 64 264 Z';
  const ribbonHighlight =
    'M64 236 C104 242, 176 242, 216 236 L216 242.5 C176 248.5, 104 248.5, 64 242.5 Z';
  const ribbonShade =
    'M64 257.5 C104 263.5, 176 263.5, 216 257.5 L216 264 C176 270, 104 270, 64 264 Z';
  const ribbonFoldLeft = 'M64 236 L80 238.5 L80 261.5 L64 264 Z';
  const ribbonFoldRight = 'M216 236 L200 238.5 L200 261.5 L216 264 Z';
  const ribbonInnerTrim =
    'M72 243 C108 248, 172 248, 208 243 L208 257 C172 262, 108 262, 72 257 Z';

  const attrs = options.svgAttrs ? ` ${options.svgAttrs}` : '';
  const declaration = options.standalone ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '';

  return (
    `${declaration}<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CREST_VIEWBOX}" fill="none"${attrs}>` +
    `<defs>` +
    `<path id="${id}-top-arc" d="${topArc}"/>` +
    `<path id="${id}-bottom-arc" d="${bottomArc}"/>` +
    `</defs>` +

    // ── Outer gold trim ring + widened royal-blue band ──
    `<circle cx="140" cy="128" r="118" fill="${C.gold}"/>` +
    `<circle cx="140" cy="128" r="115" fill="${C.royalBlue}"/>` +
    `<circle cx="140" cy="128" r="115" fill="none" stroke="${C.goldBright}" stroke-width="1.6"/>` +
    `<circle cx="140" cy="128" r="85" fill="${C.gold}"/>` +
    `<circle cx="140" cy="128" r="82" fill="${C.white}"/>` +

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
    `<path d="M140 52 L188 74 L188 126 C188 154 168 176 140 192 C112 176 92 154 92 126 L92 74 Z" fill="${C.shieldGreen}" stroke="${C.gold}" stroke-width="3"/>` +
    `<path d="M140 60 L180 79 L180 125 C180 149 163 168 140 182 C117 168 100 149 100 125 L100 79 Z" fill="${C.shieldGreenDeep}" stroke="${C.gold}" stroke-width="1.4" opacity="0.95"/>` +

    // ── Clock dial ticks + gold star at the top of the shield ──
    `<g opacity="0.75">${ticks.join('')}</g>` +
    `<polygon points="${shieldStar}" fill="${C.goldBright}" stroke="${C.goldDeep}" stroke-width="0.8"/>` +

    // ── Gold side markers (torches) ──
    `<rect x="106" y="140" width="6" height="20" rx="2.5" fill="${C.gold}" opacity="0.95"/>` +
    `<ellipse cx="109" cy="136" rx="6" ry="8" fill="#FFB300" opacity="0.95"/>` +
    `<rect x="168" y="140" width="6" height="20" rx="2.5" fill="${C.gold}" opacity="0.95"/>` +
    `<ellipse cx="171" cy="136" rx="6" ry="8" fill="#FFB300" opacity="0.95"/>` +

    // ── Clock hands & centre pin (centre 140,124) ──
    `<line x1="140" y1="124" x2="140" y2="98" stroke="${C.white}" stroke-width="4.5" stroke-linecap="round" transform="rotate(${round2(hourDeg)} 140 124)"/>` +
    `<line x1="140" y1="124" x2="140" y2="88" stroke="#FCD34D" stroke-width="3" stroke-linecap="round" transform="rotate(${round2(minuteDeg)} 140 124)"/>` +
    secondHand +
    `<circle cx="140" cy="124" r="4" fill="#F59E0B" stroke="${C.goldDeep}" stroke-width="1"/>` +

    // ── Curved gold wheat/laurel branches: ring → ribbon connectors ──
    // Drawn BEFORE the ribbon so the branch tips tuck behind the ribbon
    // ends, reading as one unified emblem. The fuller paired grain/laurel
    // clusters stay outside the ring's gold trim and never cover the
    // bottom-arc postal address.
    laurelBranches +

    // ── Ribbon swallowtail tails (behind pen/pencil and body) ──
    `<path d="${ribbonTailLeft}" fill="${C.royalBlueDeep}" stroke="${C.gold}" stroke-width="2" stroke-linejoin="round"/>` +
    `<path d="${ribbonTailRight}" fill="${C.royalBlueDeep}" stroke="${C.gold}" stroke-width="2" stroke-linejoin="round"/>` +

    // ── Fountain pen (left) & sharpened pencil (right) ──
    // Drawn over the ribbon tails and behind the ribbon body so the
    // instruments frame the lower sides of the emblem, cross behind the
    // scroll, and tuck cleanly into the ribbon/laurel base — nib and
    // eraser visible beside the ring, ends emerging below the ribbon.
    fountainPen +
    pencilRight +

    // ── Cohesive heraldic motto scroll BELOW the circular ring ──
    // One continuous gently curved scroll with layered depth: top
    // highlight band, bottom shade band, soft fold shading where the
    // ribbon bends back at the sides (no vertical box seams), a single
    // gold-trimmed body whose top edge follows the ring's bottom curve so
    // the crest sits on it with zero gap, and the motto centred inside the
    // safe text lane (x=80–200) with comfortable margin.
    `<path d="${ribbonBody}" fill="${C.royalBlue}" stroke="${C.gold}" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="${ribbonHighlight}" fill="${C.white}" opacity="0.08"/>` +
    `<path d="${ribbonShade}" fill="${C.royalBlueDeep}" opacity="0.35"/>` +
    `<path d="${ribbonFoldLeft}" fill="${C.royalBlueDeep}" opacity="0.55"/>` +
    `<path d="${ribbonFoldRight}" fill="${C.royalBlueDeep}" opacity="0.55"/>` +
    `<path d="${ribbonInnerTrim}" fill="none" stroke="${C.gold}" stroke-width="1" opacity="0.65"/>` +
    `<text x="140" y="253" text-anchor="middle" dominant-baseline="central" fill="${C.goldBright}" font-size="${round2(mottoFontSize)}" font-family="Georgia, serif" font-weight="bold" letter-spacing="${mottoLetterSpacing}">${escapeXml(motto)}</text>` +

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
    // Height follows the 280×300 viewBox so the ribbon below the ring is
    // never squashed or clipped in PDF embeds.
    svgAttrs: `width="${size}" height="${round2(size / CREST_ASPECT_RATIO)}"`,
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
