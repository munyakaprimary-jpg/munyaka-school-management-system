import React, { useState, useEffect } from 'react';
import { syncUnifiedAuthRecord, hydrateUnifiedAuthFromFirestore } from '@/services/unifiedAuthSync';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { 
  DropdownMenu, 
  DropdownMenuContent, 
  DropdownMenuItem, 
  DropdownMenuSeparator, 
  DropdownMenuTrigger 
} from '@/components/ui/dropdown-menu';
import { 
  Users, 
  Plus, 
  Shield, 
  Trash2, 
  RefreshCw, 
  Upload, 
  Download, 
  ExternalLink,
  MoreVertical,
  Lock,
  RotateCcw,
  Mail,
  Bell,
  BellOff,
  UserX,
  Eye,
  EyeOff,
  Copy,
  Clock,
  AlertTriangle,
  Activity,
  ClipboardList,
  Settings2
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { showSuccess, showError } from '@/utils/toast';
import { verifyActiveAdminPassword } from '@/services/adminCredentials';
import { getStaffMaster } from '@/services/staffMasterService';
import { purgeStaffMember } from '@/services/staffPurgeService';
import { filterDeletedStaff } from '@/utils/staffTombstones';
import { readAttendanceRules } from '@/utils/schoolSettings';
import { eatTodayKey } from '@/utils/dateKeys';

export const AdminControlCenter: React.FC = () => {
  const [staff, setStaff] = useState<any[]>([]);
  // Track revealed passwords by staff id / email
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, boolean>>({});
  const [staffToRemove, setStaffToRemove] = useState<any | null>(null);
  const [isAdminPasswordModalOpen, setIsAdminPasswordModalOpen] = useState(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [adminPasswordError, setAdminPasswordError] = useState('');
  // Live Shift & Attendance Rules (settings.attendanceRules) — read fresh
  // on mount and whenever settings change elsewhere, so this card always
  // reflects the determinants the Monitor/Register classify with.
  const [attendanceRules, setAttendanceRules] = useState(() => readAttendanceRules());

  useEffect(() => {
    loadStaff();

    // Reactive synchronization via storage event and custom events for instant updates when registry changes
    const handleStorageChange = (e: StorageEvent) => {
      if (!e.key || e.key.includes('munyaka_staff')) {
        loadStaff();
      }
    };

    const handleCustomStaffSync = () => {
      loadStaff();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka_staff_updated', handleCustomStaffSync);
    window.addEventListener('focus', handleCustomStaffSync);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka_staff_updated', handleCustomStaffSync);
      window.removeEventListener('focus', handleCustomStaffSync);
    };
  }, []);

  // Keep the attendance-rules summary live: re-read the canonical
  // settings.attendanceRules whenever settings are saved elsewhere
  // (Settings → Security & Auth) or another tab writes.
  useEffect(() => {
    const refreshRules = () => setAttendanceRules(readAttendanceRules());
    window.addEventListener('munyaka:school-settings-updated', refreshRules);
    window.addEventListener('munyaka:data-changed', refreshRules);
    window.addEventListener('storage', refreshRules);
    window.addEventListener('focus', refreshRules);
    return () => {
      window.removeEventListener('munyaka:school-settings-updated', refreshRules);
      window.removeEventListener('munyaka:data-changed', refreshRules);
      window.removeEventListener('storage', refreshRules);
      window.removeEventListener('focus', refreshRules);
    };
  }, []);

  const loadStaff = () => {
    try {
      const registryList = localStorage.getItem('munyaka_staff_registry') || localStorage.getItem('munyaka_staff') || localStorage.getItem('munyaka_staff_directory');
      if (registryList) {
        try {
          const parsed = JSON.parse(registryList);
          if (Array.isArray(parsed)) {
            setStaff(filterDeletedStaff(parsed));
            return;
          }
        } catch {}
      }
      const masterList = getStaffMaster();
      if (Array.isArray(masterList) && masterList.length > 0) {
        setStaff(filterDeletedStaff(masterList));
      } else {
        setStaff([]);
      }
    } catch {
      setStaff([]);
    }
  };

  const persistStaffList = (updatedList: any[]) => {
    setStaff(updatedList);
    localStorage.setItem('munyaka_staff', JSON.stringify(updatedList));
    localStorage.setItem('munyaka_staff_db', JSON.stringify(updatedList));
    localStorage.setItem('munyaka_staff_directory', JSON.stringify(updatedList));
    localStorage.setItem('munyaka_staff_registry', JSON.stringify(updatedList));
    window.dispatchEvent(new Event('munyaka_staff_updated'));
  };

  const handleCopyPassword = (u: any) => {
    const pwd = u.password || u.temp_password || 'Munyaka2025!';
    navigator.clipboard.writeText(pwd);
    showSuccess(`Copied password for ${u.name}`);
  };

  const handleResetPassword = (u: any) => {
    const newPwd = 'Munyaka' + Math.floor(1000 + Math.random() * 9000) + '!';
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        return { ...item, password: newPwd, temp_password: newPwd, lastPasswordChange: new Date().toISOString() };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Password reset for ${u.name}. New password: ${newPwd}`);
  };

  const handleUpdateEmail = (u: any, newEmailPrefix: string) => {
    if (!newEmailPrefix) return;
    const cleanPrefix = newEmailPrefix.split('@')[0].trim().toLowerCase();
    const finalEmail = `${cleanPrefix}@munyaka.sc.ke`;
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        return { ...item, email: finalEmail };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Email updated to ${finalEmail}`);
  };

  const handleToggleLoginAccess = (u: any) => {
    const currentEnabled = u.loginEnabled !== false;
    const nextState = !currentEnabled;
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        return { ...item, loginEnabled: nextState };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Login access for ${u.name} is now ${nextState ? 'Enabled' : 'Disabled'}`);
  };

  const handleDeleteStaff = async (enteredPassword: string, id: string) => {
    // Validate against the password CURRENTLY configured in
    // Security & Authentication (read fresh at verification time).
    if (!enteredPassword || enteredPassword.trim() === '') {
      setAdminPasswordError('Admin password is required');
      return false;
    }
    if (!verifyActiveAdminPassword(enteredPassword)) {
      setAdminPasswordError('Incorrect admin password');
      return false;
    }

    const target = staff.find(u => u.id === id);
    if (!target) return false;

    const result = await purgeStaffMember(target);
    if (!result) {
      setAdminPasswordError('Cannot delete your own account.');
      return false;
    }

    showSuccess(`Staff member "${result.target.name}" removed and access revoked everywhere.`);
    setIsAdminPasswordModalOpen(false);
    setStaffToRemove(null);
    setAdminPasswordInput('');
    setAdminPasswordError('');
    return true;
  };

  const togglePasswordReveal = (key: string) => {
    setRevealedPasswords(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const handleRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const data = JSON.parse(evt.target?.result as string);
        if (data.staff) {
          persistStaffList(data.staff);
          showSuccess('Backup restored successfully.');
        }
      } catch (err) {
        showError('Invalid backup file format.');
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-slate-900 tracking-tight">Admin Control Center</h1>
          <p className="text-slate-500 font-medium">Manage staff records, authentication access, and system backups.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6">
        {/* Staff Arrival, Departure & Early Departure Rules — live summary
            linked to the Attendance Monitor, the Staff Attendance Register
            (early-departure audit view), and the canonical rules editor in
            Settings → Security & Auth. */}
        <Card data-testid="admin-control-attendance-rules">
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Clock className="w-5 h-5 text-indigo-600" />
                <CardTitle className="text-lg">Staff Arrival, Departure &amp; Early Departure Rules</CardTitle>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="rounded-xl text-xs gap-1 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border-indigo-200 cursor-pointer"
                >
                  <Link to="/staff/attendance-monitor">
                    <Activity size={12} /> Attendance Monitor <ExternalLink size={12} />
                  </Link>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="rounded-xl text-xs gap-1 text-amber-700 hover:text-amber-800 hover:bg-amber-50 border-amber-200 cursor-pointer"
                >
                  <Link to={`/staff/attendance?status=early-departure&date=${eatTodayKey()}`}>
                    <ClipboardList size={12} /> Register — Early Departures <ExternalLink size={12} />
                  </Link>
                </Button>
                <Button
                  size="sm"
                  asChild
                  className="rounded-xl text-xs gap-1 bg-indigo-600 hover:bg-indigo-700 cursor-pointer"
                >
                  <Link to="/settings?tab=security#attendance-rules">
                    <Settings2 size={12} /> Configure Rules <ExternalLink size={12} />
                  </Link>
                </Button>
              </div>
            </div>
            <CardDescription>
              Time determinants the Attendance Monitor and Staff Attendance Register use to classify PRESENT,
              DEPARTED and EARLY DEPARTURE — including standalone Early Departure card submissions with reasons.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-4 bg-emerald-50 dark:bg-emerald-900/20 rounded-2xl border border-emerald-100 dark:border-emerald-800/40 min-w-0">
                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Expected Arrival</p>
                <p className="text-xl font-black text-slate-900 dark:text-white mt-1 font-mono">{attendanceRules.expectedArrivalTime}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">+{attendanceRules.lateThresholdMinutes} min late threshold</p>
              </div>
              <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-2xl border border-blue-100 dark:border-blue-800/40 min-w-0">
                <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Shift End / Departure</p>
                <p className="text-xl font-black text-slate-900 dark:text-white mt-1 font-mono">{attendanceRules.shiftEndTime}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">Checkout at/after this = Departed</p>
              </div>
              <div className="p-4 bg-amber-50 dark:bg-amber-900/20 rounded-2xl border border-amber-100 dark:border-amber-800/40 min-w-0">
                <p className="text-[10px] font-black uppercase tracking-widest text-amber-600 inline-flex items-center gap-1">
                  <AlertTriangle size={11} /> Early Departure Threshold
                </p>
                <p className="text-xl font-black text-slate-900 dark:text-white mt-1 font-mono">{attendanceRules.earlyDepartureThresholdMinutes} min</p>
                <p className="text-[11px] text-slate-500 mt-0.5">Out earlier than shift end − threshold = Early Departure</p>
              </div>
              <div className="p-4 bg-indigo-50 dark:bg-indigo-900/20 rounded-2xl border border-indigo-100 dark:border-indigo-800/40 min-w-0">
                <p className="text-[10px] font-black uppercase tracking-widest text-indigo-600">Canonical Store</p>
                <p className="text-sm font-black text-slate-900 dark:text-white mt-1 font-mono truncate">settings.attendanceRules</p>
                <p className="text-[11px] text-slate-500 mt-0.5">Single settings document — edit in Settings → Security &amp; Auth</p>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Standalone <strong className="text-slate-700 dark:text-slate-300">Early Departure</strong> submissions from the staff
              check-in card (timestamp + reason) flow into the unified live store and are audited in the{' '}
              <Link to={`/staff/attendance?status=early-departure&date=${eatTodayKey()}`} className="font-bold text-amber-700 hover:text-amber-800 underline underline-offset-2">
                Staff Attendance Register
              </Link>{' '}
              and counted on the{' '}
              <Link to="/staff/attendance-monitor" className="font-bold text-indigo-600 hover:text-indigo-700 underline underline-offset-2">
                Attendance Monitor
              </Link>
              .
            </p>
          </CardContent>
        </Card>

        {/* Backup & Restore Card */}
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Shield className="w-5 h-5 text-indigo-600" />
              <CardTitle className="text-lg">System Backup & Recovery</CardTitle>
            </div>
            <CardDescription>Export or import secure local database backups</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center">
                  <Download className="w-6 h-6 text-indigo-600" />
                </div>
                <div>
                  <p className="font-bold">Export Backup</p>
                  <p className="text-sm text-slate-500">Download system staff & settings</p>
                </div>
              </div>
              <Button
                onClick={() => {
                  const data = { staff, exportDate: new Date().toISOString() };
                  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `munyaka-backup-${new Date().toISOString().split('T')[0]}.json`;
                  a.click();
                  showSuccess('Backup exported successfully.');
                }}
                className="rounded-xl bg-indigo-600 hover:bg-indigo-700"
              >
                <Download className="w-4 h-4 mr-2" /> Export
              </Button>
            </div>
            <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center">
                  <Upload className="w-6 h-6 text-amber-600" />
                </div>
                <div>
                  <p className="font-bold">Restore Backup</p>
                  <p className="text-sm text-slate-500">Import data from a backup file</p>
                </div>
              </div>
              <label>
                <input type="file" accept=".json" onChange={handleRestore} className="hidden" />
                <Button asChild className="rounded-xl bg-amber-600 hover:bg-amber-700 cursor-pointer">
                  <span><Upload className="w-4 h-4 mr-2" />Import</span>
                </Button>
              </label>
            </div>
          </CardContent>
        </Card>

        {/* Staff Account Management / Unified Auth Cards */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-600" />
                <CardTitle className="text-lg">Staff Records (Unified Auth)</CardTitle>
              </div>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="rounded-xl text-xs gap-1 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border-indigo-200 cursor-pointer"
                >
                  <Link to="/staff-registry">
                    Go to Staff Registry <ExternalLink size={12} />
                  </Link>
                </Button>
              </div>
            </div>
            <CardDescription>
              Unified authentication source. View emails, passwords, and manage security access directly from each card.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
              {staff.map((u) => {
                const loginEnabled = u.loginEnabled !== false;
                const passwordValue = u.password || u.temp_password || 'Munyaka2025!';
                const cardKey = u.id || u.email;
                const isRevealed = !!revealedPasswords[cardKey];

                return (
                  <div
                    key={cardKey}
                    className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 gap-3 hover:border-indigo-200 transition-all"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 shrink-0 rounded-xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600 font-bold text-sm">
                        {String(u?.name || 'U').split(' ').map((n: string) => n[0]).join('').substring(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-slate-900 dark:text-white text-sm truncate">{u?.name || 'Unnamed Staff'}</p>
                          {/* Login Access Status Badge */}
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${loginEnabled ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
                            <span className={`w-1.5 h-1.5 rounded-full bg-current mr-1 ${loginEnabled ? 'animate-pulse' : ''}`}></span>
                            {loginEnabled ? 'Login Enabled' : 'Login Disabled'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 mt-1">
                          <span className="truncate">{u?.email || 'No Email'}</span>
                          <span>•</span>
                          <span className="uppercase font-mono text-[10px] bg-slate-200/70 text-slate-700 dark:bg-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-md font-bold">
                            {u?.designation || u?.assignedRole || u?.role || u?.systemRole || 'Subject Teacher'}
                          </span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1 bg-white dark:bg-slate-900 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-800">
                            <span>Password:</span>
                            <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                              {isRevealed ? passwordValue : '••••••••'}
                            </span>
                            <button
                              onClick={() => togglePasswordReveal(cardKey)}
                              className="text-slate-400 hover:text-slate-600 p-0.5"
                              title={isRevealed ? "Hide password" : "Show password"}
                            >
                              {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              onClick={() => handleCopyPassword(u)}
                              className="text-indigo-500 hover:text-indigo-700 p-0.5"
                              title="Copy password to clipboard"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Unified Auth Card Actions Menu */}
                    <div className="flex items-center gap-2 self-end sm:self-center">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="rounded-xl text-xs gap-1.5 border-slate-200 bg-white hover:bg-slate-100">
                            <MoreVertical className="w-4 h-4 text-slate-500" /> Actions
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <DropdownMenuItem 
                            className="flex items-center gap-2 cursor-pointer"
                            onClick={() => handleCopyPassword(u)}
                          >
                            <Lock className="w-4 h-4" />
                            Copy Password
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem 
                            className="flex items-center gap-2 text-amber-600 cursor-pointer"
                            onClick={() => handleResetPassword(u)}
                          >
                            <RotateCcw className="w-4 h-4" />
                            Reset Password
                          </DropdownMenuItem>
                          <DropdownMenuItem 
                            className="flex items-center gap-2 text-blue-600 cursor-pointer"
                            onClick={() => {
                              const newEmail = prompt('Enter new email (username only, @munyaka.sc.ke will be added):', u.email ? u.email.split('@')[0] : '');
                              if (newEmail && newEmail.trim()) {
                                handleUpdateEmail(u, newEmail.trim());
                              }
                            }}
                          >
                            <Mail className="w-4 h-4" />
                            Update Email
                          </DropdownMenuItem>
                          <DropdownMenuItem 
                            className="flex items-center gap-2 cursor-pointer"
                            onClick={() => handleToggleLoginAccess(u)}
                          >
                            {loginEnabled ? (
                              <>
                                <BellOff className="w-4 h-4 text-rose-600" />
                                Disable Login Access
                              </>
                            ) : (
                              <>
                                <Bell className="w-4 h-4 text-emerald-600" />
                                Enable Login Access
                              </>
                            )}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="flex items-center gap-2 text-rose-600 cursor-pointer"
                            onClick={() => {
                              setStaffToRemove(u);
                              setAdminPasswordInput('');
                              setAdminPasswordError('');
                              setIsAdminPasswordModalOpen(true);
                            }}
                          >
                            <UserX className="w-4 h-4" />
                            Remove Staff & Revoke Access
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
              {staff.length === 0 && (
                <p className="text-center text-slate-400 py-6 text-sm font-medium">No staff records found. Use Staff & Teacher Registry to add staff.</p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Admin Password Modal for Staff Removal */}
      {isAdminPasswordModalOpen && staffToRemove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-900/30 flex items-center justify-center">
                <Shield className="w-6 h-6 text-rose-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Admin Password Required</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">Enter admin password to revoke access for {staffToRemove.name || staffToRemove.email}</p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Admin Password</label>
              <input
                type="password"
                value={adminPasswordInput}
                onChange={(e) => {
                  setAdminPasswordInput(e.target.value);
                  setAdminPasswordError('');
                }}
                placeholder="Enter admin password..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                autoFocus
              />
              {adminPasswordError && (
                <p className="text-xs font-semibold text-rose-600 mt-1">{adminPasswordError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                variant="outline"
                onClick={() => {
                  setIsAdminPasswordModalOpen(false);
                  setStaffToRemove(null);
                  setAdminPasswordInput('');
                  setAdminPasswordError('');
                }}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  handleDeleteStaff(adminPasswordInput, staffToRemove.id);
                }}
              >
                Confirm Remove & Revoke
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminControlCenter;
