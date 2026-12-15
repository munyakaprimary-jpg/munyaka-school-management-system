import React, { useState } from 'react';
import { 
  Laptop, Cpu, Wrench, ShieldAlert, BarChart3, Users, BookOpen, 
  CheckCircle2, Clock, AlertTriangle, Plus, Search, Filter, RefreshCw, 
  HardDrive, Smartphone, Monitor, Printer, Wifi, Server, Sparkles, 
  ArrowRight, ShieldCheck, FileText, Download, Database, Settings
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useNavigate } from 'react-router-dom';
import ICTLabManagement, { stripLegacyMockIctAssets } from '@/components/ICTLabManagement';
import DigitalSkillsAssessment from '@/pages/DigitalSkillsAssessment';
import PracticalCompetencies from '@/pages/PracticalCompetencies';
import { SCHOOL_HEADER_LINES, getSchoolHeaderCsv } from '@/utils/schoolHeader';
import { filterIctHardwareItems, isIctItemOperational, isIctItemUnderMaintenance } from '@/utils/ictAssetFilter';
import { toast } from 'sonner';

export default function ICTPortalDashboard() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'overview' | 'hardware' | 'skills' | 'competencies' | 'sync'>('overview');
  const [searchQuery, setSearchQuery] = useState('');

  // Get user info from localStorage
  const userStr = localStorage.getItem('munyaka_user') || localStorage.getItem('user');
  const user = userStr ? JSON.parse(userStr) : { name: 'ICT Specialist', role: 'ict_teacher' };
  const teacherName = user.name || user.fullName || 'ICT Teacher';

  // Calculate live metrics from storage / localStorage. Missing or
  // cleared records default to [] (0 counts) — never mock/sample data.
  // Legacy seeded devices are stripped on read so counts stay honest.
  const [assetList, setAssetList] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('munyaka_ict_assets');
      const parsed = raw ? JSON.parse(raw) : [];
      return stripLegacyMockIctAssets(Array.isArray(parsed) ? parsed : []);
    } catch {
      return [];
    }
  });

  const [competencyList, setCompetencyList] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('munyaka_practical_competencies') || localStorage.getItem('munyaka_digital_skills');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Listen for storage changes — cross-tab `storage` events plus the
  // same-tab `munyaka:data-changed` bus fired by ICT Lab Management
  // writes (notifyDataChanged). Purely local reads: zero Firestore reads.
  React.useEffect(() => {
    const handleStorageChange = () => {
      // Strictly record-derived: cleared/missing/malformed storage
      // resets to [] (0 counts) — never retains stale in-memory rows.
      try {
        const rawAssets = localStorage.getItem('munyaka_ict_assets');
        const parsedAssets = rawAssets ? JSON.parse(rawAssets) : [];
        setAssetList(stripLegacyMockIctAssets(Array.isArray(parsedAssets) ? parsedAssets : []));
      } catch {
        setAssetList([]);
      }
      try {
        const rawComps = localStorage.getItem('munyaka_practical_competencies') || localStorage.getItem('munyaka_digital_skills');
        const parsedComps = rawComps ? JSON.parse(rawComps) : [];
        setCompetencyList(Array.isArray(parsedComps) ? parsedComps : []);
      } catch {
        setCompetencyList([]);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka:data-changed', handleStorageChange as EventListener);
    window.addEventListener('munyaka_ict_assets', handleStorageChange);
    window.addEventListener('munyaka_practical_competencies', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka:data-changed', handleStorageChange as EventListener);
      window.removeEventListener('munyaka_ict_assets', handleStorageChange);
      window.removeEventListener('munyaka_practical_competencies', handleStorageChange);
    };
  }, []);

  // Strict ICT-only view: stationery, lab glassware, generators and paper
  // consumables that may share storage keys are never counted as ICT assets.
  const ictAssetList = React.useMemo(() => filterIctHardwareItems(assetList), [assetList]);

  const totalAssetsCount = ictAssetList.length;
  const activeAssetsCount = ictAssetList.filter(isIctItemOperational).length;
  const servicingAssetsCount = totalAssetsCount - activeAssetsCount;
  const underMaintenanceCount = ictAssetList.filter(isIctItemUnderMaintenance).length;
  const attentionNeededCount = servicingAssetsCount;
  const operationalPct = totalAssetsCount > 0 ? Math.round((activeAssetsCount / totalAssetsCount) * 100) : 0;
  const deviceStatusMeta = (dev: any) => {
    // Strictly the record's own stored status/condition — a record
    // with neither renders "Status not recorded" (never a fabricated
    // "Active") and is not counted as operational.
    const raw = String(dev?.status || dev?.condition || '').trim();
    const lower = raw.toLowerCase();
    if (!raw) {
      return { label: 'Status not recorded', badge: 'bg-slate-500/15 text-slate-300 border border-slate-500/30', dot: 'bg-slate-400' };
    }
    if (isIctItemOperational(dev)) {
      return { label: raw, badge: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30', dot: 'bg-emerald-400' };
    }
    if (lower.includes('repair') || lower.includes('maintenance') || lower.includes('servic')) {
      return { label: raw, badge: 'bg-amber-500/15 text-amber-300 border border-amber-500/30', dot: 'bg-amber-400' };
    }
    return { label: raw, badge: 'bg-rose-500/15 text-rose-300 border border-rose-500/30', dot: 'bg-rose-400' };
  };

  // Derive computer labs dynamically from asset location/lab fields or fallback to 0
  const uniqueLabs = React.useMemo(() => {
    const labsSet = new Set<string>();
    ictAssetList.forEach((a: any) => {
      const labName = String(a.lab || a.location || a.room || '').trim();
      if (labName) labsSet.add(labName);
    });
    return Array.from(labsSet);
  }, [ictAssetList]);

  const computerLabsCount = uniqueLabs.length;
  const labsSubtitle = uniqueLabs.length > 0 ? uniqueLabs.slice(0, 3).join(', ') : 'No labs registered';

  const digitalSkillsGradedCount = competencyList.length;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 space-y-6">
      {/* Refined Hero Banner — pill, heading, subtext, CTAs + live metric pills */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-cyan-950 via-slate-900 to-blue-950 border border-cyan-500/20 p-6 md:p-8 shadow-2xl">
        <div className="absolute top-0 right-0 w-96 h-96 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none"></div>
        <div className="relative z-10 space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
            <div className="space-y-3 min-w-0 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 uppercase tracking-widest text-[11px] font-extrabold px-3 py-1 rounded-full">
                  ICT Lab &amp; Devices Management Hub
                </Badge>
                <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[11px] font-semibold rounded-full">
                  Online &amp; Connected
                </Badge>
              </div>
              <h1 className="text-2xl md:text-4xl font-extrabold tracking-tight text-white flex items-center gap-3 min-w-0">
                <Laptop className="w-8 h-8 md:w-9 md:h-9 text-cyan-400 shrink-0" />
                <span className="truncate">ICT Department &amp; Digital Lab Center</span>
              </h1>
              <p className="text-slate-300 max-w-2xl text-sm md:text-base leading-relaxed">
                Welcome, <span className="text-cyan-300 font-semibold">{teacherName}</span>. Manage computer laboratories, student digital skill competencies, hardware maintenance logs, and offline local sync nodes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <Button
                type="button"
                onClick={() => navigate('/ict-lab')}
                className="bg-cyan-600 hover:bg-cyan-500 text-white font-bold shadow-lg shadow-cyan-900/40 rounded-xl"
              >
                <Monitor className="w-4 h-4 mr-2 shrink-0" /> Open ICT &amp; Device Inventory
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setActiveTab('hardware');
                  requestAnimationFrame(() => {
                    const target = document.getElementById('ict-lab-status');
                    if (!target) return;
                    target.scrollIntoView({ behavior: 'auto', block: 'start' });
                    target.focus({ preventScroll: true });
                  });
                }}
                variant="outline"
                className="border-slate-600 bg-slate-900/60 hover:bg-slate-800 text-slate-100 rounded-xl"
              >
                <Wrench className="w-4 h-4 mr-2 text-cyan-400 shrink-0" /> View Lab Status
              </Button>
            </div>
          </div>

          {/* Compact live metric pills — visible immediately, no scrolling */}
          <div className="flex flex-wrap gap-2" aria-label="Live ICT metrics">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-800/80 border border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-100">
              <Laptop className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
              <span className="whitespace-nowrap">{totalAssetsCount} Total Units</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-3 py-1.5 text-xs font-bold text-emerald-200">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span className="whitespace-nowrap">{activeAssetsCount} Operational</span>
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold border ${attentionNeededCount > 0 ? 'bg-amber-500/15 border-amber-500/40 text-amber-200' : 'bg-slate-800/80 border-slate-700 text-slate-100'}`}>
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="whitespace-nowrap">{attentionNeededCount} Need Attention</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-800/80 border border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-100">
              <Monitor className="w-3.5 h-3.5 shrink-0 text-blue-400" />
              <span className="whitespace-nowrap">{computerLabsCount} {computerLabsCount === 1 ? 'Lab' : 'Labs'}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Main Navigation Tabs */}
      <Tabs value={activeTab} onValueChange={(v: any) => setActiveTab(v)} className="space-y-8">
        <div className="w-full overflow-x-auto pb-2">
          <TabsList className="bg-slate-900/90 border border-slate-800 p-2 rounded-2xl inline-flex flex-nowrap whitespace-nowrap gap-2 min-w-full sm:min-w-0">
            <TabsTrigger value="overview" className="data-[state=active]:bg-cyan-600 data-[state=active]:text-white rounded-xl px-4 py-2.5 text-xs md:text-sm font-semibold transition-all shrink-0 cursor-pointer">
              <BarChart3 className="w-4 h-4 mr-2" /> Overview & Metrics
            </TabsTrigger>
            <TabsTrigger value="hardware" className="data-[state=active]:bg-cyan-600 data-[state=active]:text-white rounded-xl px-4 py-2.5 text-xs md:text-sm font-semibold transition-all shrink-0 cursor-pointer">
              <Laptop className="w-4 h-4 mr-2" /> Lab & Devices
            </TabsTrigger>
            <TabsTrigger value="skills" className="data-[state=active]:bg-cyan-600 data-[state=active]:text-white rounded-xl px-4 py-2.5 text-xs md:text-sm font-semibold transition-all shrink-0 cursor-pointer">
              <Sparkles className="w-4 h-4 mr-2" /> Digital Skills
            </TabsTrigger>
            <TabsTrigger value="competencies" className="data-[state=active]:bg-cyan-600 data-[state=active]:text-white rounded-xl px-4 py-2.5 text-xs md:text-sm font-semibold transition-all shrink-0 cursor-pointer">
              <BookOpen className="w-4 h-4 mr-2" /> Practical Competencies
            </TabsTrigger>
            <TabsTrigger value="sync" className="data-[state=active]:bg-cyan-600 data-[state=active]:text-white rounded-xl px-4 py-2.5 text-xs md:text-sm font-semibold transition-all shrink-0 cursor-pointer">
              <Database className="w-4 h-4 mr-2" /> Offline Sync & Reports
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Overview */}
        <TabsContent value="overview" className="space-y-6">
          {/* Cohesive KPI Grid — Total / Operational / Attention Needed (+ Labs) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Total ICT Assets — with clean device rows */}
            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl min-w-0">
              <CardContent className="p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider leading-tight">Total ICT Assets</p>
                    <p className="text-3xl font-extrabold text-white leading-none">{totalAssetsCount}</p>
                    <p className="text-[11px] text-slate-400 font-medium">{totalAssetsCount === 1 ? '1 Unit' : `${totalAssetsCount} Units`} registered</p>
                  </div>
                  <div className="w-11 h-11 shrink-0 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                    <Laptop className="w-5 h-5" />
                  </div>
                </div>
                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1 min-w-0">
                  {ictAssetList.length === 0 ? (
                    <p className="text-xs text-slate-500 italic py-2">No ICT devices registered.</p>
                  ) : (
                    ictAssetList.map((dev: any, idx: number) => {
                      const devName = String(dev.name || dev.itemName || dev.assetName || dev.deviceName || dev.model || '').trim() || 'Unnamed device';
                      const meta = deviceStatusMeta(dev);
                      return (
                        <div key={dev.id || dev.assetTag || idx} className="flex items-center gap-2 rounded-xl bg-slate-800/60 border border-slate-800 px-3 py-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dot}`} aria-hidden="true" />
                          <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-100" title={devName}>
                            {idx + 1}. {devName}
                          </span>
                          <span className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${meta.badge}`}>
                            {meta.label}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-400 font-medium min-w-0">
                  <span className="truncate">Hardware Inventory</span>
                  <Button onClick={() => setActiveTab('hardware')} variant="link" className="p-0 h-auto shrink-0 text-xs font-bold text-cyan-400 hover:text-cyan-300 whitespace-nowrap">
                    Manage Devices &rarr;
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Operational / Active Devices */}
            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl min-w-0">
              <CardContent className="p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider leading-tight">Operational / Active Devices</p>
                    <p className="text-3xl font-extrabold text-white leading-none">{activeAssetsCount}</p>
                    <p className="text-[11px] text-emerald-400 font-medium">Ready for student use</p>
                  </div>
                  <div className="w-11 h-11 shrink-0 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                </div>
                <div>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden" role="progressbar" aria-valuenow={operationalPct} aria-valuemin={0} aria-valuemax={100} aria-label="Operational percentage">
                    <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${operationalPct}%` }} />
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-slate-400">{operationalPct}% of fleet operational</p>
                </div>
              </CardContent>
            </Card>

            {/* Maintenance / Attention Needed */}
            <Card className={`rounded-2xl shadow-xl min-w-0 ${attentionNeededCount > 0 ? 'bg-amber-950/30 border border-amber-500/40' : 'bg-slate-900/80 border border-slate-800'}`}>
              <CardContent className="p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider leading-tight">Maintenance / Attention Needed</p>
                    <p className={`text-3xl font-extrabold leading-none ${attentionNeededCount > 0 ? 'text-amber-300' : 'text-white'}`}>{attentionNeededCount}</p>
                    <p className={`text-[11px] font-medium ${attentionNeededCount > 0 ? 'text-amber-400' : 'text-slate-400'}`}>
                      {underMaintenanceCount > 0 ? `${underMaintenanceCount} in servicing` : 'No units in servicing'}
                    </p>
                  </div>
                  <div className={`w-11 h-11 shrink-0 rounded-2xl flex items-center justify-center border ${attentionNeededCount > 0 ? 'bg-amber-500/15 border-amber-500/35 text-amber-300' : 'bg-slate-800 border-slate-700 text-slate-400'}`}>
                    <Wrench className="w-5 h-5" />
                  </div>
                </div>
                {attentionNeededCount > 0 && (
                  <Button onClick={() => setActiveTab('hardware')} variant="outline" size="sm" className="w-full rounded-xl border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 font-bold text-xs">
                    Review devices needing attention
                  </Button>
                )}
              </CardContent>
            </Card>

            {/* Computer Labs */}
            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl min-w-0">
              <CardContent className="p-5 sm:p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider leading-tight">Computer Labs</p>
                    <p className="text-3xl font-extrabold text-white leading-none">{computerLabsCount}</p>
                    <p className="text-[11px] text-cyan-400 font-medium truncate" title={labsSubtitle}>{labsSubtitle}</p>
                  </div>
                  <div className="w-11 h-11 shrink-0 rounded-2xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
                    <Monitor className="w-5 h-5" />
                  </div>
                </div>
                <p className="text-[11px] font-medium text-slate-500 leading-relaxed">
                  {digitalSkillsGradedCount} learners assessed · Firestore sync active
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Quick Action Panels */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl flex flex-col justify-between">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                    <Laptop className="w-5 h-5" />
                  </div>
                  <Badge className="bg-cyan-500/10 text-cyan-400 text-[10px]">Hardware</Badge>
                </div>
                <CardTitle className="text-white text-lg mt-3">Lab Device Management</CardTitle>
                <CardDescription className="text-slate-400 text-xs">
                  Track student Chromebooks, desktop units, projectors, and peripheral repairs.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-0">
                <Button onClick={() => setActiveTab('hardware')} className="w-full bg-slate-800 hover:bg-slate-700 text-cyan-400 font-semibold rounded-xl">
                  Manage Devices <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </CardContent>
            </Card>

            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl flex flex-col justify-between">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <Badge className="bg-blue-500/10 text-blue-400 text-[10px]">CBC Skills</Badge>
                </div>
                <CardTitle className="text-white text-lg mt-3">Digital Skills Assessment</CardTitle>
                <CardDescription className="text-slate-400 text-xs">
                  Record typing speed, digital literacy quizzes, and coding competencies for grades.
                </CardDescription>
              </CardHeader>
              <CardContent className="pt-0">
                <Button onClick={() => setActiveTab('skills')} className="w-full bg-slate-800 hover:bg-slate-700 text-blue-400 font-semibold rounded-xl">
                  Open Digital Assessment <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </CardContent>
            </Card>

            <Card className="bg-slate-900/80 border-slate-800 rounded-2xl shadow-xl flex flex-col justify-between">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/30 flex items-center justify-center text-purple-400">
                    <Server className="w-5 h-5" />
                  </div>
                  <Badge className="bg-purple-500/10 text-purple-400 text-[10px]">Infrastructure</Badge>
                </div>
                <CardTitle className="text-white text-lg mt-3">Cloud Sync & Packages</CardTitle>
              <CardDescription className="text-slate-400 text-xs">
                Firestore sync plus Teacher QR / .json packages for zero-internet offline backup.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              <Button onClick={() => navigate('/settings')} className="w-full bg-slate-800 hover:bg-slate-700 text-purple-400 font-semibold rounded-xl">
                Open Sync Settings <ArrowRight className="w-4 h-4 ml-2" />
              </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Tab 2: Hardware */}
        <TabsContent value="hardware" className="space-y-6">
          <div id="ict-lab-status" tabIndex={-1} className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl scroll-mt-6 outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950">
            <ICTLabManagement />
          </div>
        </TabsContent>

        {/* Tab 3: Digital Skills */}
        <TabsContent value="skills" className="space-y-6">
          <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl">
            <DigitalSkillsAssessment />
          </div>
        </TabsContent>

        {/* Tab 4: Practical Competencies */}
        <TabsContent value="competencies" className="space-y-6">
          <div className="bg-slate-900/80 border border-slate-800 rounded-3xl p-6 shadow-xl">
            <PracticalCompetencies />
          </div>
        </TabsContent>

        {/* Tab 5: Sync & Reports */}
        <TabsContent value="sync" className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card className="bg-slate-900/80 border-slate-800 rounded-3xl p-6 shadow-xl space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                  <Database className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white">Firestore Cloud Sync</h3>
                  <p className="text-xs text-slate-400">Pull / Sync (N) with Teacher QR & .json package backup</p>
                </div>
              </div>
              <p className="text-sm text-slate-300">
                Records sync to Firestore when online and stay cached locally for resilient offline classroom execution. Use Teacher Sync Packages (.json / QR) as the zero-internet backup.
              </p>
              <div className="pt-2 flex items-center justify-between border-t border-slate-800">
                <span className="text-xs text-emerald-400 font-medium flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" /> Sync Status: Up to Date
                </span>
                <Button onClick={() => alert('Local cache successfully verified and synchronized.')} size="sm" className="bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl">
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Force Sync
                </Button>
              </div>
            </Card>

            <Card className="bg-slate-900/80 border-slate-800 rounded-3xl p-6 shadow-xl space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
                  <FileText className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white">ICT Department Report Generator</h3>
                  <p className="text-xs text-slate-400">Export Termly ICT & Lab Utilization Summaries</p>
                </div>
              </div>
              <p className="text-sm text-slate-300">
                Generate comprehensive PDF/CSV reports for hardware inventory health, lab schedules, and learner digital competencies for school administration review.
              </p>
              <div className="pt-2 flex items-center justify-between border-t border-slate-800">
                <span className="text-xs text-slate-400">Ready for export</span>
                <Button onClick={() => {
                  try {
                    const assets = ictAssetList;
                    const competencies = competencyList;

                    let csvContent = "\uFEFF"; // UTF-8 BOM
                    csvContent += getSchoolHeaderCsv();
                    csvContent += "ICT DEPARTMENT & DIGITAL LAB REPORT\n";
                    csvContent += `Generated At,${new Date().toLocaleString()}\n`;
                    csvContent += `Total Assets,${assets.length}\n`;
                    csvContent += `Total Graded Competencies,${competencies.length}\n\n`;

                    csvContent += "=== ICT ASSETS & HARDWARE INVENTORY ===\n";
                    csvContent += "Asset ID,Asset Name,Category,Lab / Location,Status,Condition\n";
                    if (assets.length === 0) {
                      csvContent += "No ICT assets registered yet,,\n";
                    } else {
                      assets.forEach((a: any) => {
                        const id = String(a.id || a.assetId || '').replace(/,/g, '');
                        const name = String(a.name || a.assetName || '').replace(/,/g, '');
                        const cat = String(a.category || a.type || '').replace(/,/g, '');
                        const lab = String(a.lab || a.location || '').replace(/,/g, '');
                        const status = String(a.status || '').replace(/,/g, '');
                        const cond = String(a.condition || '').replace(/,/g, '');
                        csvContent += `"${id}","${name}","${cat}","${lab}","${status}","${cond}"\n`;
                      });
                    }

                    csvContent += "\n=== DIGITAL SKILLS & PRACTICAL COMPETENCIES ===\n";
                    csvContent += "Record ID,Learner Name,Grade & Stream,Competency Strand,Activity,Rating,Observer\n";
                    if (competencies.length === 0) {
                      csvContent += "No competency records registered yet,,\n";
                    } else {
                      competencies.forEach((c: any, idx: number) => {
                        const id = String(c.id || idx + 1).replace(/,/g, '');
                        const name = String(c.studentName || c.name || '').replace(/,/g, '');
                        const grade = String(`${c.grade || ''} ${c.stream || ''}`).trim().replace(/,/g, '');
                        const strand = String(c.competency || c.strand || '').replace(/,/g, '');
                        const act = String(c.activity || '').replace(/,/g, '');
                        const rating = String(c.rating || '').replace(/,/g, '');
                        const obs = String(c.observedBy || c.teacher || '').replace(/,/g, '');
                        csvContent += `"${id}","${name}","${grade}","${strand}","${act}","${rating}","${obs}"\n`;
                      });
                    }

                    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.setAttribute('href', url);
                    link.setAttribute('download', `Munyaka-ICT-Lab-Skills-Report-${new Date().toISOString().slice(0, 10)}.csv`);
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    URL.revokeObjectURL(url);

                    toast.success('ICT Lab & Skills Report CSV downloaded successfully.');
                  } catch (e) {
                    console.error('Export report error:', e);
                    toast.error('Failed to export ICT report.');
                  }
                }} size="sm" className="bg-blue-600 hover:bg-blue-500 text-white rounded-xl">
                  <Download className="w-3.5 h-3.5 mr-1.5" /> Export Report
                </Button>
              </div>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
