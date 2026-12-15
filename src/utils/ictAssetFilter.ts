/**
 * Strict ICT hardware / device filtering.
 *
 * The ICT portal must only ever display and count genuine ICT
 * devices/hardware (computers, laptops, tablets, desktops, projectors,
 * printers, routers, switches, smart boards, servers, peripherals, ...).
 *
 * General store inventory (stationery, science/lab glassware, generators,
 * office paper consumables, ...) must never leak into the ICT assets list
 * or its counters — even when it shares a storage key such as
 * `munyaka_inventory`.
 *
 * Decision order (first match wins):
 *  1. Known non-ICT item names (pens, exercise books, beakers, generators,
 *     printer paper, ...) always exclude — even if the name contains a
 *     device word such as "Printer" in "Printer Paper A4 Reams".
 *  2. Explicitly non-ICT categories (Stationery, Consumables, Glassware,
 *     Science, Furniture, ...) always exclude.
 *  3. Explicit ICT categories/tags/asset tags always include.
 *  4. Known ICT device names include.
 *  5. Anything else is excluded (strict allow-list behaviour).
 */

const HARD_NON_ICT_CATEGORIES = [
  'stationery',
  'consumable',
  'consumables',
  'glassware',
  'science',
  'furniture',
  'cleaning',
  'janitorial',
  'kitchen',
  'sports',
  'textbook',
  'textbooks',
  'library',
  'office supplies',
  'office supply',
];

const ICT_CATEGORIES = [
  'ict',
  'ict hardware',
  'ict device',
  'ict devices',
  'computer',
  'computers',
  'laptop',
  'laptops',
  'tablet',
  'tablets',
  'desktop',
  'desktops',
  'chromebook',
  'chromebooks',
  'projector',
  'projectors',
  'printer',
  'printers',
  'networking',
  'network',
  'router',
  'routers',
  'switch',
  'switches',
  'server',
  'servers',
  'smart board',
  'smartboard',
  'smart tv',
  'interactive board',
  'interactive display',
  'monitor',
  'monitors',
  'peripheral',
  'peripherals',
  'hardware',
  'device',
  'devices',
  'accessory',
  'accessories',
  'audio visual',
  'av equipment',
];

/** Name fragments that are never ICT hardware, regardless of category. */
const NON_ICT_NAME_PATTERNS: RegExp[] = [
  /\bballpoint\b/i,
  /\bpen(s)?\b/i,
  /\bpencil(s)?\b/i,
  /\bexercise book(s)?\b/i,
  /\bnotebook(s)?\b/i,
  /\bbeaker(s)?\b/i,
  /\bflask(s)?\b/i,
  /\btest tube(s)?\b/i,
  /\bpetri\b/i,
  /\bgenerator\b/i,
  /\bpetrol\b/i,
  /\bdiesel\b/i,
  /\bprinter paper\b/i,
  /\bpaper ream(s)?\b/i,
  /\ba4 ream(s)?\b/i,
  /\bream(s)?\b/i,
  /\bmarker(s)?\b/i,
  /\bchalk\b/i,
  /\beraser(s)?\b/i,
  /\bruler(s)?\b/i,
  /\bstapler(s)?\b/i,
  /\bglue\b/i,
  /\bscissors\b/i,
  /\bfolder(s)?\b/i,
  /\benvelope(s)?\b/i,
  /\btextbook(s)?\b/i,
  /\bmicroscope(s)?\b/i,
  /\bbunsen\b/i,
  /\bglassware\b/i,
  /\bchemical(s)?\b/i,
  /\breagent(s)?\b/i,
  /\bfurniture\b/i,
  /\bdesk(s)?\b/i,
  /\bchair(s)?\b/i,
  /\bcleaning\b/i,
  /\bdetergent\b/i,
  /\bbroom(s)?\b/i,
  /\bmop(s)?\b/i,
];

/** "Pen drive" / flash drives are genuine ICT accessories, not pens. */
const ICT_STORAGE_NAME_PATTERNS: RegExp[] = [
  /\bpen drive\b/i,
  /\bflash drive\b/i,
  /\bthumb drive\b/i,
  /\busb drive\b/i,
];

/** Name fragments that identify genuine ICT devices/hardware. */
const ICT_NAME_PATTERNS: RegExp[] = [
  /\bchromebook(s)?\b/i,
  /\blaptop(s)?\b/i,
  /\bnotebook pc\b/i,
  /\bdesktop(s)?\b/i,
  /\bcomputer(s)?\b/i,
  /\bworkstation(s)?\b/i,
  /\btablet(s)?\b/i,
  /\bipad(s)?\b/i,
  /\bprojector(s)?\b/i,
  /\bprinter(s)?\b/i,
  /\bscanner(s)?\b/i,
  /\brouter(s)?\b/i,
  /\bswitch(es)?\b/i,
  /\bserver(s)?\b/i,
  /\bsmart ?board(s)?\b/i,
  /\bsmart tv\b/i,
  /\binteractive (board|display|panel|screen)\b/i,
  /\bmonitor(s)?\b/i,
  /\bkeyboard(s)?\b/i,
  /\bmouse\b/i,
  /\bwebcam(s)?\b/i,
  /\bheadphone(s)?\b/i,
  /\bheadset(s)?\b/i,
  /\bspeaker(s)?\b/i,
  /\bups\b/i,
  /\bbattery backup\b/i,
  /\bhard drive(s)?\b/i,
  /\bssd\b/i,
  /\bexternal drive(s)?\b/i,
  /\baccess point(s)?\b/i,
  /\bnetwork\b/i,
  /\bmodem(s)?\b/i,
  /\btablet cart\b/i,
  /\bcharging cart\b/i,
  /\bdevice\b/i,
  // Well-known device model/brand lines commonly registered as ICT assets.
  /\bprobook\b/i,
  /\belitebook\b/i,
  /\bthinkpad\b/i,
  /\bmacbook\b/i,
  /\bgalaxy tab\b/i,
  /\bsurface pro\b/i,
];

function normalize(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function itemName(item: any): string {
  return String(
    item?.name || item?.itemName || item?.item || item?.assetName || item?.deviceName || item?.model || ''
  );
}

function itemCategory(item: any): string {
  return normalize(item?.category || item?.type || item?.assetType || item?.deviceType || '');
}

function itemTags(item: any): string {
  const raw = item?.tags ?? item?.tag ?? item?.labels ?? '';
  if (Array.isArray(raw)) return raw.map((t) => normalize(t)).join(' ');
  return normalize(raw);
}

/**
 * Returns true only when the record is a genuine ICT device/hardware item.
 * Known non-ICT names and categories always win over device keywords
 * (e.g. "Printer Paper A4 Reams" is stationery, not a printer).
 */
export function isIctHardwareItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;

  const name = itemName(item);
  const category = itemCategory(item);
  const tags = itemTags(item);
  const haystack = `${name} ${category} ${tags}`.toLowerCase();

  // 1. Known non-ICT names always exclude (stationery, glassware,
  //    generators, paper, books, furniture, cleaning supplies, ...).
  //    Pen/flash drives are the one exception — they are ICT accessories.
  const isStorageDrive = ICT_STORAGE_NAME_PATTERNS.some((re) => re.test(name));
  if (!isStorageDrive && NON_ICT_NAME_PATTERNS.some((re) => re.test(name))) return false;

  // 2. Explicitly non-ICT categories always exclude.
  if (category && HARD_NON_ICT_CATEGORIES.some((c) => category === c || category.includes(c))) {
    return false;
  }

  // 3. Explicit ICT category, tag, or ICT asset tag always includes.
  const hasIctCategory = ICT_CATEGORIES.some((c) => category === c || category.includes(c));
  const hasIctTag = /\bict\b/.test(tags);
  const assetTag = normalize(item?.assetTag || item?.assetId || item?.id || '');
  const hasIctAssetTag = /^ict[-_]/.test(assetTag);
  if (hasIctCategory || hasIctTag || hasIctAssetTag) return true;

  // 4. Known ICT device names include.
  if (isStorageDrive) return true;
  if (ICT_NAME_PATTERNS.some((re) => re.test(haystack))) return true;

  // 5. Strict allow-list: anything unrecognised is not an ICT asset.
  return false;
}

/** Filter a mixed inventory list down to genuine ICT devices/hardware only. */
export function filterIctHardwareItems<T = any>(items: T[] | null | undefined): T[] {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => isIctHardwareItem(item));
}

/**
 * True only when the record's own stored status/condition explicitly
 * means operational. A record with no status/condition is NOT counted
 * as operational — missing fields never inflate the operational count
 * or the fleet percentage (strict record-derived metrics).
 */
export function isIctItemOperational(item: any): boolean {
  const status = normalize(item?.status || item?.condition || '');
  if (!status) return false;
  return (
    status.includes('active') ||
    status.includes('operational') ||
    status.includes('working') ||
    status.includes('online') ||
    status.includes('good') ||
    status.includes('excellent') ||
    status.includes('available') ||
    status.includes('in stock')
  );
}

/** True when a status/condition string means the device needs attention. */
export function isIctItemUnderMaintenance(item: any): boolean {
  const status = normalize(item?.status || item?.condition || '');
  return (
    status.includes('repair') ||
    status.includes('maintenance') ||
    status.includes('damaged') ||
    status.includes('broken') ||
    status.includes('faulty') ||
    status.includes('servicing') ||
    status.includes('under repair')
  );
}
