import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { 
  Plus, Search, Filter, Download, Upload, Trash2, Edit, CheckCircle2, 
  UserCheck, ShieldAlert, Sparkles, ChevronDown, Check, Eye, MoreHorizontal,
  FileSpreadsheet, FileText, ArrowUpDown, RefreshCw, X, AlertCircle
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { showSuccess, showError } from '@/utils/toast';
import { CentralDataService } from '@/pages/CentralDataService';
import AddLearnerModal from '@/components/learners/AddLearnerModal';
import TransferInModal from '@/components/learners/TransferInModal';
import { getTeacherBoundClass, parseBoundClass } from '@/utils/teacherClassSync';

interface Learner {
  id: string | number;
  admissionNumber?: string;
  admissionNo?: string;
  admNo?: string;
  assessmentNumber?: string;
  assessmentNo?: string;
  birthCertNo?: string;
  fullName?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  grade?: string;
  gradeLevel?: string;
  stream?: string;
  gender?: string;
  parentName?: string;
  parentPhone?: string;
  feesBalance?: number;
  attendanceStatus?: string;
  [key: string]: any;
}

const STORAGE_KEYS = [
  'munyaka_learners',
  'school_learners_data',
  'students_data',
  'munyaka_students',
  'students'
];

const getStoredLearnersList = (): Learner[] => {
  try {
    for (const key of STORAGE_KEYS) {
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    }
  } catch (e) {
    console.error("Error reading stored learners", e);
  }
  return [];
};

export default function LearnersDirectory() {
  const { user } = useAuth();
  const location = useLocation() as any;
  const [learners, setLearners] = useState<Learner[]>(() => {
    return getStoredLearnersList();
  });
  const [searchQuery, setSearchQuery] = useState('');
  
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isTransferInModalOpen, setIsTransferInModalOpen] = useState(false);
  const [editingLearner, setEditingLearner] = useState<Learner | null>(null);

  // Check if current user is admin / owner / superadmin
  const isAdminOrOwner = useMemo(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const currentRole = String(
        user?.role || currentUserObj.role || currentUserObj.systemRole || localStorage.getItem('munyaka_current_auth_role') || ''
      ).toLowerCase().trim();
      
      const adminRoles = ['admin', 'super_admin', 'school_admin', 'owner', 'developer', 'superadmin'];
      if (adminRoles.includes(currentRole)) return true;

      // Also check if portalMode or auth indicates admin
      const portalMode = localStorage.getItem('munyaka_portal_mode') || localStorage.getItem('munyaka_active_portal');
      if (portalMode === 'admin' || portalMode === 'owner') return true;

      return false;
    } catch {
      return false;
    }
  }, [user]);

  const handleOpenTransferIn = () => {
    if (!isAdminOrOwner) {
      showError('Only School Administrators and Owners can transfer in learners.');
      return;
    }
    setIsTransferInModalOpen(true);
  };

  // Strict class lock for teachers (class_teacher / subject_teacher)
  const teacherBoundClass = useMemo(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const matchedStaffRecord = staffList.find((st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail);
      }) || {};
      return getTeacherBoundClass(currentUserObj, matchedStaffRecord);
    } catch {
      return null;
    }
  }, [user]);

  const isTeacherLocked = Boolean(teacherBoundClass);
  const boundClassParsed = useMemo(() => parseBoundClass(teacherBoundClass), [teacherBoundClass]);

  const [selectedGrade, setSelectedGrade] = useState<string>(() => {
    if (location.state?.grade) return String(location.state.grade);
    if (isTeacherLocked && boundClassParsed.grade) return `Grade ${boundClassParsed.grade}`;
    if (!isAdminOrOwner) return 'Grade 4';
    return 'all';
  });

  const [selectedStream, setSelectedStream] = useState<string>(() => {
    if (location.state?.stream) return String(location.state.stream);
    if (isTeacherLocked && boundClassParsed.stream) return boundClassParsed.stream;
    if (!isAdminOrOwner) return 'Yellow';
    return 'all';
  });
  const [selectedGender, setSelectedGender] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Auto-apply and lock class lock on mount & ensure state synchronization
  useEffect(() => {
    if (location.state?.grade) {
      setSelectedGrade(String(location.state.grade));
    }
    if (location.state?.stream) {
      setSelectedStream(String(location.state.stream));
    }
  }, [location.state]);

  useEffect(() => {
    if (isTeacherLocked && boundClassParsed.grade) {
      setSelectedGrade(`Grade ${boundClassParsed.grade}`);
      if (boundClassParsed.stream) {
        setSelectedStream(boundClassParsed.stream);
      }
    } else if (!isAdminOrOwner && !location.state?.grade) {
      setSelectedGrade('Grade 4');
      setSelectedStream('Yellow');
    }
  }, [isTeacherLocked, boundClassParsed.grade, boundClassParsed.stream, isAdminOrOwner, location.state]);

  // Load and subscribe to central learners db
  useEffect(() => {
    const loadData = () => {
      const list = getStoredLearnersList();
      if (list.length > 0) {
        setLearners(list);
      } else {
        const centralLearners = CentralDataService.getLearners();
        if (Array.isArray(centralLearners) && centralLearners.length > 0) {
          setLearners(centralLearners);
        }
      }
    };
    loadData();

    const handleStorageChange = () => loadData();
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka_learners_updated', handleStorageChange);
    window.addEventListener('munyaka:data-changed', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka_learners_updated', handleStorageChange);
      window.removeEventListener('munyaka:data-changed', handleStorageChange);
    };
  }, []);

  // Filtered learners with strict normalization matching ("grade 4" / "yellow")
  const filteredLearners = useMemo(() => {
    return learners.filter(l => {
      const fullName = (l.fullName || l.name || `${l.firstName || ''} ${l.lastName || ''}`).toLowerCase();
      const adm = (l.admissionNumber || l.admissionNo || l.admNo || '').toLowerCase();
      const assess = (l.assessmentNumber || l.assessmentNo || l.birthCertNo || '').toLowerCase();
      const query = searchQuery.toLowerCase().trim();

      const matchesSearch = !query || fullName.includes(query) || adm.includes(query) || assess.includes(query);
      
      const gradeVal = String(l.grade || l.gradeLevel || '').toLowerCase().trim();
      const streamVal = String(l.stream || '').toLowerCase().trim();

      const normSelectedGrade = String(selectedGrade === 'all' ? '' : selectedGrade).toLowerCase().replace(/^grade\s*/, '').trim();
      const normSelectedStream = String(selectedStream === 'all' ? '' : selectedStream).toLowerCase().trim();
      const normStudentGrade = gradeVal.replace(/^grade\s*/, '').trim();

      const matchesGrade = selectedGrade === 'all' || normStudentGrade === normSelectedGrade || gradeVal === selectedGrade.toLowerCase();
      const matchesStream = selectedStream === 'all' || streamVal === normSelectedStream || streamVal === selectedStream.toLowerCase();

      const genderVal = (l.gender || '').toLowerCase();
      const matchesGender = selectedGender === 'all' || genderVal === selectedGender.toLowerCase();

      return matchesSearch && matchesGrade && matchesStream && matchesGender;
    });
  }, [learners, searchQuery, selectedGrade, selectedStream, selectedGender]);

  const gradesList = useMemo(() => {
    const set = new Set<string>();
    learners.forEach(l => {
      if (l.grade) set.add(l.grade);
      if (l.gradeLevel) set.add(l.gradeLevel);
    });
    return Array.from(set).sort();
  }, [learners]);

  const streamsList = useMemo(() => {
    const set = new Set<string>();
    learners.forEach(l => {
      if (l.stream) set.add(l.stream);
    });
    return Array.from(set).sort();
  }, [learners]);

  const handleDeleteLearner = (id: string | number) => {
    if (!isAdminOrOwner) {
      showError('Only administrators can delete learners.');
      return;
    }
    if (confirm('Are you sure you want to delete this learner?')) {
      const updated = learners.filter(l => l.id !== id);
      setLearners(updated);
      for (const key of STORAGE_KEYS) {
        localStorage.setItem(key, JSON.stringify(updated));
      }
      CentralDataService.saveLearners(updated);
      window.dispatchEvent(new Event('munyaka_learners_updated'));
      window.dispatchEvent(new Event('munyaka:data-changed'));
      showSuccess('Learner deleted successfully.');
    }
  };

  const handleBulkDelete = () => {
    if (!isAdminOrOwner) {
      showError('Only administrators can delete learners.');
      return;
    }
    if (selectedIds.length === 0) return;
    if (confirm(`Are you sure you want to delete ${selectedIds.length} selected learners?`)) {
      const updated = learners.filter(l => !selectedIds.includes(String(l.id)));
      setLearners(updated);
      for (const key of STORAGE_KEYS) {
        localStorage.setItem(key, JSON.stringify(updated));
      }
      CentralDataService.saveLearners(updated);
      setSelectedIds([]);
      window.dispatchEvent(new Event('munyaka_learners_updated'));
      window.dispatchEvent(new Event('munyaka:data-changed'));
      showSuccess('Selected learners deleted successfully.');
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-gradient-to-r from-emerald-800 to-teal-900 text-white p-6 rounded-2xl shadow-xl">
        <div>
          <div className="flex items-center gap-2">
            <span className="bg-emerald-500/30 text-emerald-200 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider">
              CBC Registry
            </span>
            {isTeacherLocked && (
              <span className="bg-amber-500/30 text-amber-200 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider flex items-center gap-1">
                <ShieldAlert className="h-3 w-3" /> Homeroom Locked
              </span>
            )}
          </div>
          <h1 className="text-3xl font-black mt-2 tracking-tight">Learners Directory</h1>
          <p className="text-emerald-100 text-sm mt-1">
            Manage school-wide learners, admissions, CBC streams, and records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {isAdminOrOwner && (
            <>
              <Button 
                onClick={() => setIsAddModalOpen(true)}
                className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold shadow-lg"
              >
                <Plus className="h-4 w-4 mr-2" /> Register Learner
              </Button>
              <Button 
                onClick={handleOpenTransferIn}
                variant="outline"
                className="bg-white/10 hover:bg-white/20 text-white border-white/20 font-semibold"
              >
                <Upload className="h-4 w-4 mr-2" /> Transfer In
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <Card className="border-slate-200 shadow-sm">
        <CardContent className="p-4 sm:p-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {/* Search */}
            <div className="lg:col-span-2 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search by name, adm no, or assessment no..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9 bg-slate-50/50 border-slate-200"
              />
            </div>

            {/* Grade Filter */}
            <div>
              <Select 
                value={selectedGrade} 
                onValueChange={setSelectedGrade}
                disabled={isTeacherLocked}
              >
                <SelectTrigger className="bg-slate-50/50 border-slate-200">
                  <SelectValue placeholder="All Grades" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Grades</SelectItem>
                  {gradesList.map(g => (
                    <SelectItem key={g} value={g}>{g}</SelectItem>
                  ))}
                  {!gradesList.includes('Grade 4') && <SelectItem value="Grade 4">Grade 4</SelectItem>}
                </SelectContent>
              </Select>
            </div>

            {/* Stream Filter */}
            <div>
              <Select 
                value={selectedStream} 
                onValueChange={setSelectedStream}
                disabled={isTeacherLocked}
              >
                <SelectTrigger className="bg-slate-50/50 border-slate-200">
                  <SelectValue placeholder="All Streams" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Streams</SelectItem>
                  {streamsList.map(s => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                  {!streamsList.includes('Yellow') && <SelectItem value="Yellow">Yellow</SelectItem>}
                </SelectContent>
              </Select>
            </div>

            {/* Gender Filter */}
            <div>
              <Select value={selectedGender} onValueChange={setSelectedGender}>
                <SelectTrigger className="bg-slate-50/50 border-slate-200">
                  <SelectValue placeholder="Gender" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Genders</SelectItem>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Bulk Actions Bar */}
          {selectedIds.length > 0 && isAdminOrOwner && (
            <div className="mt-4 pt-4 border-t border-slate-100 flex items-center justify-between bg-slate-50 p-3 rounded-lg">
              <span className="text-sm font-semibold text-slate-700">
                {selectedIds.length} learner(s) selected
              </span>
              <Button 
                variant="destructive" 
                size="sm" 
                onClick={handleBulkDelete}
                className="font-bold gap-2"
              >
                <Trash2 className="h-4 w-4" /> Delete Selected
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Learners Table */}
      <Card className="border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-xs font-bold text-slate-600 uppercase tracking-wider">
                {isAdminOrOwner && (
                  <th className="p-4 w-12 text-center">
                    <Checkbox 
                      checked={selectedIds.length > 0 && selectedIds.length === filteredLearners.length}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setSelectedIds(filteredLearners.map(l => String(l.id)));
                        } else {
                          setSelectedIds([]);
                        }
                      }}
                    />
                  </th>
                )}
                <th className="p-4">Admission / Assessment No.</th>
                <th className="p-4">Learner Full Name</th>
                <th className="p-4">Grade & Stream</th>
                <th className="p-4">Gender</th>
                <th className="p-4">Parent / Guardian</th>
                <th className="p-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredLearners.length === 0 ? (
                <tr>
                  <td colSpan={isAdminOrOwner ? 7 : 6} className="text-center py-12 text-slate-500">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <div className="h-12 w-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400">
                        <Search className="h-6 w-6" />
                      </div>
                      <p className="font-semibold text-base text-slate-700">No learners found</p>
                      <p className="text-xs text-slate-400 max-w-sm">
                        {isTeacherLocked 
                          ? `No learners found matching your assigned homeroom (${selectedGrade} ${selectedStream}).`
                          : 'Try adjusting your search query or class filters.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredLearners.map((learner) => {
                  const idStr = String(learner.id);
                  const isChecked = selectedIds.includes(idStr);
                  const fullName = learner.fullName || learner.name || `${learner.firstName || ''} ${learner.lastName || ''}`;
                  const admNo = learner.admissionNumber || learner.admissionNo || learner.admNo || `ADM-${learner.id}`;
                  const grade = learner.grade || learner.gradeLevel || 'Grade 4';
                  const stream = learner.stream || 'Yellow';

                  return (
                    <tr key={learner.id} className="hover:bg-slate-50/80 transition-colors">
                      {isAdminOrOwner && (
                        <td className="p-4 text-center">
                          <Checkbox 
                            checked={isChecked}
                            onCheckedChange={(checked) => {
                              if (checked) {
                                setSelectedIds(prev => [...prev, idStr]);
                              } else {
                                setSelectedIds(prev => prev.filter(i => i !== idStr));
                              }
                            }}
                          />
                        </td>
                      )}
                      <td className="p-4 font-mono font-bold text-slate-700">
                        {admNo}
                        {learner.assessmentNumber && (
                          <span className="block text-xs font-normal text-slate-400">
                            Assessment: {learner.assessmentNumber}
                          </span>
                        )}
                      </td>
                      <td className="p-4 font-bold text-slate-900">
                        {fullName}
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="secondary" className="font-bold bg-emerald-50 text-emerald-800 border-emerald-200">
                            {grade}
                          </Badge>
                          <Badge variant="outline" className="font-semibold text-slate-600">
                            {stream}
                          </Badge>
                        </div>
                      </td>
                      <td className="p-4 text-slate-600 capitalize">
                        {learner.gender || '—'}
                      </td>
                      <td className="p-4 text-slate-600">
                        <div>{learner.parentName || '—'}</div>
                        {learner.parentPhone && (
                          <div className="text-xs text-slate-400 font-mono">{learner.parentPhone}</div>
                        )}
                      </td>
                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => window.location.hash = `/learners/${learner.id}`}
                            className="text-slate-600 hover:text-emerald-700 hover:bg-emerald-50"
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {isAdminOrOwner && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDeleteLearner(learner.id)}
                              className="text-slate-400 hover:text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Add Learner Modal */}
      {isAddModalOpen && (
        <AddLearnerModal 
          isOpen={isAddModalOpen} 
          onClose={() => setIsAddModalOpen(false)} 
          onSuccess={() => {
            const list = getStoredLearnersList();
            setLearners(list);
          }}
        />
      )}

      {/* Transfer In Modal */}
      {isTransferInModalOpen && (
        <TransferInModal 
          isOpen={isTransferInModalOpen} 
          onClose={() => setIsTransferInModalOpen(false)} 
          onSuccess={() => {
            const list = getStoredLearnersList();
            setLearners(list);
          }}
        />
      )}
    </div>
  );
}
