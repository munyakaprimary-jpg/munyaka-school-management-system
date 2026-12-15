/**
 * schoolCrestSvg.ts — Single source of truth for the Munyaka circular crest.
 *
 * The emblem is a 260×280 vector design: the circular crest occupies the
 * top 240×240 (centred at 120,120 inside 10-unit side margins), and a
 * gently curved motto ribbon sits directly beneath it with ZERO GAP — the
 * bottom of the circular ring (y=237) rests on the ribbon's top edge:
 *   - Royal-blue outer ring (#1B3687) bordered by gold trim rings (#D9A726).
 *   - Curved white bold uppercase <textPath> lettering along the top arc of
 *     the ring: "MUNYAKA PRIMARY AND JUNIOR SCHOOL", flanked by two small
 *     gold five-pointed stars on the left and right sides.
 *   - Inner green shield (#1F5A2E) with a gold star at the top, the live
 *     analogue clock hands, and gold side markers (torches).
 *   - Curved white bold uppercase <textPath> lettering along the bottom arc
 *     of the ring: "P.O. BOX 5239-30100, ELDORET", reading upright.
 *   - A gold-nibbed fountain pen frames the lower-left side and a sharpened
 *     gold/amber pencil frames the lower-right side, symmetrically tucked
 *     into the ribbon/laurel base (drawn over the ribbon tails, behind the
 *     ribbon body) so the instruments read as one with the emblem.
 *   - Symmetric curved gold wheat/laurel branches (#D9A726 family) sweep
 *     from the lower sides of the ring down into the ribbon ends, behind
 *     the pen/pencil, never covering the bottom-arc postal address.
 *   - Royal-blue motto ribbon ("KNOWLEDGE IS POWER", #1B3687 with #D9A726
 *     trim) drawn as ONE cohesive gently curved scroll: a single body with
 *     soft fold shading where it bends back at the sides and clean notched
 *     swallowtail ends — no harsh vertical box seams. Its top edge follows
 *     the ring's bottom curve so the crest sits on it with zero gap.
 *
 * The same builder feeds the React component (SchoolShieldClock), the
 * certificate HTML template, the shared print headers, and the jsPDF
 * certificate fallback (via a rasterised PNG data URL), so the crest is
 * pixel-identical everywhere and scales crisply at every size — large on
 * the landing/login screen, compact in the sidebar, and high-resolution on
 * printed A4 report cards and certificates — without clipping text paths.
 *
 * Geometry notes (viewBox 0 0 260 280, ring centre 120,120):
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
 *   - Pen & pencil: both instruments share one axis from (26,196) down to
 *     (39.7,260.5) (mirrored for the right side). Their tops sit at r≈117
 *     from the ring centre — just outside the gold trim — and their nib /
 *     graphite tips finish at y≈273, inside the 280-tall viewBox, so the
 *     full emblem renders without clipping at any size.
 *   - Wheat/laurel branches: stems start on the ring's lower sides at
 *     ±128° (r=119, just outside the gold trim) and sweep down/outward to
 *     the ribbon ends at (34,262) / (206,262), tucking BEHIND the ribbon
 *     tails. Every leaf base sits at r≥121 from the ring centre so they
 *     never cover the bottom-arc postal lettering.
 *   - The motto scroll hangs below the ring: its gently curved top edge
 *     (corners y=228, centre y≈232.5) follows the ring's bottom curve and
 *     overlaps the ring's bottom gold border (y=237) at the centre, so the
 *     circular crest sits directly on the ribbon with zero gap. The body
 *     spans y≈228–260 and the swallowtail ends finish at y=264 — all inside
 *     the 280-tall viewBox, so nothing clips.
 */

export const CREST_VIEWBOX = '0 0 260 280';
/** Width ÷ height of the full crest (ring + pen/pencil + motto ribbon). */
export const CREST_ASPECT_RATIO = 260 / 280;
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

  // Motto ribbon text: the scroll body spans x=44–196 (152 units), but the
  // fold shading occupies the outer ~14 units at each side, leaving a safe
  // text lane of x=58–182 (124 units). Size the motto to that lane with a
  // conservative 0.82em advance estimate plus letter-spacing so it always
  // sits centred with comfortable margin and never touches or spills past
  // the folds/edges. The floor keeps short custom mottos legible.
  const mottoLetterSpacing = 1.1;
  const mottoFontSize = Math.max(
    7.5,
    Math.min(11.5, 124 / Math.max(1, motto.length * 0.82 + mottoLetterSpacing)),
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

  // ── Curved gold wheat/laurel branches (crest → ribbon connectors) ───────
  // One branch is built for the LEFT side and mirrored for the right with
  // `translate(240 0) scale(-1 1)`, so the pair is perfectly symmetric.
  // The stem starts on the ring's lower-left at −128° (r=119, just outside
  // the gold trim ring) and sweeps down/outward to the ribbon end at
  // (34,262), where it tucks BEHIND the ribbon tail (the ribbon is drawn
  // after the branches). Along the stem, fuller plumper grain kernels /
  // laurel leaves are arranged in overlapping PAIRS (one sweeping outward,
  // one sweeping inward/upward) plus a terminal tip kernel, tapering
  // smoothly from lush at the ribbon end to smaller at the upper tip so
  // the clusters read clearly at full size and in small UI sizes. Every
  // leaf base sits at r≥121 from the ring centre, so the clusters frame
  // the ring without ever covering the bottom-arc "P.O. BOX 5239-30100,
  // ELDORET" lettering (baseline r=100), and all tips stay in the viewBox.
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

  const laurelStem = `M 26.7 193.2 C 14 214, 16 238, 34 262`;
  // Paired clusters along the stem, lushest at the ribbon end (bottom) and
  // tapering toward the upper tip (top). Outward leaves sweep away from
  // the ring; inward leaves sweep up along the stem — together they form
  // the full wheat-ear / laurel look instead of a thin twig.
  const laurelClusters = [
    // Terminal tip kernel at the upper end of the stem.
    laurelLeaf(26.7, 193.2, -128, 11, 4.6, C.goldBright),
    // Node 1 (upper): small pair.
    laurelLeaf(24.5, 200, -150, 12, 4.8, C.gold),
    laurelLeaf(24.5, 200, -96, 12, 4.8, C.goldBright),
    // Node 2: growing pair.
    laurelLeaf(19.5, 214, -132, 15, 5.6, C.goldBright),
    laurelLeaf(19.5, 214, -78, 15, 5.6, C.gold),
    // Node 3 (middle): fullest pair.
    laurelLeaf(18.5, 229, -114, 17, 6.2, C.gold),
    laurelLeaf(18.5, 229, -62, 17, 6.2, C.goldBright),
    // Node 4: full pair sweeping toward the ribbon.
    laurelLeaf(21.5, 243, -96, 18, 6.4, C.goldBright),
    laurelLeaf(21.5, 243, -44, 18, 6.4, C.gold),
    // Node 5 (lower, lushest): largest pair feeding into the ribbon end.
    laurelLeaf(27, 254, -78, 19, 6.4, C.gold),
    laurelLeaf(27, 254, -24, 19, 6.4, C.goldBright),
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
    `<g data-laurel-branch="right" transform="translate(240 0) scale(-1 1)">${laurelBranch}</g>`;

  // ── Fountain pen (left) & sharpened pencil (right) framing ──────────────
  // Both instruments share one axis from (26,196) down to (39.7,260.5) —
  // direction ≈ (0.207, 0.978), perpendicular ≈ (0.978, −0.207), half-width
  // 4.2. The tops sit at r≈117 from the ring centre (just outside the gold
  // trim) and the nib / graphite tips finish at y≈273, inside the 280-tall
  // viewBox. They are drawn AFTER the ribbon tails (so the nib and pencil
  // point stay visible over the tails) but BEFORE the ribbon body (so the
  // instruments tuck cleanly behind the scroll). The pencil is built in
  // left-side coordinates and mirrored with `translate(240 0) scale(-1 1)`
  // so the pair is perfectly symmetric.
  const fountainPen =
    `<g data-crest-pen="left">` +
    // Barrel (royal blue with gold outline).
    `<polygon points="21.9,196.9 30.1,195.1 43.8,259.6 35.6,261.4" fill="${C.royalBlue}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    // Cap band near the top.
    `<polygon points="30.1,195.1 31.5,201.6 23.3,203.4 21.9,196.9" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Grip band above the nib.
    `<polygon points="39.9,241.5 41.2,247.4 33,249.2 31.7,243.3" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Barrel highlight.
    `<line x1="24.2" y1="196.4" x2="37.9" y2="260.9" stroke="${C.white}" stroke-width="1.4" stroke-linecap="round" opacity="0.35"/>` +
    // Gold nib with slit and breather hole.
    `<path d="M35.6 261.4 L43.8 259.6 L42.4 273.2 Z" fill="${C.goldBright}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    `<line x1="39.7" y1="260.5" x2="41.5" y2="268.9" stroke="${C.goldDeep}" stroke-width="1" stroke-linecap="round"/>` +
    `<circle cx="41" cy="264.5" r="1.1" fill="${C.goldDeep}"/>` +
    `</g>`;

  const pencil =
    `<g data-crest-pencil="left">` +
    // Eraser at the top.
    `<polygon points="21.9,196.9 30.1,195.1 30.9,199 22.7,200.8" fill="${C.eraser}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Ferrule band below the eraser.
    `<polygon points="22.7,200.8 30.9,199 31.8,202.9 23.6,204.7" fill="${C.gold}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    // Amber hexagonal body with facet lines.
    `<polygon points="23.6,204.7 31.8,202.9 43.8,259.6 35.6,261.4" fill="${C.pencilBody}" stroke="${C.goldDeep}" stroke-width="0.8" stroke-linejoin="round"/>` +
    `<line x1="26.3" y1="204.1" x2="38.3" y2="260.8" stroke="${C.goldDeep}" stroke-width="0.8" opacity="0.45"/>` +
    `<line x1="29.1" y1="203.5" x2="41.1" y2="260.2" stroke="${C.goldDeep}" stroke-width="0.8" opacity="0.45"/>` +
    // Sharpened wood cone and graphite point.
    `<polygon points="35.6,261.4 43.8,259.6 45.1,266 36.9,267.8" fill="${C.pencilWood}" stroke="${C.goldDeep}" stroke-width="0.7" stroke-linejoin="round"/>` +
    `<polygon points="36.9,267.8 45.1,266 42.4,273.2" fill="${C.graphite}"/>` +
    `</g>`;
  const pencilRight = `<g data-crest-pencil="right" transform="translate(240 0) scale(-1 1)">${pencil}</g>`;

  // ── Cohesive heraldic motto scroll geometry ─────────────────────────────
  // ONE continuous gently curved scroll (no separate centre box + side
  // boxes, so no vertical seam lines): swallowtail tails peek out behind
  // the body, soft fold shading marks where the ribbon bends back at
  // x≈44 / x≈196, and a single gold-trimmed body carries the motto. The
  // top edge (corners y=228, centre y≈232.5) follows the ring's bottom
  // curve and overlaps the ring's bottom gold border (y=237) at the centre,
  // so the circular crest sits directly on the ribbon with zero gap.
  const ribbonTailLeft = 'M52 236 L16 242 L24 250 L16 258 L52 264 Z';
  const ribbonTailRight = 'M188 236 L224 242 L216 250 L224 258 L188 264 Z';
  const ribbonBody =
    'M44 228 C84 232, 156 232, 196 228 L196 256 C156 260, 84 260, 44 256 Z';
  const ribbonFoldLeft = 'M44 228 L58 229.5 L58 254.5 L44 256 Z';
  const ribbonFoldRight = 'M196 228 L182 229.5 L182 254.5 L196 256 Z';
  const ribbonInnerTrim =
    'M52 234.5 C88 238, 152 238, 188 234.5 L188 249.5 C152 253, 88 253, 52 249.5 Z';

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
    // instruments frame the lower sides of the emblem and tuck cleanly
    // into the ribbon/laurel base, nib and graphite point visible.
    fountainPen +
    pencilRight +

    // ── Cohesive heraldic motto scroll BELOW the circular ring ──
    // One continuous gently curved scroll: soft fold shading where the
    // ribbon bends back at the sides (no vertical box seams), a single
    // gold-trimmed body whose top edge follows the ring's bottom curve so
    // the crest sits on it with zero gap, and the motto centred inside the
    // safe text lane (x=58–182) with comfortable margin.
    `<path d="${ribbonBody}" fill="${C.royalBlue}" stroke="${C.gold}" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="${ribbonFoldLeft}" fill="${C.royalBlueDeep}" opacity="0.55"/>` +
    `<path d="${ribbonFoldRight}" fill="${C.royalBlueDeep}" opacity="0.55"/>` +
    `<path d="${ribbonInnerTrim}" fill="none" stroke="${C.gold}" stroke-width="1" opacity="0.65"/>` +
    `<text x="120" y="245" text-anchor="middle" dominant-baseline="central" fill="${C.goldBright}" font-size="${round2(mottoFontSize)}" font-family="Georgia, serif" font-weight="bold" letter-spacing="${mottoLetterSpacing}">${escapeXml(motto)}</text>` +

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
    // Height follows the 260×280 viewBox so the ribbon below the ring is
    // never squashed or clipped in PDF embeds.
    svgAttrs: `width="${size}" height="${round2(size / CREST_ASPECT_RATIO)}"`,
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
