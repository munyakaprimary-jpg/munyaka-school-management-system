import React, { useState } from 'react';
import { KeyRound, ShieldCheck, CheckCircle2, AlertCircle, Sparkles, Building2, HelpCircle } from 'lucide-react';
import { activateLicense, devBypass } from '../services/licenseService';
import { showSuccess, showError } from '../utils/toast';

interface AppUnlockProps {
  onSuccess: () => void;
}

export function AppUnlock({ onSuccess }: AppUnlockProps) {
  const [key, setKey] = useState('');
  const [isActivating, setIsActivating] = useState(false);
  const [error, setError] = useState('');

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedKey = String(key || '').trim();
    if (!trimmedKey) {
      setError('Please enter your license activation key.');
      return;
    }
    setIsActivating(true);
    setError('');
    
    // Simulate short network / verification delay for UX feedback
    await new Promise(r => setTimeout(r, 600));

    try {
      const license = activateLicense(trimmedKey);
      if (!license) {
        setError(`Invalid activation key "${trimmedKey}". Expected format: MUNYAKA-2026-XXXX-XXXX-XXXX-XXXX or custom keys like MUNYAKASNBF3064.`);
        setIsActivating(false);
        return;
      }
      
      // Clear persistent lock flags immediately upon successful activation
      localStorage.removeItem('munyaka_global_app_lock');
      localStorage.removeItem('munyaka_teacher_apps_lock_persistent');
      localStorage.removeItem('isTeacherAppLocked');
      
      showSuccess(`License activated successfully! Valid until ${new Date(license.expiresAt).toLocaleDateString()}`);
      onSuccess();
    } catch (err: any) {
      const msg = err?.message || 'Invalid or unrecognized activation key.';
      setError(msg);
      showError('Activation failed');
    }
    setIsActivating(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-4 animate-in fade-in duration-300">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden text-slate-100 flex flex-col">
        {/* Header */}
        <div className="bg-gradient-to-r from-indigo-900/50 via-slate-900 to-slate-900 p-6 border-b border-slate-800/80 flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0 shadow-inner">
            <KeyRound size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400 bg-indigo-950/80 px-2 py-0.5 rounded-full border border-indigo-800/50">
                School License Gate
              </span>
            </div>
            <h2 className="text-xl font-bold text-white mt-1">Activate School Portal</h2>
          </div>
        </div>

        {/* Body */}
        <form onSubmit={handleActivate} className="p-6 space-y-5">
          <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-slate-800/50 border border-slate-700/50 text-xs text-slate-300">
            <Building2 size={20} className="text-indigo-400 shrink-0" />
            <div>
              <p className="font-semibold text-slate-200">Munyaka Primary &amp; Secondary School Suite</p>
              <p className="text-slate-400 mt-0.5">Enter your M-PESA or institutional activation key to unlock full management access.</p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
              <span>Activation Key</span>
              <span className="text-[10px] text-slate-500 font-mono">Format: MUNYAKA-2026-XXXX...</span>
            </label>
            <div className="relative">
              <input
                type="text"
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  if (error) setError('');
                }}
                placeholder="e.g. MUNYAKASNBF3064 or MUNYAKA-2026-..."
                className={`w-full bg-slate-950 border rounded-2xl px-4 py-3.5 text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:ring-2 transition-all shadow-inner ${
                  error 
                    ? 'border-rose-500 focus:ring-rose-500/20' 
                    : 'border-slate-800 focus:border-indigo-500 focus:ring-indigo-500/20'
                }`}
                autoFocus
              />
            </div>
            {error && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-950/40 border border-rose-800/60 text-rose-300 text-xs animate-in slide-in-from-top-1 duration-200">
                <AlertCircle size={16} className="shrink-0 mt-0.5 text-rose-400" />
                <span className="leading-relaxed">{error}</span>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={isActivating}
            className="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white rounded-2xl font-bold transition flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/20 text-sm disabled:opacity-60 cursor-pointer"
          >
            {isActivating ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>Verifying &amp; Activating...</span>
              </>
            ) : (
              <>
                <ShieldCheck size={18} />
                <span>Activate License</span>
              </>
            )}
          </button>

          {/* Developer bypass & Jamlyan analytics exemption */}
          <div className="pt-2 border-t border-slate-800/60 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => {
                devBypass();
                localStorage.removeItem('munyaka_global_app_lock');
                localStorage.removeItem('munyaka_teacher_apps_lock_persistent');
                localStorage.removeItem('isTeacherAppLocked');
                showSuccess('App forcefully unlocked via dev bypass!');
                onSuccess();
                window.location.reload();
              }}
              className="w-full py-2.5 px-4 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 rounded-xl font-bold transition flex items-center justify-center gap-2 shadow-sm text-xs"
            >
              <CheckCircle2 size={16} /> Skip / Force Activate (dev)
            </button>
            <a
              href="#/jamlyan-analytics"
              className="text-xs font-bold text-indigo-400 hover:text-indigo-300 underline underline-offset-2 transition-colors"
            >
              Exempt Portal / Jamlyan Analytics
            </a>
          </div>
        </form>

        {/* Footer info */}
        <div className="px-6 py-4 bg-slate-950/60 border-t border-slate-800/60 flex items-center justify-between text-[11px] text-slate-500">
          <span>Secure AES-256 License Validation</span>
          <span className="font-mono">v1.0.2-munyaka</span>
        </div>
      </div>
    </div>
  );
}
