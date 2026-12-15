import React, { useState, useEffect, useId } from 'react';
import { safeLogoUrl } from '@/utils/schoolSettings';
import { buildSchoolCrestSvg } from '@/utils/schoolCrestSvg';

interface SchoolShieldClockProps {
  className?: string;
  /** Custom uploaded school logo/crest. When valid and loadable, it replaces the default vector crest. */
  logoUrl?: string;
  /** Motto shown on the crest ribbon (default crest only). */
  motto?: string;
  /** School name curved along the top arc of the blue ring. */
  schoolName?: string;
  /** Location curved along the bottom arc of the blue ring. */
  location?: string;
  /** Accessible label for the crest. */
  label?: string;
}

export const SchoolShieldClock: React.FC<SchoolShieldClockProps> = ({
  // Default box follows the 280×300 crest aspect (ring + pen/pencil +
  // ribbon below it) so the emblem fills its box without letterboxing or
  // clipping.
  className = "w-48 aspect-[280/300]",
  logoUrl,
  motto,
  schoolName,
  location,
  label,
}) => {
  const [time, setTime] = useState(new Date());
  // Tracks whether the external crest <img> failed to load. Reset whenever
  // the URL changes so a corrected URL gets a fresh attempt.
  const [imgFailed, setImgFailed] = useState(false);
  // Unique prefix for this instance's SVG <defs> arc ids so several crests
  // (cover, sidebar, print headers) can coexist on one page without the
  // textPaths resolving to the wrong arc.
  const reactId = useId().replace(/[^A-Za-z0-9_-]/g, '');

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Purge invalid logoUrl values (empty, whitespace, "[object Object]",
  // "null", "undefined", non-image URLs) so they never block the built-in
  // crest. This guard applies ONLY to the logo — no other data is touched.
  const cleanedLogoUrl = safeLogoUrl(logoUrl);

  useEffect(() => {
    setImgFailed(false);
  }, [cleanedLogoUrl]);

  const seconds = time.getSeconds();
  const minutes = time.getMinutes();
  const hours = time.getHours() % 12;

  // Calculate rotation angles for clock hands
  const secondDeg = (seconds / 60) * 360;
  const minuteDeg = (minutes / 60) * 360 + (seconds / 60) * 6;
  const hourDeg = (hours / 12) * 360 + (minutes / 60) * 30;

  const crestLabel = label?.trim() ? label.trim() : 'Munyaka Primary and Junior School Crest with Live Clock';

  // Custom logo/crest uploaded in Settings replaces the default vector
  // crest ONLY when it is a valid image URL AND it actually loads. On any
  // load failure (404, dead host, corrupt data) we immediately fall back
  // to the built-in SVG crest with the live analogue clock — never a
  // broken-image icon.
  if (cleanedLogoUrl !== '' && !imgFailed) {
    return (
      <div className={`relative flex flex-col items-center justify-center ${className}`}>
        <img
          src={cleanedLogoUrl}
          alt={crestLabel}
          data-testid="school-logo"
          className="w-full h-full object-contain filter drop-shadow-xl"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  // Circular emblem (see schoolCrestSvg): widened royal-blue ring with gold
  // trim, curved "MUNYAKA PRIMARY AND JUNIOR SCHOOL" lettering flanked by gold
  // stars, clean green shield with gold star + live clock hands/ticks,
  // curved "P.O. BOX 5239-30100, ELDORET" along the bottom arc, a larger
  // gold-nibbed fountain pen on the left and a larger sharpened gold/amber
  // pencil on the right framing the lower sides and crossing behind the
  // ribbon, broader fuller curved gold wheat branches curving up the outer
  // sides and sweeping into the ribbon ends, and the layered royal-blue
  // motto scroll sitting directly on the ring's bottom edge with zero gap.
  // The SVG is built by the shared builder so screen and print crests match.
  const crestSvg = buildSchoolCrestSvg({
    idPrefix: `crest-${reactId}`,
    schoolName,
    location,
    motto,
    hourDeg,
    minuteDeg,
    secondDeg,
    svgAttrs: `class="w-full h-full object-contain filter drop-shadow-xl" role="img" aria-label="${crestLabel.replace(/"/g, '&quot;')}" data-testid="school-crest-clock"`,
  });

  return (
    <div className={`relative flex flex-col items-center justify-center ${className}`}>
      <div
        className="relative w-full h-full flex items-center justify-center"
        dangerouslySetInnerHTML={{ __html: crestSvg }}
      />
    </div>
  );
};
