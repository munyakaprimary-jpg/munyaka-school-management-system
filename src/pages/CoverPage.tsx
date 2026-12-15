import React from 'react';
import { Button } from '@/components/ui/button';
import { ArrowRight, BookOpen, GraduationCap, Wifi, Wallet } from 'lucide-react';
import { SchoolShieldClock } from '@/components/SchoolShieldClock';
import { useSchool } from '@/context/SchoolContext';
import { useLiveSchoolSettings } from '@/utils/schoolSettings';
import { usePublicBrandingHydration } from '@/services/publicBrandingSync';

// ── Feature Tag ────────────────────────────────────────────────────────────────
interface FeatureTagProps {
  icon: React.ReactNode;
  label: string;
}

const FeatureTag: React.FC<FeatureTagProps> = ({ icon, label }) => (
  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/15 backdrop-blur-sm border border-white/20 text-xs font-bold text-white/90 shadow-sm hover:bg-white/25 hover:border-white/30 transition-all">
    <span className="text-amber-300">{icon}</span>
    <span>{label}</span>
  </div>
);

// ── Main Cover Page Component ───────────────────────────────────────────────
interface CoverPageProps {
  onEnter: () => void;
}

const CoverPage: React.FC<CoverPageProps> = ({ onEnter }) => {
  const { data } = useSchool();
  // Public read hydration: fetch the latest institutional branding from
  // Firestore on mount (when online) and keep it live via subscriptions,
  // so a Settings save on another device appears here before login.
  // localStorage remains the instant offline fallback.
  usePublicBrandingHydration();
  // Live institutional profile from Settings (shared context + localStorage).
  // Updates immediately on Settings save / cloud pull — no reload needed.
  const liveSettings = useLiveSchoolSettings(data?.settings);
  const schoolName = liveSettings.schoolName;
  const yearEstablished = liveSettings.yearEstablished;
  const motto = liveSettings.motto;
  const logoUrl = liveSettings.logoUrl;
  const footerContacts = [
    liveSettings.address,
    liveSettings.phone ? `Tel: ${liveSettings.phone}` : '',
    liveSettings.email,
    liveSettings.emailDomain,
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join('  ·  ');

  return (
    <div className="min-h-screen relative flex flex-col items-center justify-center p-4 overflow-hidden">

      {/* ── Rich brand gradient background ─────────────────────────────── */}
      <div className="absolute inset-0 bg-gradient-to-br from-blue-950 via-indigo-950 to-emerald-950" />

      {/* ── Ambient mesh glow blobs ────────────────────────────────────── */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {/* Primary blue glow — top left */}
        <div className="absolute -top-32 -left-32 w-[500px] h-[500px] rounded-full bg-blue-500/20 blur-3xl" />
        {/* Secondary indigo glow — center right */}
        <div className="absolute top-1/4 -right-40 w-[600px] h-[600px] rounded-full bg-indigo-500/15 blur-3xl" />
        {/* Emerald accent — bottom */}
        <div className="absolute -bottom-40 left-1/3 w-[500px] h-[500px] rounded-full bg-emerald-500/15 blur-3xl" />
        {/* Amber glow — top right corner */}
        <div className="absolute -top-20 right-1/4 w-[300px] h-[300px] rounded-full bg-amber-500/10 blur-3xl" />
        {/* Deep center bloom */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] rounded-full bg-indigo-600/10 blur-[120px]" />
      </div>

      {/* ── Subtle mesh grid overlay ───────────────────────────────────── */}
      <div
        className="absolute inset-0 opacity-[0.06] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(#ffffff 1px, transparent 1px), linear-gradient(90deg, #ffffff 1px, transparent 1px)`,
          backgroundSize: '48px 48px',
        }}
      />

      {/* ── Main Glassmorphism Card ──────────────────────────────────── */}
      <div className="relative w-full max-w-lg animate-in fade-in zoom-in-95 duration-700">
        <div className="bg-white/10 backdrop-blur-xl border border-white/20 rounded-3xl shadow-2xl shadow-black/20 overflow-hidden">

          {/* ── Vibrant top gradient border ───────────────────────────── */}
          <div className="relative h-1.5">
            <div className="absolute inset-0 bg-gradient-to-r from-blue-600 via-indigo-500 to-emerald-500" />
            {/* Gloss highlight */}
            <div className="absolute inset-0 bg-gradient-to-b from-white/20 to-transparent" />
          </div>

          <div className="px-6 py-10 md:px-10 md:py-12 flex flex-col items-center text-center space-y-7">

            {/* ── School Crest ────────────────────────────────────────── */}
            <div className="flex flex-col items-center gap-5">
              {/* Glow behind crest */}
              <div className="absolute w-52 h-52 rounded-full bg-amber-400/20 blur-3xl pointer-events-none" />

              <div className="relative">
                <SchoolShieldClock
                  className="w-44 aspect-[260/280] md:w-56 drop-shadow-2xl"
                  logoUrl={logoUrl}
                  motto={motto}
                  schoolName={schoolName}
                  label={`${schoolName} Crest`}
                />
              </div>

              {/* ── School Name ──────────────────────────────────────── */}
              <h1 className="text-2xl md:text-[1.75rem] font-black tracking-tight text-white leading-tight">
                {schoolName}
              </h1>

              {/* ── EST. {yearEstablished} Badge ─────────────────────── */}
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/10 border border-white/15 backdrop-blur-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                <span className="text-[11px] font-black tracking-[0.2em] text-white/70 uppercase">
                  Est. {yearEstablished}
                </span>
              </div>
            </div>

            {/* ── Motto Pill Badge ─────────────────────────────────────── */}
            <div className="relative inline-flex items-center gap-2 px-5 py-2 rounded-full bg-white/10 backdrop-blur-sm border border-white/20 shadow-lg shadow-emerald-500/10">
              {/* Subtle inner glow */}
              <div className="absolute inset-0 rounded-full bg-gradient-to-r from-emerald-500/5 to-blue-500/5" />
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              <span className="text-sm font-bold italic tracking-wide text-white relative z-10">
                "{motto}"
              </span>
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            </div>

            {/* ── Portal Badge ────────────────────────────────────────── */}
            <div className="space-y-1">
              <p className="text-[10px] font-black uppercase tracking-[0.25em] text-white/40">
                Official Portal
              </p>
              <p className="text-sm md:text-base font-bold text-white/80">
                School Management &amp; Learning Portal
              </p>
            </div>

            {/* ── Feature Tags ────────────────────────────────────────── */}
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <FeatureTag icon={<BookOpen size={12} />} label="Academics" />
              <FeatureTag icon={<GraduationCap size={12} />} label="Students" />
              <FeatureTag icon={<Wallet size={12} />} label="Fees" />
              <FeatureTag icon={<Wifi size={12} />} label="LAN Offline" />
            </div>

            {/* ── Primary CTA Button ──────────────────────────────────── */}
            <div className="w-full space-y-3 pt-2">
              <Button
                onClick={onEnter}
                className="w-full h-13 md:h-14 rounded-2xl shadow-2xl shadow-blue-600/40 hover:shadow-2xl hover:shadow-emerald-500/40 bg-gradient-to-r from-blue-600 to-emerald-600 hover:from-blue-500 hover:to-emerald-500 text-white font-bold text-base transition-all duration-300 hover:scale-[1.02] active:scale-[0.98] group"
              >
                <span>Proceed to Portal Sign In</span>
                <ArrowRight
                  size={18}
                  className="ml-2 transition-transform group-hover:translate-x-1"
                />
              </Button>
              <p className="text-[10px] text-white/40 font-medium text-center tracking-wide whitespace-normal px-2">
                For Staff, Teachers, Administrators, Parents &amp; Learners
              </p>
            </div>
          </div>

          {/* ── Bottom gradient accent ─────────────────────────────────── */}
          <div className="relative h-1">
            <div className="absolute inset-0 bg-gradient-to-r from-amber-400 via-emerald-500 to-blue-600 opacity-70" />
          </div>
        </div>

        {/* ── Footer — bound to Settings contact/domain details ──────── */}
        {footerContacts && (
          <p className="text-center text-[10px] text-white/30 font-medium mt-6 tracking-wide">
            {footerContacts}
          </p>
        )}
      </div>
    </div>
  );
};

export default CoverPage;