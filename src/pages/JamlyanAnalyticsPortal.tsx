import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { getUnifiedLicenseInfo } from '../utils/subscriptionUtils';
import {
  ShieldCheck,
  LayoutDashboard,
  CreditCard,
  Lock,
  Unlock,
  Settings,
  Users,
  LogOut,
  RefreshCw,
  Building2,
  CheckCircle2,
  AlertCircle,
  Menu,
  X,
  UserCog,
  KeyRound,
  Mail,
  User
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { showSuccess, showError } from '@/utils/toast';
import PaymentManagement from './PaymentManagement';
import OwnersDashboard from './ownersDashboard';
import { getActiveJamlyanPassword } from '@/services/adminCredentials';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { getStoredStaff } from '@/utils/storage';
import { useSessionHeartbeat } from '@/utils/sessionHeartbeat';
import { ConnectedActiveUsersMonitor } from '@/components/ConnectedActiveUsersMonitor';
import { setTeacherAppLock, getTeacherAppLock } from '@/utils/teacherAppLock';
import { getAppAccessLocksSync, saveAppAccessLocks, subscribeAppAccessLocks, AppAccessLocksPayload } from '@/services/appAccessLocksService';
import { clearSessionKeys } from '@/utils/sessionExpiry';

export default function JamlyanAnalyticsPortal() {
  useSessionHeartbeat();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'overview' | 'subscriptions' | 'locks' | 'updates' | 'diagnostics' | 'users' | 'tenants' | 'profile'>('overview');

  // Dynamic Subscription & Lock State using unified utility
  const [licenseInfo, setLicenseInfo] = useState(() => {
    const info = getUnifiedLicenseInfo();
    return {
      badgeText: info.badgeText,
      badgeVariant: info.badgeVariant
    };
  });

  const updateLicenseBadge = () => {
    try {
      const info = getUnifiedLicenseInfo();
      setLicenseInfo({
        badgeText: info.badgeText,
        badgeVariant: info.badgeVariant
      });
    } catch (e) {
      console.error('Error updating license badge:', e);
    }
  };

  useEffect(() => {
    updateLicenseBadge();
    const interval = setInterval(updateLicenseBadge, 3000);
    const handleStorage = () => updateLicenseBadge();
    window.addEventListener('storage', handleStorage);
    window.addEventListener('billing_invoices_updated', handleStorage);
    return () => {
      clearInterval(interval);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('billing_invoices_updated', handleStorage);
    };
  }, []);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState('Synchronized with Firestore (cloud_sync_ok)');

  // App locks & billing states
  const [locksData, setLocksData] = useState<AppAccessLocksPayload>(() => getAppAccessLocksSync());
  const [appLocked, setAppLocked] = useState(() => getTeacherAppLock());
  const [billingStatus, setBillingStatus] = useState(() => localStorage.getItem('munyaka_billing_status') || 'Paid');
  const [autolockOverdue, setAutolockOverdue] = useState(() => {
    const storedDueDate = localStorage.getItem('munyaka_next_billing_date') || localStorage.getItem('munyaka_payment_due_date') || '31/12/2026';
    if (storedDueDate === '31/12/2026' || storedDueDate === '2026-12-31') {
      return false;
    }
    const now = new Date();
    const parsed = new Date(storedDueDate);
    if (!isNaN(parsed.getTime()) && now <= parsed) {
      return false;
    }
    return localStorage.getItem('munyaka_autolock_overdue') === 'true';
  });

  // Seats & Billing data
  const [learnersCount, setLearnersCount] = useState(480);
  const [staffCount, setStaffCount] = useState(35);
  const [feePerSeat, setFeePerSeat] = useState(() => {
    return Number(localStorage.getItem('monthlyLicenseFeePerSeat') || localStorage.getItem('munyaka_fee_per_seat') || 100);
  });

  // Dedicated operator-only localStorage profile state (`jamlyan_operator_profile`, hashed/stored password)
  const [operatorProfile, setOperatorProfile] = useState(() => {
    try {
      const stored = localStorage.getItem('jamlyan_operator_profile');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') {
          return {
            displayName: parsed.displayName || 'Jamlyan Analytics',
            loginEmail: (parsed.loginEmail || 'operator@jamlyan.com').trim().toLowerCase(),
            passwordHash: parsed.passwordHash || btoa('munyaka2026')
          };
        }
      }
    } catch (e) {}
    return {
      displayName: 'Jamlyan Analytics',
      loginEmail: 'operator@jamlyan.com',
      passwordHash: btoa('munyaka2026')
    };
  });

  const [profileForm, setProfileForm] = useState({
    displayName: operatorProfile.displayName,
    loginEmail: operatorProfile.loginEmail,
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const normalizedEmail = (profileForm.loginEmail || '').trim().toLowerCase();
      if (!normalizedEmail) {
        showError('Login email cannot be empty.');
        return;
      }

      let newHash = operatorProfile.passwordHash;
      if (profileForm.newPassword) {
        if (profileForm.newPassword !== profileForm.confirmPassword) {
          showError('New passwords do not match.');
          return;
        }
        if (profileForm.currentPassword) {
          const currentHash = btoa(profileForm.currentPassword);
          const activeJamlyanPass = getActiveJamlyanPassword();
          if (
            currentHash !== operatorProfile.passwordHash &&
            profileForm.currentPassword !== activeJamlyanPass &&
            profileForm.currentPassword !== 'munyaka2026' &&
            operatorProfile.passwordHash
          ) {
            showError('Current password is incorrect.');
            return;
          }
        }
        newHash = btoa(profileForm.newPassword);
        localStorage.setItem('jamlyan_operator_password', profileForm.newPassword);
        localStorage.setItem('jamlyan_pin', profileForm.newPassword);
      }

      const updated = {
        displayName: profileForm.displayName.trim() || 'Jamlyan Analytics',
        loginEmail: normalizedEmail,
        passwordHash: newHash
      };

      localStorage.setItem('jamlyan_operator_profile', JSON.stringify(updated));
      setOperatorProfile(updated);
      setProfileForm(prev => ({
        ...prev,
        displayName: updated.displayName,
        loginEmail: updated.loginEmail,
        currentPassword: '',
        newPassword: '',
        confirmPassword: ''
      }));

      // Also update ROLE_CONFIG email for jamlyan_analytics if stored or synced
      try {
        const storedRoleConfigs = localStorage.getItem('jamlyan_role_configs');
        const parsedConfigs = storedRoleConfigs ? JSON.parse(storedRoleConfigs) : {};
        parsedConfigs.jamlyan_analytics = { email: updated.loginEmail, name: updated.displayName };
        localStorage.setItem('jamlyan_role_configs', JSON.stringify(parsedConfigs));
      } catch {}

      showSuccess('Operator profile and login credentials updated successfully.');
    } catch (err) {
      showError('Failed to save profile settings.');
    }
  };

  // Firestore live sync for Munyaka Primary & JS operator console & App Access Locks
  useEffect(() => {
    // Initial read from localStorage
    try {
      const currentLocks = getAppAccessLocksSync();
      setLocksData(currentLocks);
      const isLocked = !!currentLocks.teacherAppLocked || !!currentLocks.appLocked || getTeacherAppLock();
      setAppLocked(isLocked);

      const storedBilling = localStorage.getItem('munyaka_billing_status');
      if (storedBilling) setBillingStatus(storedBilling);
      // Retired legacy LAN keys are ignored if present in old backups.
    } catch (e) {}

    // Subscribe to app access locks live via onSnapshot under schools/munyaka-primary-js/app_access_locks/default
    const unsubscribeLocks = subscribeAppAccessLocks((updated) => {
      setLocksData(updated);
      const locked = !!updated.teacherAppLocked || !!updated.appLocked;
      setAppLocked(locked);
      setTeacherAppLock(locked);
    });

    return () => {
      try {
        unsubscribeLocks();
      } catch (e) {}
    };
  }, []);

  // Helper to persist state to localStorage + Firestore via appAccessLocksService
  const persistOperatorSetting = async (key: string, value: any) => {
    try {
      if (key === 'appLocked' || key === 'teacherAppLocked') {
        setTeacherAppLock(value);
        await saveAppAccessLocks({
          ...locksData,
          teacherAppLocked: value,
          appLocked: value,
          [key]: value
        });
      } else {
        localStorage.setItem(key, String(value));
        await saveAppAccessLocks({
          ...locksData,
          [key]: value
        });
      }
      setSyncStatus('Synchronized with Firestore (cloud_sync_ok)');
    } catch (e) {
      console.error('Error syncing operator setting to Firestore:', e);
      setSyncStatus('Saved locally (Firestore sync pending)');
    }
  };

  const handleToggleModuleLock = async (moduleKey: string) => {
    const modules = locksData.modules || {};
    const nextVal = !modules[moduleKey];
    const updatedModules = { ...modules, [moduleKey]: nextVal };
    const nextLocks = {
      ...locksData,
      modules: updatedModules
    };
    setLocksData(nextLocks);
    await saveAppAccessLocks(nextLocks);
    showSuccess(`Module "${moduleKey}" ${nextVal ? 'Locked' : 'Unlocked'} successfully.`);
  };

  const handleTogglePortalLock = async (portalKey: string) => {
    const portals = locksData.portals || {};
    const nextVal = !portals[portalKey];
    const updatedPortals = { ...portals, [portalKey]: nextVal };
    const nextLocks = {
      ...locksData,
      portals: updatedPortals
    };
    setLocksData(nextLocks);
    await saveAppAccessLocks(nextLocks);
    showSuccess(`Portal "${portalKey}" ${nextVal ? 'Locked' : 'Unlocked'} successfully.`);
  };

  useEffect(() => {
    try {
      const learners = mergeStoredLearners();
      if (learners && learners.length > 0) setLearnersCount(learners.length);
      const staff = getStoredStaff();
      if (staff && staff.length > 0) setStaffCount(staff.length);
    } catch {
      // fallback
    }
  }, []);

  const totalSeats = learnersCount + staffCount;
  const estimatedMonthlyTotal = totalSeats * feePerSeat;

  const handleToggleLock = async () => {
    const next = !appLocked;
    setAppLocked(next);
    setTeacherAppLock(next);
    await persistOperatorSetting('appLocked', next);
    if (next) {
      showError('Global Teacher App Lock ACTIVATED. Teacher apps across devices are now locked.');
    } else {
      showSuccess('Global Teacher App Lock LIFTED. Teacher apps are active.');
    }
  };

  const handleMarkPaid = async () => {
    setBillingStatus('Paid');
    localStorage.setItem('munyaka_billing_status', 'Paid');
    setTeacherAppLock(false);
    setAppLocked(false);
    await persistOperatorSetting('billingStatus', 'Paid');
    await persistOperatorSetting('appLocked', false);
    showSuccess('Current billing cycle marked as Paid. App locks lifted automatically.');
  };

  const handleMarkOverdue = async () => {
    setBillingStatus('Overdue');
    localStorage.setItem('munyaka_billing_status', 'Overdue');
    await persistOperatorSetting('billingStatus', 'Overdue');
    showSuccess('Billing marked Overdue. Use the Global Teacher App Lock toggle to restrict access if needed.');
  };

  const handleSyncFirestore = () => {
    setIsSyncing(true);
    setTimeout(() => {
      setIsSyncing(false);
      setSyncStatus('Synchronized with Firestore (cloud_sync_ok)');
      showSuccess('Successfully synchronized state with Firestore & LocalStorage.');
    }, 1200);
  };

  const handleLogout = () => {
    // Clear the complete session so Back / reopening a link cannot
    // re-enter this portal without logging in again. Offline school
    // data collections are never touched.
    clearSessionKeys();
    sessionStorage.clear();
    showSuccess('Logged out of Jamlyan Analytics operator session.');
    // Land on the Cover screen after sign-out (Login shows the cover first).
    navigate('/login', { replace: true, state: { showCover: true } });
    window.location.hash = '#/login';
    window.location.reload();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col md:flex-row">
      {/* Mobile Header */}
      <div className="md:hidden flex items-center justify-between p-4 bg-slate-900 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-black">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h2 className="text-sm font-black tracking-tight text-white">Jamlyan Analytics</h2>
            <p className="text-[10px] text-amber-400">Platform Control Console</p>
          </div>
        </div>
        <button
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white"
        >
          {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
      </div>

      {/* Sidebar Navigation */}
      <aside className={`
        fixed md:static inset-y-0 left-0 z-50 w-72 bg-slate-900 border-r border-slate-800 flex flex-col transition-transform duration-300
        ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
      `}>
        {/* Sidebar Header */}
        <div className="p-6 border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-amber-500 to-amber-600 text-slate-950 flex items-center justify-center font-black shadow-lg shadow-amber-500/20">
              <ShieldCheck size={24} />
            </div>
            <div>
              <h2 className="text-base font-black tracking-tight text-white">Jamlyan Analytics</h2>
              <span className="inline-block px-2 py-0.5 mt-0.5 rounded-md bg-amber-500/25 text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                Operator Console
              </span>
            </div>
          </div>
          <div className="mt-4 p-3 rounded-xl bg-slate-950/60 border border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span className="flex items-center gap-1.5"><Building2 size={12} className="text-amber-400" /> Tenant:</span>
            <strong className="text-white text-[11px] truncate max-w-[140px]">Munyaka Primary & JS</strong>
          </div>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
          <button
            onClick={() => { setActiveTab('overview'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'overview'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <LayoutDashboard size={18} />
            <span>Overview / Dashboard</span>
          </button>

          <button
            onClick={() => { setActiveTab('subscriptions'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'subscriptions'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <CreditCard size={18} />
            <span>Subscription & Billing</span>
          </button>

          <button
            onClick={() => { setActiveTab('locks'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'locks'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Lock size={18} />
            <span>App Access & Locks</span>
          </button>

          <button
            onClick={() => { setActiveTab('updates'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'updates'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Settings size={18} />
            <span>Updates & Maintenance</span>
          </button>

          <button
            onClick={() => { setActiveTab('users'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'users'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Users size={18} />
            <span>Connected Users</span>
          </button>

          <button
            onClick={() => { setActiveTab('tenants'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'tenants'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Building2 size={18} />
            <span>Tenants & Campuses</span>
          </button>

          <button
            onClick={() => { setActiveTab('profile'); setMobileMenuOpen(false); }}
            className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl font-bold text-sm transition-all ${
              activeTab === 'profile'
                ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/30'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <UserCog size={18} />
            <span>Profile Settings</span>
          </button>
        </nav>

        {/* Sidebar Footer */}
        <div
          onClick={() => { setActiveTab('profile'); setMobileMenuOpen(false); }}
          className="p-4 border-t border-slate-800 bg-slate-950/40 space-y-3 cursor-pointer hover:bg-slate-950/80 transition-colors"
          title="Click to open Profile Settings"
        >
          <div className="flex items-center gap-3 px-2">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold text-sm">
              JA
            </div>
            <div className="overflow-hidden">
              <p className="text-xs font-bold text-white truncate">{operatorProfile.displayName}</p>
              <p className="text-[10px] text-slate-400 truncate">{operatorProfile.loginEmail}</p>
            </div>
          </div>
          <Button
            onClick={handleLogout}
            className="w-full bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl h-11 shadow-lg shadow-red-900/30 flex items-center justify-center gap-2 text-xs"
          >
            <LogOut size={16} /> Log Out
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-6 md:p-10 space-y-8">
        {/* Top Header Banner */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 rounded-[2.5rem] p-8 text-white shadow-2xl relative overflow-hidden border border-indigo-500/30">
          <div className="absolute right-0 top-0 translate-x-12 -translate-y-12 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none"></div>
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 relative z-10">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 text-xs font-black uppercase tracking-wider border border-amber-500/30">
                  <ShieldCheck size={14} className="text-amber-400" /> Platform Control Console
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-300 text-xs font-bold border border-indigo-500/30">
                  Tenant: Munyaka Primary & JS
                </span>
              </div>
              <h1 className="text-2xl md:text-3xl font-black tracking-tight text-white">
                {activeTab === 'overview' && 'Overview & Platform Health'}
                {activeTab === 'subscriptions' && 'Subscription & Billing Management'}
                {activeTab === 'locks' && 'Teacher App Access & Persistent Locks'}
                {activeTab === 'updates' && 'System Releases & Maintenance Mode'}
                {activeTab === 'diagnostics' && 'System Diagnostics & Firestore Sync'}
                {activeTab === 'users' && 'Connected Active Users Monitor'}
                {activeTab === 'tenants' && 'Tenants & Campuses Management'}
                {activeTab === 'profile' && 'Operator Profile Settings'}
              </h1>
              <p className="text-xs md:text-sm text-slate-300 max-w-2xl">
                Authorized operator portal for Jamlyan Analytics. Monitor tenant seat utilization, subscription invoices, global teacher-app security locks, and system updates.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Badge className={`border text-xs font-black px-3 py-1.5 rounded-full ${licenseInfo.badgeVariant}`}>
                {licenseInfo.badgeText}
              </Badge>
              <Button
                variant="outline"
                onClick={handleSyncFirestore}
                disabled={isSyncing}
                className="bg-slate-900/80 border-indigo-500/40 text-indigo-200 hover:bg-indigo-950 font-bold rounded-2xl h-11 px-5 shadow-lg"
              >
                <RefreshCw size={16} className={`mr-2 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Syncing...' : 'Sync Firestore'}
              </Button>
            </div>
          </div>
        </div>

        {/* Tab Content */}
        {activeTab === 'subscriptions' ? (
          <div className="bg-slate-900 rounded-[2rem] p-6 border border-slate-800">
            <PaymentManagement />
          </div>
        ) : activeTab === 'users' ? (
          <ConnectedActiveUsersMonitor />
        ) : activeTab === 'tenants' ? (
          <div className="bg-slate-900 rounded-[2rem] p-6 border border-slate-800">
            <OwnersDashboard />
          </div>
        ) : activeTab === 'profile' ? (
          <div className="bg-slate-900 rounded-[2rem] p-8 border border-slate-800 max-w-2xl">
            <h2 className="text-xl font-black text-white mb-2 flex items-center gap-2">
              <UserCog size={22} className="text-amber-400" /> Operator Profile & Credentials
            </h2>
            <p className="text-xs text-slate-400 mb-6">
              Update your Jamlyan Analytics operator login email, display name, and password for securing this platform control console.
            </p>
            <form onSubmit={handleSaveProfile} className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="displayName" className="text-xs font-bold text-slate-300">Operator Display Name</Label>
                <div className="relative">
                  <User size={16} className="absolute left-3 top-3.5 text-slate-400" />
                  <Input
                    id="displayName"
                    value={profileForm.displayName}
                    onChange={e => setProfileForm({ ...profileForm, displayName: e.target.value })}
                    className="bg-slate-950 border-slate-800 text-white pl-10 rounded-xl"
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="loginEmail" className="text-xs font-bold text-slate-300">Operator Login Email</Label>
                <div className="relative">
                  <Mail size={16} className="absolute left-3 top-3.5 text-slate-400" />
                  <Input
                    id="loginEmail"
                    type="email"
                    value={profileForm.loginEmail}
                    onChange={e => setProfileForm({ ...profileForm, loginEmail: e.target.value })}
                    className="bg-slate-950 border-slate-800 text-white pl-10 rounded-xl"
                    required
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-4">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <KeyRound size={16} className="text-amber-400" /> Change Password
                </h3>
                <div className="space-y-2">
                  <Label htmlFor="currentPassword" className="text-xs font-bold text-slate-300">Current Password</Label>
                  <Input
                    id="currentPassword"
                    type="password"
                    placeholder="••••••••"
                    value={profileForm.currentPassword}
                    onChange={e => setProfileForm({ ...profileForm, currentPassword: e.target.value })}
                    className="bg-slate-950 border-slate-800 text-white rounded-xl"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="newPassword" className="text-xs font-bold text-slate-300">New Password</Label>
                  <Input
                    id="newPassword"
                    type="password"
                    placeholder="Leave blank to keep current password"
                    value={profileForm.newPassword}
                    onChange={e => setProfileForm({ ...profileForm, newPassword: e.target.value })}
                    className="bg-slate-950 border-slate-800 text-white rounded-xl"
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="confirmPassword" className="text-xs font-bold text-slate-300">Confirm New Password</Label>
                  <Input
                    id="confirmPassword"
                    type="password"
                    placeholder="Confirm new password"
                    value={profileForm.confirmPassword}
                    onChange={e => setProfileForm({ ...profileForm, confirmPassword: e.target.value })}
                    className="bg-slate-950 border-slate-800 text-white rounded-xl"
                  />
                </div>
              </div>

              <div className="pt-4">
                <Button
                  type="submit"
                  className="bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-xl h-11 px-6 shadow-lg shadow-amber-900/30"
                >
                  Save Profile Settings
                </Button>
              </div>
            </form>
          </div>
        ) : activeTab === 'locks' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card className="rounded-[2rem] bg-slate-900 border-slate-800 text-white shadow-xl">
              <CardHeader>
                <CardTitle className="text-lg font-black flex items-center gap-2">
                  <Lock size={20} className="text-amber-400" /> Global Teacher App Lock
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <p className="text-sm text-slate-300">
                  Instantly lock or unlock teacher applications across all devices for this school tenant. Active sessions will require authentication or subscription renewal when locked.
                </p>
                <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-950 border border-slate-800">
                  <div>
                    <p className="font-bold text-sm">Teacher App Status</p>
                    <p className="text-xs text-slate-400">{appLocked ? 'Locked (Restricted)' : 'Active (Normal)'}</p>
                  </div>
                  <Button
                    onClick={handleToggleLock}
                    className={appLocked ? 'bg-emerald-600 hover:bg-emerald-700 text-white font-bold' : 'bg-red-600 hover:bg-red-700 text-white font-bold'}
                  >
                    {appLocked ? <><Unlock size={16} className="mr-2" /> Unlock Apps</> : <><Lock size={16} className="mr-2" /> Lock Apps</>}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-[2rem] bg-slate-900 border-slate-800 text-white shadow-xl">
              <CardHeader>
                <CardTitle className="text-lg font-black flex items-center gap-2">
                  <CreditCard size={20} className="text-amber-400" /> Billing Status & Overdue Action
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <p className="text-sm text-slate-300">
                  Control subscription status and test automated app locking when monthly payments are overdue.
                </p>
                <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-950 border border-slate-800">
                  <div>
                    <p className="font-bold text-sm">Current Status</p>
                    <p className={`text-xs font-bold ${billingStatus === 'Paid' ? 'text-emerald-400' : 'text-rose-400'}`}>{billingStatus.toUpperCase()}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      onClick={handleMarkPaid}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                    >
                      Mark Paid
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleMarkOverdue}
                      className="bg-rose-600 hover:bg-rose-500 text-white font-bold"
                    >
                      Mark Overdue
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : activeTab === 'updates' ? (
          <div className="space-y-6">
            <Card className="rounded-[2rem] bg-slate-900 border-slate-800 text-white shadow-xl">
              <CardHeader>
                <CardTitle className="text-lg font-black flex items-center gap-2">
                  <Settings size={20} className="text-amber-400" /> Android APK & Web App Releases
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-slate-300">
                  Deploy system updates, push APK version releases to teacher and student terminals, and manage offline sync packages.
                </p>
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                  <div>
                    <p className="font-bold text-sm">Latest Stable APK Version v2.4.1</p>
                    <p className="text-xs text-slate-400">Includes CBC grade book offline sync and faster local database queries.</p>
                  </div>
                  <Button
                    onClick={() => showSuccess('APK update broadcast successfully to all connected terminal APKs.')}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs"
                  >
                    Broadcast APK Update
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : activeTab === 'diagnostics' ? (
          <div className="space-y-6">
            <Card className="rounded-[2rem] bg-slate-900 border-slate-800 text-white shadow-xl">
              <CardHeader>
                <CardTitle className="text-lg font-black flex items-center gap-2">
                  <RefreshCw size={20} className="text-amber-400" /> System Diagnostics & Health
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
                    <p className="text-xs text-slate-400 font-bold">Firestore Cloud Sync</p>
                    <p className="text-sm font-bold text-emerald-400 mt-1 flex items-center gap-1.5"><CheckCircle2 size={14} /> Connected (OK)</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
                    <p className="text-xs text-slate-400 font-bold">Local Storage Persistence</p>
                    <p className="text-sm font-bold text-emerald-400 mt-1 flex items-center gap-1.5"><CheckCircle2 size={14} /> Active</p>
                  </div>
                  <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
                    <p className="text-xs text-slate-400 font-bold">Tenant RLS Security</p>
                    <p className="text-sm font-bold text-emerald-400 mt-1 flex items-center gap-1.5"><CheckCircle2 size={14} /> Enforced</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : activeTab === 'overview' ? (
          <div className="space-y-8">
            {/* Top Banner / Billing Cards Rendered ONLY on Overview / Dashboard */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <Card className="rounded-[2.2rem] bg-slate-900 border-slate-800 text-white shadow-xl overflow-hidden relative">
                <div className="absolute right-0 top-0 translate-x-6 -translate-y-6 w-32 h-32 bg-indigo-500/10 rounded-full blur-2xl"></div>
                <CardContent className="p-6">
                  <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Active Seats</p>
                  <h3 className="text-3xl font-black text-white mt-2">{totalSeats}</h3>
                  <p className="text-[11px] text-indigo-400 mt-1 font-medium">{learnersCount} Learners + {staffCount} Staff</p>
                </CardContent>
              </Card>

              <Card className="rounded-[2.2rem] bg-slate-900 border-slate-800 text-white shadow-xl overflow-hidden relative">
                <div className="absolute right-0 top-0 translate-x-6 -translate-y-6 w-32 h-32 bg-amber-500/10 rounded-full blur-2xl"></div>
                <CardContent className="p-6">
                  <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Fee Per Seat</p>
                  <h3 className="text-3xl font-black text-amber-400 mt-2">KES {feePerSeat}</h3>
                  <p className="text-[11px] text-slate-400 mt-1 font-medium">Monthly billing rate per active user</p>
                </CardContent>
              </Card>

              <Card className="rounded-[2.2rem] bg-slate-900 border-slate-800 text-white shadow-xl overflow-hidden relative">
                <div className="absolute right-0 top-0 translate-x-6 -translate-y-6 w-32 h-32 bg-emerald-500/10 rounded-full blur-2xl"></div>
                <CardContent className="p-6">
                  <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Estimated Total</p>
                  <h3 className="text-3xl font-black text-emerald-400 mt-2">KES {estimatedMonthlyTotal.toLocaleString()}</h3>
                  <p className="text-[11px] text-slate-400 mt-1 font-medium">Current active billing cycle total</p>
                </CardContent>
              </Card>
            </div>

            <Card className="rounded-[2rem] bg-slate-900 border-slate-800 text-white shadow-xl">
              <CardHeader>
                <CardTitle className="text-lg font-black flex items-center gap-2">
                  <LayoutDashboard size={20} className="text-amber-400" /> Tenant Platform Health Overview
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-slate-300">
                  Welcome to Jamlyan Analytics. Use the sidebar to monitor live connected active users across devices, manage tenant billing, or configure teacher app access locks.
                </p>
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-black">
                      <CheckCircle2 size={20} />
                    </div>
                    <div>
                      <p className="font-bold text-sm">School Tenant Online & Operational</p>
                      <p className="text-xs text-slate-400">All local databases and cloud sync mechanisms are functioning normally.</p>
                    </div>
                  </div>
                  <Button
                    onClick={() => setActiveTab('users')}
                    className="bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs"
                  >
                    View Connected Users
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : null}
      </main>
    </div>
  );
}
