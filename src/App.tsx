import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Technician,
  TechnicianSchedule,
  SchedulePeriod,
  OffRequest,
  ShiftType,
  GeneratorOptions,
  AppUser,
  Atestado,
  BancoHorasRecord
} from './types';
import { INITIAL_TECHNICIANS } from './data/defaultTechnicians';
import { OFFICIAL_TECHNICIANS, OFFICIAL_SHIFTS_BY_TECH_NAME } from './data/officialScheduleNovDez';
import { generateDateRange, getCurrentAndNextMonthKeys, MONTHS_PT, isSaturday, isSunday, parseDateKey, formatDateKey } from './utils/dateUtils';
import { generateSchedule, enforce5x2CoverageRules } from './utils/scheduler';
import { validateSchedule, checkCltConsecutiveWorkViolation, isOffShift, isWorkingShift } from './utils/validator';
import { exportScheduleToExcel } from './utils/exportUtils';
import { parseScheduleFile, normalizeName } from './utils/csvScheduleParser';
import { Header } from './components/Header';
import { RosterTable } from './components/RosterTable';
import { DDDView } from './components/DDDView';
import { TechnicianView } from './components/TechnicianView';
import { ValidationReport } from './components/ValidationReport';
import { GeneratorModal } from './components/GeneratorModal';
import { OffRequestsModal } from './components/OffRequestsModal';
import { TeamManagementModal } from './components/TeamManagementModal';
import { WhatsAppModal } from './components/WhatsAppModal';
import { LoginModal } from './components/LoginModal';
import { AdminPendingAlert } from './components/AdminPendingAlert';
import { PendingRequestsNotificationWidget } from './components/PendingRequestsNotificationWidget';
import { WhatsAppPushAlertWidget } from './components/WhatsAppPushAlertWidget';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { AtestadoUploadModal } from './components/AtestadoUploadModal';
import { BancoHorasModal } from './components/BancoHorasModal';
import { BancoHorasView } from './components/BancoHorasView';
import { GestoresScheduleView, DEFAULT_GESTORES, GestorProfile } from './components/GestoresScheduleView';
import { normalizeBancoHorasRecord } from './utils/csvBancoHorasParser';
import { AlertTriangle, Check, X } from 'lucide-react';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import {
  auth,
  isFirebaseAdminEmail,
  signInWithGoogle,
  signOutFirebase
} from './firebase';
import {
  fetchAllSchedulesCloud,
  fetchAppDataStateCloud,
  fetchAppUsersCloud,
  fetchAtestadosCloud,
  fetchBancoHorasCloud,
  fetchGestoresProfilesCloud,
  fetchGestoresSchedulesCloud,
  fetchOffRequestsCloud,
  fetchTechniciansCloud,
  fetchWilliamEmailConfig,
  saveAllGestoresSchedulesCloud,
  saveAllSchedulesBatchCloud,
  saveAppDataStateCloud,
  saveAppUsersBatch,
  saveGestorMonthScheduleCloud,
  saveTechniciansBatch,
  saveTechMonthScheduleCloud,
  saveWilliamEmailConfig,
  subscribeAppDataStateCloud,
  AppDataStateSnapshot,
  createAtestadoCloud,
  createOffRequestCloud,
  deleteAllTeamSchedulesCloud,
  deleteAtestadoCloud,
  deleteOffRequestCloud,
  groupDaysByMonth,
  updateAppUserPinCloud,
  updateOffRequestStatusCloud
} from './services/firestoreService';

const STORAGE_KEY_TECHS = 'escalamaster_techs_v4';
const STORAGE_KEY_PERIOD = 'escalamaster_period_v2';
const STORAGE_KEY_SCHEDULE = 'escalamaster_schedule_v6';
const STORAGE_KEY_REQUESTS = 'escalamaster_requests_v2';
const STORAGE_KEY_USERS = 'escalamaster_users_v2';
const STORAGE_KEY_AUTH_USER = 'escalamaster_auth_user_v2';
const STORAGE_KEY_THEME = 'escalamaster_theme_v2';
const STORAGE_KEY_ATESTADOS = 'escalamaster_atestados_v1';
const STORAGE_KEY_BANCO_HORAS = 'escalamaster_banco_horas_v1';
const STORAGE_KEY_GESTORES_SCHEDULE = 'escalamaster_gestores_schedule_v1';
const STORAGE_KEY_GESTORES_PROFILES = 'escalamaster_gestores_profiles_v1';
const GESTOR_IDS = new Set(['gestor-rosemiro', 'gestor-william']);

export default function App() {
  const isSavingCloudRef = useRef(false);
  const schedulesRef = useRef<Record<string, TechnicianSchedule>>({});
  const techniciansRef = useRef<Technician[]>([]);
  const lastAppDataVersionRef = useRef<number>(0);
  const [isRefreshingSchedule, setIsRefreshingSchedule] = useState<boolean>(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firebaseAuthReady, setFirebaseAuthReady] = useState<boolean>(false);
  const [firebaseAuthLoading, setFirebaseAuthLoading] = useState<boolean>(false);
  const [firebaseAuthError, setFirebaseAuthError] = useState<string | null>(null);
  const [williamEmail, setWilliamEmail] = useState<string>('');

  // Dark Mode State (persisted to localStorage)
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_THEME);
      if (saved) return saved === 'dark';
    } catch (e) {
      console.error('Failed reading dark mode preference', e);
    }
    return false;
  });

  // Keep dark class on html / body in sync
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_THEME, darkMode ? 'dark' : 'light');
      if (darkMode) {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    } catch (e) {
      console.error('Failed saving dark mode preference', e);
    }
  }, [darkMode]);

  // 1. Period State: Always aligned to current month and next month (preserving saved regime)
  const [period, setPeriod] = useState<SchedulePeriod>(() => {
    const now = new Date();
    const curMonth = now.getMonth();
    const curYear = now.getFullYear();
    const nextDate = new Date(curYear, curMonth + 1, 1);
    const nextMonth = nextDate.getMonth();
    const nextYear = nextDate.getFullYear();
    const endOfNextMonth = new Date(curYear, curMonth + 2, 0);
    let savedRegime: '6x1' | '5x2' | undefined;
    try {
      const saved = localStorage.getItem(STORAGE_KEY_PERIOD);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.regime === '6x1' || parsed?.regime === '5x2') {
          savedRegime = parsed.regime;
        }
      }
    } catch (e) {
      console.error('Failed reading period from localStorage', e);
    }
    return {
      id: `period-${curYear}-${String(curMonth + 1).padStart(2, '0')}`,
      name: `${MONTHS_PT[curMonth]} e ${MONTHS_PT[nextMonth]} de ${curYear === nextYear ? curYear : `${curYear}/${nextYear}`}`,
      startMonth: curMonth,
      startYear: curYear,
      durationMonths: 2,
      regime: savedRegime,
      startDate: `${curYear}-${String(curMonth + 1).padStart(2, '0')}-01`,
      endDate: formatDateKey(endOfNextMonth),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  });

  // 2. Technicians State: Loaded and synchronized with official list
  const [technicians, setTechnicians] = useState<Technician[]>(() => {
    const officialMapById = new Map<string, Technician>(OFFICIAL_TECHNICIANS.map(t => [t.id, t]));
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TECHS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const updated = parsed.map((t: Technician) => {
            const official = officialMapById.get(t.id);
            if (official) {
              return {
                ...t,
                name: official.name,
                ddd: official.ddd,
                phone: official.phone,
                shiftHours: official.shiftHours
              };
            }
            return t;
          });
          return [...updated].sort((a: Technician, b: Technician) => a.name.localeCompare(b.name, 'pt-BR'));
        }
      }
    } catch (e) {
      console.error('Failed reading techs from localStorage', e);
    }
    return [...OFFICIAL_TECHNICIANS].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  });

  // 3. User Accounts with PIN (Default 1234)
  const [users, setUsers] = useState<AppUser[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_USERS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const parsedUsers = parsed.map((u: any) => {
            if (u.id === 'admin') {
              return { ...u, pin: '1638361983', primeiro_acesso: false, isFirstLogin: false };
            }
            return u;
          });
          const hasWilliam = parsedUsers.some((u: any) => u.id === 'william-laiate');
          if (!hasWilliam) {
            parsedUsers.push({
              id: 'william-laiate',
              name: 'William Rosalini Laiate',
              role: 'viewer',
              pin: '1234',
              primeiro_acesso: true,
              isFirstLogin: true
            });
          }
          return parsedUsers;
        }
      }
    } catch (e) {
      console.error('Failed reading users from localStorage', e);
    }

    // Default accounts: 1 Admin + William Rosalini Laiate (Viewer) + 1 for each Technician
    const adminUser: AppUser = {
      id: 'admin',
      name: 'Administrador / Gestor Geral',
      role: 'admin',
      pin: '1638361983',
      primeiro_acesso: false,
      isFirstLogin: false
    };

    const williamUser: AppUser = {
      id: 'william-laiate',
      name: 'William Rosalini Laiate',
      role: 'viewer',
      pin: '1234',
      primeiro_acesso: true,
      isFirstLogin: true
    };

    const techUsers: AppUser[] = INITIAL_TECHNICIANS.map(t => ({
      id: t.id,
      name: t.name,
      role: 'technician',
      pin: '1234',
      isFirstLogin: true,
      technicianId: t.id,
      ddd: t.ddd
    }));

    return [adminUser, williamUser, ...techUsers];
  });

  // Keep users list in sync with any technician additions or removals
  useEffect(() => {
    setUsers(prevUsers => {
      const existingUserMap = new Map<string, AppUser>(prevUsers.map(u => [u.id, u]));

      const admin: AppUser = {
        ...(existingUserMap.get('admin') || {}),
        id: 'admin',
        name: 'Administrador / Gestor Geral',
        role: 'admin',
        pin: '1638361983',
        primeiro_acesso: false,
        isFirstLogin: false
      };

      const william = existingUserMap.get('william-laiate') || {
        id: 'william-laiate',
        name: 'William Rosalini Laiate',
        role: 'viewer',
        pin: '1234',
        primeiro_acesso: true,
        isFirstLogin: true
      };

      const techUsers: AppUser[] = technicians.map(t => {
        const existing = existingUserMap.get(t.id);
        if (existing) {
          // Keep the existing user (and their password/PIN!)
          return {
            ...existing,
            name: t.name,
            ddd: t.ddd
          };
        }
        // New technician, default PIN
        return {
          id: t.id,
          name: t.name,
          role: 'technician',
          pin: '1234',
          isFirstLogin: true,
          technicianId: t.id,
          ddd: t.ddd
        };
      });

      return [admin, william, ...techUsers];
    });
    // Note: Initial sync and real-time updates are handled by Supabase
  }, [technicians]); // Removed setUsers dependency to prevent loops, but keep technicians as dependency

  // Current Logged In User
  const [currentUser, setCurrentUser] = useState<AppUser | null>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_AUTH_USER);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed reading auth user from localStorage', e);
    }
    return null; // Will show LoginModal on first visit
  });

  // 4. Off Requests State
  const [offRequests, setOffRequests] = useState<OffRequest[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_REQUESTS);
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error('Failed reading requests from localStorage', e);
    }
    return [
      {
        id: 'req-sample-1',
        technicianId: 'tech-13-1', // AYRTON CESAR
        date: '2026-11-14',
        reasonCategory: 'casamento',
        notes: ['Casamento de familiar', 'Necessita folga no sábado'],
        priority: 'alta',
        createdAt: new Date().toISOString(),
        status: 'atendido'
      },
      {
        id: 'req-sample-2',
        technicianId: 'tech-19-1', // ANDRE LUIZ
        date: '2026-11-21',
        reasonCategory: 'pessoal',
        notes: ['Compromisso familiar agendado'],
        priority: 'media',
        createdAt: new Date().toISOString(),
        status: 'atendido'
      }
    ];
  });

  // Helper to generate complete official schedule for all 19 technicians
  const getOfficialScheduleMap = (): Record<string, TechnicianSchedule> => {
    const officialSched: Record<string, TechnicianSchedule> = {};
    for (const tech of OFFICIAL_TECHNICIANS) {
      const techShifts = OFFICIAL_SHIFTS_BY_TECH_NAME[tech.id] ||
                         OFFICIAL_SHIFTS_BY_TECH_NAME[tech.name] ||
                         OFFICIAL_SHIFTS_BY_TECH_NAME[tech.name.toUpperCase()] ||
                         {};
      officialSched[tech.id] = { technicianId: tech.id, days: {} };
      for (const [dateStr, shiftCode] of Object.entries(techShifts)) {
        if (dateStr.slice(0, 7) >= '2026-11') {
          officialSched[tech.id].days[dateStr] = {
            date: dateStr,
            shift: shiftCode,
            manualOverride: true,
            notes: tech.shiftHours
          };
        }
      }
    }
    return officialSched;
  };

  // 5. Schedules State
  const [schedules, setSchedules] = useState<Record<string, TechnicianSchedule>>(() => {
    const officialSched = getOfficialScheduleMap();
    try {
      const saved = localStorage.getItem(STORAGE_KEY_SCHEDULE);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Object.keys(parsed).length > 0) {
          const merged = { ...officialSched };
          for (const [techId, techSched] of Object.entries(parsed)) {
            if (techSched && (techSched as any).days && Object.keys((techSched as any).days).length > 0) {
              const cleanedDays: Record<string, any> = {};
              for (const [d, dayObj] of Object.entries((techSched as any).days)) {
                if (d && d.length === 10 && d.slice(0, 7) >= '2026-11') {
                  cleanedDays[d] = dayObj;
                }
              }
              merged[techId] = { ...(techSched as any), days: cleanedDays };
            }
          }
          return merged;
        }
      }
    } catch (e) {
      console.error('Failed reading schedules from localStorage', e);
    }
    return officialSched;
  });

  // 6. Generate Dynamic Date Array: Strictly current month and next month
  const dates = useMemo(() => {
    const now = new Date();
    return generateDateRange(now.getFullYear(), now.getMonth(), 2);
  }, []);

  // Active View Tab: Viewer defaults to 'analytics', technicians to 'individual', admin to 'matrix'
  const [activeTab, setActiveTab] = useState<'matrix' | 'by_ddd' | 'individual' | 'audit' | 'whatsapp_push' | 'analytics' | 'banco_horas' | 'gestores'>(() => {
    if (
      currentUser?.role === 'viewer' ||
      (currentUser?.role as any) === 'leader' ||
      currentUser?.id === 'william-laiate' ||
      currentUser?.id === 'leader_william.rosalini.laiate'
    ) {
      return 'analytics';
    }
    if (currentUser?.role === 'technician' || (currentUser?.role as any) === 'tecnico') {
      return 'individual';
    }
    return 'matrix';
  });

  // Shared Global Selection States for Collaborator and Month
  const [selectedTechId, setSelectedTechId] = useState<string>('tech-14-1');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getCurrentAndNextMonthKeys()[0]);

  // Modals
  const [isGeneratorOpen, setIsGeneratorOpen] = useState(false);
  const [isRequestsOpen, setIsRequestsOpen] = useState(false);
  const [isTeamOpen, setIsTeamOpen] = useState(false);
  const [isWhatsAppOpen, setIsWhatsAppOpen] = useState(false);
  const [selectedTechForRequests, setSelectedTechForRequests] = useState<string | undefined>(undefined);
  const [isAtestadoModalOpen, setIsAtestadoModalOpen] = useState(false);
  const [isBancoHorasModalOpen, setIsBancoHorasModalOpen] = useState(false);
  const [techForAtestado, setTechForAtestado] = useState<Technician | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Banco de Horas State (Persisted locally and synced with Supabase)
  const [bancoHorasRecords, setBancoHorasRecords] = useState<BancoHorasRecord[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_BANCO_HORAS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Failed reading banco_horas from localStorage', e);
    }
    return [];
  });

  const safeSetStorageItem = useCallback((key: string, value: string): boolean => {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      // If quota exceeded, purge heavy atestado base64 cache first and retry
      try {
        const savedAtestados = localStorage.getItem(STORAGE_KEY_ATESTADOS);
        if (savedAtestados) {
          const parsed = JSON.parse(savedAtestados);
          if (Array.isArray(parsed)) {
            const lightweight = parsed.map((a: any) => ({ ...a, fileData: '' }));
            localStorage.setItem(STORAGE_KEY_ATESTADOS, JSON.stringify(lightweight));
          } else {
            localStorage.removeItem(STORAGE_KEY_ATESTADOS);
          }
        }
        if (key !== STORAGE_KEY_ATESTADOS) {
          localStorage.setItem(key, value);
        }
        return true;
      } catch {
        return false;
      }
    }
  }, []);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_BANCO_HORAS, JSON.stringify(bancoHorasRecords));
  }, [bancoHorasRecords, safeSetStorageItem]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(prev => (prev === msg ? null : prev));
    }, 4500);
  }, []);

  // Atestados State (Persisted locally as lightweight metadata and synced with Supabase)
  const [atestados, setAtestados] = useState<Atestado[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_ATESTADOS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          if (saved.length > 250000) {
            const lightweight = parsed.map((a: any) => ({ ...a, fileData: '' }));
            try {
              localStorage.setItem(STORAGE_KEY_ATESTADOS, JSON.stringify(lightweight));
            } catch {
              localStorage.removeItem(STORAGE_KEY_ATESTADOS);
            }
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn('Failed reading atestados from localStorage', e);
    }
    return [];
  });

  // Persistence Effects
  useEffect(() => {
    try {
      const serialized = JSON.stringify(atestados);
      // Only keep inline fileData in localStorage if total cache stays tiny (< 250 KB)
      if (serialized.length <= 250000) {
        if (!safeSetStorageItem(STORAGE_KEY_ATESTADOS, serialized)) {
          const lightweight = atestados.map(a => ({ ...a, fileData: '' }));
          safeSetStorageItem(STORAGE_KEY_ATESTADOS, JSON.stringify(lightweight));
        }
      } else {
        const lightweight = atestados.map(a => ({ ...a, fileData: '' }));
        safeSetStorageItem(STORAGE_KEY_ATESTADOS, JSON.stringify(lightweight));
      }
    } catch {
      try {
        localStorage.removeItem(STORAGE_KEY_ATESTADOS);
      } catch {
        // ignore storage cleanup errors
      }
    }
  }, [atestados, safeSetStorageItem]);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_TECHS, JSON.stringify(technicians));
  }, [technicians, safeSetStorageItem]);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_USERS, JSON.stringify(users));
  }, [users, safeSetStorageItem]);

  useEffect(() => {
    try {
      if (currentUser) {
        safeSetStorageItem(STORAGE_KEY_AUTH_USER, JSON.stringify(currentUser));
      } else {
        localStorage.removeItem(STORAGE_KEY_AUTH_USER);
      }
    } catch (e) {
      console.warn('Failed to save auth user', e);
    }
  }, [currentUser, safeSetStorageItem]);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_PERIOD, JSON.stringify(period));
  }, [period, safeSetStorageItem]);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_REQUESTS, JSON.stringify(offRequests));
  }, [offRequests, safeSetStorageItem]);

  useEffect(() => {
    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(schedules));
  }, [schedules, safeSetStorageItem]);


  // Real-time Validation Audit
  const auditResult = useMemo(() => {
    return validateSchedule(technicians, schedules, dates, offRequests);
  }, [technicians, schedules, dates, offRequests]);

  // Pending Off Requests
  const pendingRequests = useMemo(() => {
    return offRequests.filter(r => r.status === 'pendente');
  }, [offRequests]);

  // Normalize folga records from Supabase
  const normalizeFolga = useCallback((row: any): OffRequest => ({
    id: String(row.id || `req-${Date.now()}`),
    technicianId: String(row.id_usuario || row.technicianId || row.technician_id || ''),
    date: String(row.data_desejada || row.date || ''),
    reasonCategory: (row.motivo || row.reasonCategory || 'pessoal') as any,
    notes: Array.isArray(row.notes)
      ? row.notes
      : typeof row.observacoes === 'string'
      ? row.observacoes.split(' | ').filter(Boolean)
      : Array.isArray(row.observacoes)
      ? row.observacoes
      : [row.motivo || row.observacoes || row.notes || 'Solicitação de folga'],
    priority: (row.priority || 'alta') as any,
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
    status: (row.status === 'aprovado' || row.status === 'atendido')
      ? 'aprovado'
      : (row.status === 'reprovado' || row.status === 'recusado')
      ? 'reprovado'
      : 'pendente'
  }), []);

  // Keep schedulesRef always synced with latest schedules for targeted month writes
  useEffect(() => {
    schedulesRef.current = schedules;
  }, [schedules]);

  // Firebase Auth state listener
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      setFirebaseAuthReady(true);
      if (fbUser?.emailVerified && isFirebaseAdminEmail(fbUser.email)) {
        setCurrentUser((curr) => {
          if (curr) return curr;
          const adminProfile: AppUser = {
            id: 'admin',
            name: 'Administrador / Gestor Geral',
            role: 'admin',
            pin: '1638361983',
            primeiro_acesso: false,
            isFirstLogin: false,
          };
          return adminProfile;
        });
      }
    });
    return () => unsubscribe();
  }, []);

  // Busca e sincronização do Banco de Horas do Firebase Firestore
  const fetchBancoHoras = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const bhData = await fetchBancoHorasCloud();
      if (bhData && bhData.length > 0) {
        const normalized = bhData.map(normalizeBancoHorasRecord);
        setBancoHorasRecords(normalized);
        safeSetStorageItem(STORAGE_KEY_BANCO_HORAS, JSON.stringify(normalized));
      }
    } catch (err) {
      console.warn('Erro ao buscar bancoHoras no Firebase:', err);
    }
  }, [safeSetStorageItem]);

  // Ouvinte global para atualização instantânea sem F5
  useEffect(() => {
    const handleBancoHorasUpdated = () => {
      fetchBancoHoras();
    };
    window.addEventListener('banco-horas-updated', handleBancoHorasUpdated);
    return () => {
      window.removeEventListener('banco-horas-updated', handleBancoHorasUpdated);
    };
  }, [fetchBancoHoras]);

  // Keep techniciansRef synced for fresh appData/state writes
  useEffect(() => {
    techniciansRef.current = technicians;
  }, [technicians]);

  // Apply a cloud appData/state snapshot to React state + localStorage (cloud always wins over stale cache)
  const applyAppDataSnapshot = useCallback((snapshot: AppDataStateSnapshot) => {
    if (snapshot.version && snapshot.version === lastAppDataVersionRef.current) {
      return;
    }
    if (snapshot.version) {
      lastAppDataVersionRef.current = snapshot.version;
    }

    if (snapshot.technicians && snapshot.technicians.length > 0) {
      const sortedCloudTechs = [...snapshot.technicians].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      setTechnicians(prev => {
        const prevMap = new Map(prev.map(t => [t.id, t]));
        const merged = sortedCloudTechs.map(ct => ({
          ...(prevMap.get(ct.id) || {}),
          ...ct,
        }));
        safeSetStorageItem(STORAGE_KEY_TECHS, JSON.stringify(merged));
        return merged;
      });
    }

    const cloudScheds = snapshot.schedules || {};
    const filteredCloud: Record<string, TechnicianSchedule> = {};
    for (const [techId, sched] of Object.entries(cloudScheds)) {
      if (GESTOR_IDS.has(techId)) continue;
      filteredCloud[techId] = {
        technicianId: techId,
        days: { ...(sched?.days || {}) },
      };
    }

    setSchedules(filteredCloud);
    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(filteredCloud));

    if (snapshot.regime === '5x2' || snapshot.regime === '6x1') {
      setPeriod(p => {
        const updated = { ...p, regime: snapshot.regime };
        safeSetStorageItem(STORAGE_KEY_PERIOD, JSON.stringify(updated));
        return updated;
      });
    }
  }, [safeSetStorageItem]);

  // Force refresh schedule directly from Firebase Firestore (appData/state with fallback to schedules collection)
  const handleRefreshScheduleFromCloud = useCallback(async () => {
    if (!auth.currentUser) {
      showToast('⚠️ Conecte-se com Google (Firebase) para atualizar a escala da nuvem.');
      return;
    }
    setIsRefreshingSchedule(true);
    try {
      const snapshot = await fetchAppDataStateCloud();
      if (snapshot && Object.keys(snapshot.schedules || {}).length > 0) {
        // Force apply even if version matches when user explicitly presses refresh
        lastAppDataVersionRef.current = 0;
        applyAppDataSnapshot(snapshot);
      } else {
        const { schedules: cloudSchedules, detectedRegime } = await fetchAllSchedulesCloud();
        if (Object.keys(cloudSchedules).length > 0) {
          setSchedules(cloudSchedules);
          safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(cloudSchedules));
          if (detectedRegime) {
            setPeriod(p => ({ ...p, regime: detectedRegime }));
          }
        }
      }
      await fetchBancoHoras();
      showToast('✅ Escala atualizada com os dados mais recentes do Firebase!');
    } catch (err) {
      console.warn('Erro ao atualizar escala do Firebase:', err);
      showToast('⚠️ Não foi possível atualizar do Firebase agora. Tente novamente.');
    } finally {
      setIsRefreshingSchedule(false);
    }
  }, [applyAppDataSnapshot, fetchBancoHoras, safeSetStorageItem, showToast]);

  // Initial Firebase Firestore data load + real-time single-document onSnapshot listener on appData/state
  useEffect(() => {
    if (!firebaseAuthReady || !firebaseUser) return;

    const fbIsAdmin = Boolean(firebaseUser.emailVerified && isFirebaseAdminEmail(firebaseUser.email));
    let cancelled = false;

    const fetchData = async () => {
      try {
        // 1. Always fetch appData/state first so cloud state overwrites stale local cache
        const cloudState = await fetchAppDataStateCloud();
        if (!cancelled && cloudState && Object.keys(cloudState.schedules || {}).length > 0) {
          applyAppDataSnapshot(cloudState);
        }

        // 2. Technicians roster (keeps private phone/notes for Admin if stored separately)
        const cloudTechs = await fetchTechniciansCloud();
        if (!cancelled && cloudTechs && cloudTechs.length > 0) {
          const sortedTechs = [...cloudTechs].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
          setTechnicians(sortedTechs);
          safeSetStorageItem(STORAGE_KEY_TECHS, JSON.stringify(sortedTechs));
        } else if (!cancelled && fbIsAdmin) {
          await saveTechniciansBatch(techniciansRef.current);
        }

        // 3. App Users (PIN metadata, scoped strictly by owner or Admin)
        try {
          const cloudUsers = await fetchAppUsersCloud(fbIsAdmin, firebaseUser.uid);
          if (!cancelled && cloudUsers.length > 0) {
            setUsers((prev) => {
              const map = new Map<string, AppUser>(prev.map((u) => [u.id, u]));
              cloudUsers.forEach((u) => map.set(u.id, u));
              map.set('admin', {
                id: 'admin',
                name: 'Administrador / Gestor Geral',
                role: 'admin',
                pin: '1638361983',
                primeiro_acesso: false,
                isFirstLogin: false,
              });
              return Array.from(map.values());
            });
          } else if (!cancelled && fbIsAdmin) {
            await saveAppUsersBatch(users);
          }
        } catch (uErr) {
          console.warn('Aviso ao carregar appUsers do Firebase:', uErr);
        }

        // 4. Off Requests & Atestados (strictly isolated to owner or Admin)
        try {
          const cloudRequests = await fetchOffRequestsCloud(fbIsAdmin, firebaseUser.uid);
          if (!cancelled) setOffRequests(cloudRequests);
        } catch (rErr) {
          console.warn('Aviso ao carregar offRequests do Firebase:', rErr);
        }

        try {
          const cloudAtestados = await fetchAtestadosCloud(fbIsAdmin, firebaseUser.uid);
          if (!cancelled) setAtestados(cloudAtestados);
        } catch (aErr) {
          console.warn('Aviso ao carregar atestados do Firebase:', aErr);
        }

        // 5. Banco de Horas
        await fetchBancoHoras();

        // 6. Fallback when appData/state does not exist yet: load from schedules collection and seed appData/state if Admin
        if (!cancelled && (!cloudState || Object.keys(cloudState.schedules || {}).length === 0)) {
          const { schedules: cloudSchedules, detectedRegime } = await fetchAllSchedulesCloud();
          const finalRegime: '5x2' | '6x1' = detectedRegime || (period.regime === '6x1' ? '6x1' : '5x2');
          if (Object.keys(cloudSchedules).length > 0) {
            const cleanCloud: Record<string, TechnicianSchedule> = {};
            for (const [techId, sched] of Object.entries(cloudSchedules)) {
              if (GESTOR_IDS.has(techId)) continue;
              cleanCloud[techId] = sched;
            }
            setSchedules(cleanCloud);
            safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(cleanCloud));
            if (detectedRegime) {
              setPeriod((p) => ({ ...p, regime: detectedRegime }));
            }
            if (fbIsAdmin) {
              await saveAppDataStateCloud(cleanCloud, cloudTechs || techniciansRef.current, finalRegime);
            }
          } else if (fbIsAdmin) {
            await saveAppDataStateCloud(schedulesRef.current, techniciansRef.current, finalRegime);
          }
        }

        // 7. Admin-only William email allowlist config
        if (!cancelled && fbIsAdmin) {
          const savedEmail = await fetchWilliamEmailConfig();
          if (savedEmail) setWilliamEmail(savedEmail);
        }
      } catch (err) {
        console.warn('Erro ao carregar dados iniciais do Firebase Firestore:', err);
      }
    };

    fetchData();

    // Real-time listener on single document appData/state (1 read per change)
    const unsubscribeState = subscribeAppDataStateCloud(
      (snapshot) => {
        if (cancelled || isSavingCloudRef.current) return;
        applyAppDataSnapshot(snapshot);
      },
      (err) => {
        console.warn('Listener em tempo real appData/state avisou erro:', err);
      }
    );

    return () => {
      cancelled = true;
      unsubscribeState();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firebaseAuthReady, firebaseUser?.uid]);

  // Admin Pending Requests Alert Modal
  const [isAdminAlertOpen, setIsAdminAlertOpen] = useState<boolean>(false);
  const [hasTriggeredInitialAlert, setHasTriggeredInitialAlert] = useState<boolean>(false);

  // Trigger alert when admin is active and there are pending requests
  useEffect(() => {
    if (currentUser?.role === 'admin' && pendingRequests.length > 0 && !hasTriggeredInitialAlert) {
      setIsAdminAlertOpen(true);
      setHasTriggeredInitialAlert(true);
    }
  }, [currentUser, pendingRequests.length, hasTriggeredInitialAlert]);

  // Handler: User Login
  const handleLogin = useCallback((user: AppUser) => {
    setCurrentUser(user);
    const userIsViewer =
      user.role === 'viewer' ||
      (user.role as any) === 'leader' ||
      user.id === 'william-laiate' ||
      user.id === 'leader_william.rosalini.laiate';

    if (userIsViewer) {
      setActiveTab('analytics');
    } else if (user.role === 'technician' || (user.role as any) === 'tecnico') {
      const targetName = normalizeName(user.name || '');
      const matched = technicians.find(t =>
        (user.technicianId && t.id === user.technicianId) ||
        (user.id && t.id === user.id) ||
        (targetName && normalizeName(t.name) === targetName) ||
        (targetName && (normalizeName(t.name).includes(targetName) || targetName.includes(normalizeName(t.name))))
      );
      if (matched) {
        setSelectedTechId(matched.id);
      } else if (user.technicianId || user.id) {
        setSelectedTechId(user.technicianId || user.id);
      }
      setActiveTab('individual');
    } else {
      setActiveTab('matrix');
      const pending = offRequests.filter(r => r.status === 'pendente');
      if (pending.length > 0) {
        setIsAdminAlertOpen(true);
        setHasTriggeredInitialAlert(true);
      }
    }
  }, [offRequests, technicians]);

  // Handler: Google Sign-In for Firebase Auth
  const handleGoogleLogin = useCallback(async () => {
    setFirebaseAuthError(null);
    setFirebaseAuthLoading(true);
    try {
      const cred = await signInWithGoogle();
      const email = cred.user.email || '';
      if (cred.user.emailVerified && isFirebaseAdminEmail(email)) {
        const adminProfile: AppUser = {
          id: 'admin',
          name: 'Administrador / Gestor Geral',
          role: 'admin',
          pin: '1638361983',
          primeiro_acesso: false,
          isFirstLogin: false,
        };
        setCurrentUser(adminProfile);
        setActiveTab('matrix');
        showToast(`✅ Conectado ao Firebase como ${email}!`);
      } else {
        showToast(`✅ Firebase conectado (${email}). Agora acesse seu perfil com PIN.`);
      }
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user') {
        setFirebaseAuthError('Login cancelado.');
      } else {
        setFirebaseAuthError('Não foi possível conectar com Google. Tente novamente.');
      }
      console.warn('Google sign-in error:', err);
    } finally {
      setFirebaseAuthLoading(false);
    }
  }, [showToast]);

  // Handler: User Logout
  const handleLogout = useCallback(() => {
    setCurrentUser(null);
    setHasTriggeredInitialAlert(false);
    setIsAdminAlertOpen(false);
    signOutFirebase().catch(() => {});
  }, []);

  // Handler: Update User PIN and clear first access (no looping!)
  const handleUpdateUserPin = useCallback((userId: string, newPin: string) => {
    setUsers(prev => {
      const updated = prev.map(u => (u.id === userId ? { ...u, pin: newPin, primeiro_acesso: false, isFirstLogin: false } : u));
      return updated;
    });

    if (auth.currentUser) {
      updateAppUserPinCloud(userId, newPin, false).catch((error) => {
        console.warn('Failed to update PIN in Firebase:', error);
      });
    }

    // Update currentUser immediately to break any prompt looping
    setCurrentUser(curr => {
      if (curr && curr.id === userId) {
        const updated = { ...curr, pin: newPin, primeiro_acesso: false, isFirstLogin: false };
        safeSetStorageItem(STORAGE_KEY_AUTH_USER, JSON.stringify(updated));
        return updated;
      }
      return curr;
    });
  }, [safeSetStorageItem]);

  // Handler: Admin Reset Technician PIN back to 1234 (Restricted strictly to role: admin)
  const handleResetUserPin = useCallback((techId: string) => {
    if (currentUser?.role !== 'admin') {
      alert('Acesso negado: Apenas administradores podem resetar senhas de usuários.');
      return;
    }
    setUsers(prev => {
      const updated = prev.map(u => (u.id === techId ? { ...u, pin: '1234', primeiro_acesso: true, isFirstLogin: true } : u));
      return updated;
    });

    if (auth.currentUser) {
      updateAppUserPinCloud(techId, '1234', true).catch((error) => {
        console.warn('Failed resetting PIN in Firebase:', error);
      });
    }

    alert('Senha resetada com sucesso para o padrão inicial: 1234 (Primeiro Acesso reativado).');
  }, [currentUser]);

  // Handler: Update a single shift cell (matrix or individual calendar)
  const handleUpdateShift = useCallback((techId: string, date: string, shift: ShiftType, notes?: string) => {
    const monthKey = date.slice(0, 7);
    const tech = techniciansRef.current.find(t => t.id === techId);
    const regime: '5x2' | '6x1' = period.regime === '6x1' ? '6x1' : '5x2';

    const currentTechSched = schedulesRef.current[techId] || { technicianId: techId, days: {} };
    const updatedDays = {
      ...currentTechSched.days,
      [date]: {
        date,
        shift,
        manualOverride: true,
        notes: notes !== undefined ? notes : currentTechSched.days[date]?.notes
      }
    };
    const nextSchedules: Record<string, TechnicianSchedule> = {
      ...schedulesRef.current,
      [techId]: {
        ...currentTechSched,
        days: updatedDays
      }
    };
    const monthDaysSnapshot = groupDaysByMonth(updatedDays)[monthKey] || {};

    schedulesRef.current = nextSchedules;
    setSchedules(nextSchedules);
    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(nextSchedules));

    if (auth.currentUser) {
      isSavingCloudRef.current = true;
      Promise.all([
        saveTechMonthScheduleCloud(techId, monthKey, monthDaysSnapshot, regime, tech?.shiftHours),
        saveAppDataStateCloud(nextSchedules, techniciansRef.current, regime)
      ])
        .catch((err) => {
          console.warn('Failed updating shift in Firebase:', err);
          showToast('⚠️ Alteração salva localmente; erro ao sincronizar Firebase.');
        })
        .finally(() => {
          isSavingCloudRef.current = false;
        });
    }
  }, [period.regime, safeSetStorageItem, showToast]);

  // Handler: Apply Vacation (FR) across Saída .. Retorno dates to Matrix, Individual Schedule & Firebase
  const handleApplyVacation = useCallback(async (techId: string, startDate: string, endDate: string): Promise<number> => {
    if (!techId || !startDate || !endDate || endDate < startDate) {
      return 0;
    }

    const vacationDates: string[] = [];
    const cursor = parseDateKey(startDate);
    const end = parseDateKey(endDate);
    while (cursor <= end) {
      vacationDates.push(formatDateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }

    if (vacationDates.length === 0) return 0;

    const tech = technicians.find(t => t.id === techId);
    const regime: '5x2' | '6x1' = period.regime === '6x1' ? '6x1' : '5x2';
    const currentTechDays = { ...(schedulesRef.current[techId]?.days || {}) };

    for (const dKey of vacationDates) {
      currentTechDays[dKey] = {
        date: dKey,
        shift: 'FR',
        manualOverride: true,
        notes: `Férias (${startDate} a ${endDate})`
      };
    }

    const nextSchedulesSnapshot: Record<string, TechnicianSchedule> = {
      ...schedulesRef.current,
      [techId]: {
        technicianId: techId,
        days: currentTechDays
      }
    };
    schedulesRef.current = nextSchedulesSnapshot;
    setSchedules(nextSchedulesSnapshot);
    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(nextSchedulesSnapshot));

    isSavingCloudRef.current = true;
    try {
      if (auth.currentUser) {
        const affectedMonths = new Set(vacationDates.map(d => d.slice(0, 7)));
        const byMonth = groupDaysByMonth(currentTechDays);
        for (const mKey of affectedMonths) {
          if (byMonth[mKey]) {
            await saveTechMonthScheduleCloud(techId, mKey, byMonth[mKey], regime, tech?.shiftHours);
          }
        }
        await saveAppDataStateCloud(nextSchedulesSnapshot, techniciansRef.current, regime);
      }
      showToast(`✅ Férias (FR) salvas para ${tech?.name || 'colaborador'}: ${vacationDates.length} dia(s) atualizados na escala e na matriz!`);
    } catch (err) {
      console.error('Failed saving vacation FR to Firebase:', err);
      showToast('⚠️ Férias aplicadas na tela, mas houve erro ao sincronizar com o Firebase.');
    } finally {
      isSavingCloudRef.current = false;
    }

    return vacationDates.length;
  }, [technicians, period.regime, safeSetStorageItem, showToast]);

  // Handler: Add Off Request (Technician -> Supabase solicitacoes_folga)
  const handleAddRequest = useCallback((req: Omit<OffRequest, 'id' | 'createdAt' | 'status'>) => {
    const tech = technicians.find(t => t.id === req.technicianId);
    const violation = checkCltConsecutiveWorkViolation(req.technicianId, req.date, schedules, tech?.name);
    if (violation.hasViolation) {
      alert(`⚠️ Infração CLT: Esta solicitação geraria ${violation.consecutiveDays} dias seguidos de trabalho.\n\nSolicitação não será enviada por violar regra de 7 dias seguidos.`);
      return;
    }

    const newReq: OffRequest = {
      ...req,
      id: `req-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      createdAt: new Date().toISOString(),
      status: 'pendente'
    };

    // Immediate local update
    setOffRequests(prev => [...prev.filter(r => r.id !== newReq.id), newReq]);

    // Insert into Firebase Firestore offRequests
    if (auth.currentUser) {
      createOffRequestCloud(newReq, tech?.name || 'Colaborador', auth.currentUser.uid).catch((error) => {
        console.warn('Erro ao cadastrar folga no Firebase:', error);
        showToast('⚠️ Solicitação salva localmente; erro ao sincronizar Firebase.');
      });
    }

    // Notify admin if logged in
    if (currentUser?.role === 'admin') {
      setIsAdminAlertOpen(true);
    }
  }, [technicians, currentUser, schedules, showToast]);

  // Handler: Admin Approves Off Request (Status -> 'aprovado')
  const handleApproveRequest = useCallback((id: string) => {
    setOffRequests(prevRequests => {
      const req = prevRequests.find(r => r.id === id);
      if (!req) return prevRequests;

      const updatedRequests: OffRequest[] = prevRequests.map(r => r.id === id ? { ...r, status: 'aprovado' as const } : r);
      
      const isReqSat = isSaturday(req.date);
      const isReqSun = isSunday(req.date);

      if (isReqSat || isReqSun) {
        // Regra de Aprovação de Final de Semana:
        // Todas as solicitações de folgas aprovadas aos finais de semana devem ser automaticamente mudadas para FG (Folga Regular)
        // e o dia seguinte ou anterior devem ser mudadas para TB.
        // EX: Solicitou no sábado -> sábado vira FG e domingo seguinte vira TB
        // EX: Solicitou no domingo -> domingo vira FG e sábado anterior vira TB
        if (isReqSat) {
          const satDate = parseDateKey(req.date);
          const sunDate = new Date(satDate.getTime() + 24 * 60 * 60 * 1000);
          const sundayKey = formatDateKey(sunDate);

          handleUpdateShift(req.technicianId, req.date, 'FG', `Folga Regular (FG) - Troca Fim de Semana (Aprovada): ${req.notes.join(' | ')}`);
          handleUpdateShift(req.technicianId, sundayKey, 'TB', 'Dia Trabalhado (TB) - Troca Fim de Semana (Folga no Sábado)');
        } else {
          const sunDate = parseDateKey(req.date);
          const satDate = new Date(sunDate.getTime() - 24 * 60 * 60 * 1000);
          const saturdayKey = formatDateKey(satDate);

          handleUpdateShift(req.technicianId, req.date, 'FG', `Folga Regular (FG) - Troca Fim de Semana (Aprovada): ${req.notes.join(' | ')}`);
          handleUpdateShift(req.technicianId, saturdayKey, 'TB', 'Dia Trabalhado (TB) - Troca Fim de Semana (Folga no Domingo)');
        }
      } else {
        // Regra de Aprovação Dias Úteis:
        // - Motivo médico ou consulta -> 'FP' (Folga Parcial)
        // - Qualquer outro motivo solicitado -> 'FB' (Folga Banco)
        const isMedical =
          req.reasonCategory === 'medico' ||
          (req.notes && req.notes.some(n => /m[eé]dic|consult|exame|sa[uú]de|doutor|dentist/i.test(n))) ||
          /m[eé]dic|consult|exame|sa[uú]de/i.test(req.reasonCategory || '');

        const targetShift: ShiftType = isMedical ? 'FP' : 'FB';
        const labelText = isMedical ? 'Folga Parcial (FP)' : 'Folga Banco (FB)';

        // Grant off on requested date in calendar
        handleUpdateShift(req.technicianId, req.date, targetShift, `${labelText}: ${req.notes.join(' | ')}`);
      }

      // Update status in Firebase Firestore offRequests
      if (auth.currentUser) {
        updateOffRequestStatusCloud(id, 'aprovado').catch((error) => {
          console.warn('Failed to approve request in Firebase:', error);
        });
      }

      return updatedRequests;
    });
  }, [handleUpdateShift]);

  // Handler: Admin Rejects Off Request
  const handleRejectRequest = useCallback((id: string, reason?: string) => {
    setOffRequests(prev => {
      const targetReq = prev.find(r => r.id === id);
      if (targetReq) {
        // Ao reprovar a solicitação, reverte imediatamente o dia para TB (Dia Trabalhado)
        handleUpdateShift(targetReq.technicianId, targetReq.date, 'TB', 'Dia Trabalhado (TB) - Solicitação reprovada pelo administrador');
      }

      const updated: OffRequest[] = prev.map(r => {
        if (r.id === id) {
          const recNote = reason ? `Recusado: ${reason}` : 'Recusado pelo administrador';
          const newNotes = [...r.notes.filter(n => !n.startsWith('Recusado:')), recNote];
          return { ...r, status: 'reprovado' as const, notes: newNotes };
        }
        return r;
      });

      const req = updated.find(r => r.id === id);
      if (auth.currentUser) {
        updateOffRequestStatusCloud(id, 'reprovado', req?.notes).catch((error) => {
          console.warn('Failed to reject request in Firebase:', error);
        });
      }

      return updated;
    });
  }, [handleUpdateShift]);

  // Sincronização automática: Garante que qualquer solicitação reprovada não fique como FB ou folga na escala, revertendo para TB
  useEffect(() => {
    const rejectedReqs = offRequests.filter(r => r.status === 'reprovado' || r.status === 'recusado');
    for (const req of rejectedReqs) {
      const currentShift = schedules[req.technicianId]?.days[req.date]?.shift;
      if (currentShift && currentShift !== 'TB' && currentShift !== 'T' && (currentShift === 'FB' || currentShift === 'FP' || currentShift === 'FG')) {
        handleUpdateShift(req.technicianId, req.date, 'TB', 'Dia Trabalhado (TB) - Solicitação reprovada pelo administrador');
      }
    }
  }, [offRequests, schedules, handleUpdateShift]);

  // Handler: Delete Off Request
  const handleDeleteRequest = useCallback((id: string) => {
    setOffRequests(prev => prev.filter(r => r.id !== id));
    if (auth.currentUser) {
      deleteOffRequestCloud(id).catch((e) => console.warn('Firebase delete request error:', e));
    }
  }, []);

  // Handler: Open Off Requests modal focused on a technician
  const handleOpenRequestsModal = (techId?: string) => {
    setSelectedTechForRequests(techId);
    setIsRequestsOpen(true);
  };

  // Handler: Open Atestado Upload Modal
  const handleOpenAtestadoModal = useCallback((tech?: Technician) => {
    if (tech) {
      setTechForAtestado(tech);
    } else if (currentUser?.technicianId) {
      const userTech = technicians.find(t => t.id === currentUser.technicianId);
      setTechForAtestado(userTech || technicians[0]);
    } else {
      setTechForAtestado(technicians[0]);
    }
    setIsAtestadoModalOpen(true);
  }, [currentUser, technicians]);

  // Handler: Save Atestado (Local & Firebase Firestore sync)
  const handleSaveAtestado = useCallback(async (newAtestado: Atestado) => {
    setAtestados(prev => [newAtestado, ...prev.filter(a => a.id !== newAtestado.id)]);

    try {
      if (auth.currentUser) {
        const cloudId = await createAtestadoCloud(newAtestado, auth.currentUser.uid);
        if (cloudId && cloudId !== newAtestado.id) {
          setAtestados(prev => prev.map(a => a.id === newAtestado.id ? { ...a, id: cloudId } : a));
        }
      }
      alert(`✅ Atestado médico de ${newAtestado.technicianName} enviado com sucesso ao Administrador!`);
    } catch (e: any) {
      console.warn('Firebase atestados insert error:', e);
      alert('Atestado salvo localmente. Atenção: ' + (e?.message || 'Verifique o tamanho do arquivo (máx. 750 KB) ou sua conexão Google.'));
    }
  }, []);

  // Handler: Delete Atestado (Admin only)
  const handleDeleteAtestado = useCallback(async (id: string) => {
    setAtestados(prev => prev.filter(a => a.id !== id));
    if (auth.currentUser) {
      try {
        await deleteAtestadoCloud(id);
      } catch (e) {
        console.warn('Firebase atestados delete error:', e);
      }
    }
  }, []);

  // Handler: Clear Schedule
  const handleClearSchedule = useCallback(async () => {
    if (window.confirm('Deseja realmente apagar 100% da escala atual no banco de dados e na tela?')) {
      schedulesRef.current = {};
      setSchedules({});
      if (auth.currentUser) {
        isSavingCloudRef.current = true;
        try {
          await deleteAllTeamSchedulesCloud();
          const regimeVal: '5x2' | '6x1' = period.regime === '6x1' ? '6x1' : '5x2';
          await saveAppDataStateCloud({}, techniciansRef.current, regimeVal);
        } catch (e) {
          console.warn('Firebase clear schedules error:', e);
        } finally {
          isSavingCloudRef.current = false;
        }
      }
      try {
        localStorage.removeItem(STORAGE_KEY_SCHEDULE);
      } catch (e) {
        console.error('Failed to clear schedule storage', e);
      }
      alert('Escala apagada 100% com sucesso no Firebase!');
    }
  }, [period.regime]);

  // Handler: Upload and parse Excel (.xlsx/.xls) or CSV/Text schedule (wide matrix or long format)
  const handleUploadScheduleFile = useCallback(async (file: File) => {
    try {
      const result = await parseScheduleFile(file, dates);

      if (result.validRowsCount === 0) {
        alert(
          `Não foi possível carregar a escala do arquivo:\n` +
          (result.errors.length > 0 ? result.errors.slice(0, 3).join('\n') : 'Nenhuma linha válida encontrada no padrão NOME, DDD, ESCALA e datas (ex: 01/dez).')
        );
        return;
      }

      // 3. Clear completely the existing schedule on screen
      const newSchedules: Record<string, TechnicianSchedule> = {};
      let updatedTechs = [...technicians];
      const techMapByName = new Map<string, Technician>();

      // Index existing technicians by normalized name
      for (const t of updatedTechs) {
        techMapByName.set(normalizeName(t.name), t);
      }

      // Also register known official aliases
      const aliasPairs: [string, string][] = [
        ['AYRTON CESAR DOS SANTOS PEREIRA', 'Ayrton Cesar S. Pereira'],
        ['CARLOS SERGIO DE OLIVETRA', 'Carlos Sergio de Oliveira'],
        ['EWANDER DA SILVA CARVALHO', 'Ewander da S. Carvalho'],
        ['EWANDRO MOURA FE', 'Ewandro Moura Fé'],
        ['GERSAM BERNARDO DE OLIVEIRA', 'Gersam B. de Oliveira'],
        ['GUSTAVO DONIZETI CARETTE', 'Gustavo D. Carette'],
        ['GUSTAVO HENRIQUE MENDES DE ALMEIDA', 'Gustavo H. M. de Almeida'],
        ['HENRIQUE SODRE DE ALMEIDA', 'Henrique Sodré de Almeida'],
        ['LEONARDO TEIXEIRA DO NASCIMENTO', 'Leonardo T. do Nascimento'],
        ['ODIRLEI SILVEIRA DE CAMPOS', 'Odirlei S. de Campos'],
        ['RODRIGO FERREIRA ALBUQUERQUE', 'Rodrigo F. Albuquerque'],
        ['ROGERIO SOUZA DE SANTOS', 'Rogerio Souza dos Santos']
      ];
      for (const [alias, realName] of aliasPairs) {
        const found = updatedTechs.find(t => t.name === realName);
        if (found) {
          techMapByName.set(normalizeName(alias), found);
        }
      }

      const findTech = (name: string): Technician | undefined => {
        const norm = normalizeName(name);
        if (techMapByName.has(norm)) return techMapByName.get(norm);

        // Substring / partial tolerance (e.g. OLIVEIRA vs OLIVETRA)
        for (const [existingNorm, t] of techMapByName.entries()) {
          if (existingNorm === norm) return t;
          if (existingNorm.includes(norm) || norm.includes(existingNorm)) return t;
          const pA = existingNorm.split(' ');
          const pB = norm.split(' ');
          if (pA.length >= 2 && pB.length >= 2 && pA[0] === pB[0] && pA[pA.length - 1] === pB[pB.length - 1]) {
            return t;
          }
        }
        return undefined;
      };

      // Wipe out all days for every technician
      for (const t of updatedTechs) {
        newSchedules[t.id] = { technicianId: t.id, days: {} };
      }

      let newTechsCount = 0;

      // 4. Fill blocks for each collaborator and each day with exact status from file
      for (const row of result.rows) {
        let tech = findTech(row.name);
        if (!tech) {
          const newTechId = `tech-${row.ddd || 13}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          tech = {
            id: newTechId,
            name: row.name,
            ddd: (row.ddd || 13) as any,
            active: true,
            shiftHours: row.shiftHours || '08:00 AS 16:20'
          };
          updatedTechs.push(tech);
          techMapByName.set(normalizeName(tech.name), tech);
          newSchedules[tech.id] = { technicianId: tech.id, days: {} };
          newTechsCount++;
        } else {
          if (row.ddd && tech.ddd !== row.ddd) {
            tech.ddd = row.ddd;
          }
          if (row.shiftHours && tech.shiftHours !== row.shiftHours) {
            tech.shiftHours = row.shiftHours;
          }
        }

        newSchedules[tech.id].days[row.date] = {
          date: row.date,
          shift: row.status,
          manualOverride: true,
          notes: row.shiftHours || tech.shiftHours
        };
      }

      // Always keep technicians sorted alphabetically
      updatedTechs = [...updatedTechs].sort((a, b) => a.name.localeCompare(b.name));

      // Update visual state immediately before saving
      setTechnicians(updatedTechs);
      setSchedules(newSchedules);

      // Local storage persistence
      safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(newSchedules));
      safeSetStorageItem(STORAGE_KEY_TECHS, JSON.stringify(updatedTechs));

      alert(
        `✅ Escala da Planilha carregada com sucesso!\n\n` +
        `• Arquivo: ${file.name}\n` +
        `• Linhas válidas processadas: ${result.validRowsCount}\n` +
        `• Colaboradores identificados: ${result.uniqueNames.length}\n` +
        (newTechsCount > 0 ? `• Novos colaboradores adicionados: ${newTechsCount}\n` : '') +
        `\nA escala anterior foi limpa e os blocos foram preenchidos com os dados da sua planilha.\n` +
        `Revise os dias na tela e clique no botão verde "Salvar Escala" para gravar definitivamente na nuvem.`
      );
    } catch (err) {
      console.error('Erro ao ler arquivo da escala:', err);
      alert('Erro inesperado ao processar o arquivo. Certifique-se de que é uma planilha Excel (.xlsx/.xls) ou CSV no formato exportado.');
    }
  }, [technicians, dates, safeSetStorageItem]);

  // Reusable helper to save schedule data, technicians, and users to Firebase Firestore
  const saveSchedulesToCloud = useCallback(async (
    targetSchedules: Record<string, TechnicianSchedule>,
    currentRegime: string,
    techsList: Technician[],
    usersList: AppUser[]
  ) => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      throw new Error('NOT_LOGGED_IN');
    }
    if (!fbUser.emailVerified) {
      throw new Error('EMAIL_NOT_VERIFIED');
    }
    if (!isFirebaseAdminEmail(fbUser.email)) {
      throw new Error(`WRONG_ACCOUNT:${fbUser.email || ''}`);
    }
    const regimeVal: '5x2' | '6x1' = currentRegime === '6x1' ? '6x1' : '5x2';
    isSavingCloudRef.current = true;
    try {
      await saveAllSchedulesBatchCloud(targetSchedules, techsList, regimeVal);
      await saveAppDataStateCloud(targetSchedules, techsList, regimeVal);
      if (techsList.length > 0) {
        await saveTechniciansBatch(techsList);
      }
      if (usersList && usersList.length > 0) {
        await saveAppUsersBatch(usersList);
      }
    } finally {
      isSavingCloudRef.current = false;
    }
  }, []);

  // Handler: Load Official Schedule from Spreadsheet (Restaurar Padrão Oficial)
  // Preserva a escala de Novembro de 2026 e restaura Dezembro de 2026 para a referência oficial
  const handleLoadOfficialSchedule = useCallback(async () => {
    if (!window.confirm('Deseja restaurar a Escala Oficial Padrão? (A escala de Novembro de 2026 será preservada e Dezembro voltará ao padrão oficial)')) {
      return;
    }
    const sortedTechs = [...OFFICIAL_TECHNICIANS].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    setTechnicians(sortedTechs);

    const officialBaseline = getOfficialScheduleMap();
    const restoredSchedules: Record<string, TechnicianSchedule> = {};

    for (const tech of sortedTechs) {
      const currentTechDays = schedules[tech.id]?.days || {};
      const officialTechDays = officialBaseline[tech.id]?.days || {};
      const newDays: Record<string, any> = {};

      // 1. Preserva TODAS as datas de Novembro de 2026 (2026-11-*)
      for (const [d, dayObj] of Object.entries(currentTechDays)) {
        if (d.startsWith('2026-11')) {
          newDays[d] = dayObj;
        }
      }
      // Se faltar algum dia de Novembro, preenche com a base oficial
      for (const [d, dayObj] of Object.entries(officialTechDays)) {
        if (d.startsWith('2026-11') && !newDays[d]) {
          newDays[d] = dayObj;
        }
      }

      // 2. Restaura as datas de Dezembro de 2026 (2026-12-*) para o padrão oficial
      for (const [d, dayObj] of Object.entries(officialTechDays)) {
        if (d.startsWith('2026-12')) {
          newDays[d] = dayObj;
        }
      }

      restoredSchedules[tech.id] = {
        technicianId: tech.id,
        days: newDays
      };
    }

    // Garantia CLT 5x2: Mínimo de 8 folgas garantido para todos os técnicos em Dezembro
    for (const tech of sortedTechs) {
      const techDays = restoredSchedules[tech.id]?.days;
      if (!techDays) continue;
      const decDates = Object.keys(techDays).filter(d => d.startsWith('2026-12'));
      let decOffs = decDates.filter(d => isOffShift(techDays[d]?.shift)).length;
      if (decOffs < 8) {
        for (const d of decDates) {
          if (decOffs >= 8) break;
          if (isWorkingShift(techDays[d]?.shift)) {
            techDays[d] = {
              date: d,
              shift: 'FG',
              notes: 'Folga Geral 5x2 (Garantia Mínima 8 Folgas CLT)',
              manualOverride: true
            };
            decOffs++;
          }
        }
      }
    }

    // Garantia de Cobertura 5x2 (Domingo 4-7, Sábado > Domingo, Meio de semana diluído)
    enforce5x2CoverageRules(restoredSchedules, dates, sortedTechs);

    setSchedules(restoredSchedules);

    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(restoredSchedules));

    await saveSchedulesToCloud(restoredSchedules, period.regime || '6x1', sortedTechs, users);
    showToast('Escala Oficial Padrão restaurada! (Novembro mantido e Dezembro restaurado)');
  }, [schedules, period.regime, users, saveSchedulesToCloud, showToast, safeSetStorageItem]);

  // Handler: Export Excel
  const handleExportExcel = () => {
    exportScheduleToExcel(technicians, schedules, dates, period, offRequests);
  };

  // Handler: Generate Schedule (month by month, with optional next month sync) & Save to Supabase
  const handleGenerate = useCallback(async (options: GeneratorOptions, periodConfig: { startYear: number; startMonth: number }) => {
    // Generate dates strictly for the selected month
    const currentMonthDates = generateDateRange(periodConfig.startYear, periodConfig.startMonth, 1);
    let targetDates = [...currentMonthDates];

    // If generateNextMonthPreview is active and regime is 5x2, also include next month dates
    if (options.regime === '5x2' && options.generateNextMonthPreview) {
      const nextMonth = (periodConfig.startMonth + 1) % 12;
      const nextYear = periodConfig.startMonth === 11 ? periodConfig.startYear + 1 : periodConfig.startYear;
      const nextDates = generateDateRange(nextYear, nextMonth, 1);
      targetDates = [...currentMonthDates, ...nextDates];
    }

    const currentRegime = options.regime || '6x1';

    const newPeriod: SchedulePeriod = {
      ...period,
      startYear: periodConfig.startYear,
      startMonth: periodConfig.startMonth,
      durationMonths: options.generateNextMonthPreview ? 2 : 1,
      regime: currentRegime,
      updatedAt: new Date().toISOString()
    };
    setPeriod(newPeriod);

    // Generate new schedule for these dates
    const newSchedule = generateSchedule(technicians, targetDates, offRequests, options);

    // Merge into existing schedules so other months remain completely intact
    const merged: Record<string, TechnicianSchedule> = { ...schedules };
    for (const tech of technicians) {
      const existingDays = merged[tech.id]?.days || {};
      const generatedDays = newSchedule[tech.id]?.days || {};
      merged[tech.id] = {
        technicianId: tech.id,
        days: { ...existingDays, ...generatedDays }
      };
    }

    // GARANTIA OPERACIONAL E LEGAL CLT: MÍNIMO RIGOROSO DE 8 FOLGAS POR MÊS
    // Percorre os meses que foram gerados (alvo e preview) e valida cada técnico
    const generatedMonths = Array.from(new Set(targetDates.map(d => d.slice(0, 7))));
    for (const mKey of generatedMonths) {
      const monthDates = targetDates.filter(d => d.startsWith(mKey));
      if (monthDates.length >= 20) {
        for (const tech of technicians) {
          const techSched = merged[tech.id];
          if (!techSched) continue;

          let currentOffs = monthDates.filter(d => isOffShift(techSched.days[d]?.shift)).length;
          if (currentOffs < 8) {
            // Converte dias TB em FG até que o colaborador atinja no mínimo 8 folgas
            for (const d of monthDates) {
              if (currentOffs >= 8) break;
              if (isWorkingShift(techSched.days[d]?.shift)) {
                techSched.days[d] = {
                  date: d,
                  shift: 'FG',
                  notes: 'Folga Geral 5x2 (Garantia Mínima 8 Folgas CLT)',
                  manualOverride: false
                };
                currentOffs++;
              }
            }
          }
        }
      }
    }

    // Aplica regras rígidas de cobertura 5x2 (Domingos 4-7, Sábados > Domingos, Meio de semana diluído)
    if (currentRegime === '5x2') {
      enforce5x2CoverageRules(merged, targetDates, technicians);
    }

    // Purga preventivamente datas anteriores a 2026-11
    for (const tech of technicians) {
      if (merged[tech.id]?.days) {
        for (const d of Object.keys(merged[tech.id].days)) {
          if (d.slice(0, 7) < '2026-11') {
            delete merged[tech.id].days[d];
          }
        }
      }
    }

    setSchedules(merged);

    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(merged));

    // Save batch to Supabase cloud
    await saveSchedulesToCloud(merged, currentRegime, technicians, users);

    setIsGeneratorOpen(false);
    showToast(`Escala de ${MONTHS_PT[periodConfig.startMonth]} de ${periodConfig.startYear} (${currentRegime}) gerada e SALVA com sucesso (Mínimo 8 folgas garantido)!`);
  }, [technicians, offRequests, period, users, saveSchedulesToCloud, showToast, safeSetStorageItem]);

  const isAdmin = currentUser?.role === 'admin';
  const isViewer =
    currentUser?.role === 'viewer' ||
    (currentUser?.role as any) === 'leader' ||
    currentUser?.id === 'william-laiate' ||
    currentUser?.id === 'leader_william.rosalini.laiate';
  const isTechnician = !isAdmin && !isViewer;
  const canAccessGestoresSchedule = isAdmin || isViewer;

  // Private Gestores Profiles & Schedule State (Strictly Rosemiro & William)
  const [gestoresProfiles, setGestoresProfiles] = useState<GestorProfile[]>(DEFAULT_GESTORES);
  const [gestoresSchedules, setGestoresSchedules] = useState<Record<string, TechnicianSchedule>>({});
  const isSavingGestoresCloudRef = useRef(false);

  useEffect(() => {
    if (!canAccessGestoresSchedule) {
      setGestoresSchedules({});
      setGestoresProfiles(DEFAULT_GESTORES);
      return;
    }

    // Hydrate from local cache first for instant display
    try {
      const savedProfiles = localStorage.getItem(STORAGE_KEY_GESTORES_PROFILES);
      if (savedProfiles) {
        const parsedProfiles = JSON.parse(savedProfiles);
        if (Array.isArray(parsedProfiles) && parsedProfiles.length === 2) {
          setGestoresProfiles(parsedProfiles);
        }
      }
      const savedSched = localStorage.getItem(STORAGE_KEY_GESTORES_SCHEDULE);
      if (savedSched) {
        const parsedSched = JSON.parse(savedSched);
        if (parsedSched && typeof parsedSched === 'object') {
          setGestoresSchedules(parsedSched);
        }
      }
    } catch (e) {
      console.warn('Erro ao ler cache local da escala de gestores:', e);
    }

    if (!firebaseAuthReady || !firebaseUser) return;

    const fetchGestores = async () => {
      try {
        const cloudProfiles = await fetchGestoresProfilesCloud();
        if (cloudProfiles && cloudProfiles.length > 0) {
          setGestoresProfiles(prev => {
            const updated = prev.map(g => {
              const found = cloudProfiles.find(cp => cp.id === g.id);
              return found ? { ...g, shiftHours: found.shiftHours || g.shiftHours } : g;
            });
            safeSetStorageItem(STORAGE_KEY_GESTORES_PROFILES, JSON.stringify(updated));
            return updated;
          });
        }

        const cloudScheds = await fetchGestoresSchedulesCloud();
        setGestoresSchedules(prev => {
          const next: Record<string, TechnicianSchedule> = {
            'gestor-rosemiro': {
              technicianId: 'gestor-rosemiro',
              days: { ...(prev['gestor-rosemiro']?.days || {}), ...(cloudScheds['gestor-rosemiro']?.days || {}) }
            },
            'gestor-william': {
              technicianId: 'gestor-william',
              days: { ...(prev['gestor-william']?.days || {}), ...(cloudScheds['gestor-william']?.days || {}) }
            }
          };
          safeSetStorageItem(STORAGE_KEY_GESTORES_SCHEDULE, JSON.stringify(next));
          return next;
        });
      } catch (err) {
        console.warn('Erro ao carregar escala privada de gestores no Firebase:', err);
      }
    };

    fetchGestores();
  }, [canAccessGestoresSchedule, firebaseAuthReady, firebaseUser?.uid, safeSetStorageItem]);

  useEffect(() => {
    if (!currentUser) return;
    if (isViewer && activeTab !== 'analytics' && activeTab !== 'matrix' && activeTab !== 'gestores') {
      setActiveTab('analytics');
    } else if (isTechnician && activeTab !== 'individual' && activeTab !== 'banco_horas') {
      setActiveTab('individual');
    }
  }, [currentUser, isViewer, isTechnician, activeTab]);

  // Helper to convert GestorProfile -> Firestore payload
  const toGestorProfileData = (g: GestorProfile) => ({
    id: g.id as 'gestor-rosemiro' | 'gestor-william',
    name: g.name,
    roleLabel: g.roleTitle,
    ddd: 19,
    shiftHours: g.shiftHours || '08:00 AS 17:24',
  });

  // Handler: Admin authorizes William verified Google email for private Firestore access
  const handleSaveWilliamEmail = useCallback(async (email: string) => {
    if (!isAdmin) return;
    try {
      await saveWilliamEmailConfig(email);
      setWilliamEmail(email.trim().toLowerCase());
      showToast(`✅ E-mail do William autorizado no Firebase: ${email}`);
    } catch (err) {
      console.warn('Erro ao salvar e-mail do William:', err);
      showToast('⚠️ Erro ao salvar autorização do William no Firebase.');
    }
  }, [isAdmin, showToast]);

  // Handlers for Private Gestores Schedule (Rosemiro & William only)
  const handleUpdateGestorShift = useCallback((gestorId: string, date: string, shift: ShiftType) => {
    if (!canAccessGestoresSchedule || !GESTOR_IDS.has(gestorId)) return;

    const gestor = gestoresProfiles.find(g => g.id === gestorId);
    const monthKey = date.slice(0, 7);
    let monthDaysSnapshot: Record<string, any> | null = null;

    setGestoresSchedules(prev => {
      const current = prev[gestorId] || { technicianId: gestorId, days: {} };
      const updatedDays = {
        ...current.days,
        [date]: {
          date,
          shift,
          manualOverride: true,
          notes: gestor?.shiftHours
        }
      };
      monthDaysSnapshot = groupDaysByMonth(updatedDays)[monthKey] || {};
      const next: Record<string, TechnicianSchedule> = {
        ...prev,
        [gestorId]: {
          ...current,
          days: updatedDays
        }
      };
      safeSetStorageItem(STORAGE_KEY_GESTORES_SCHEDULE, JSON.stringify(next));
      return next;
    });

    if (auth.currentUser && monthDaysSnapshot) {
      saveGestorMonthScheduleCloud(
        gestorId as 'gestor-rosemiro' | 'gestor-william',
        monthKey,
        monthDaysSnapshot,
        gestor?.shiftHours
      ).catch((err) => {
        console.warn('Erro ao atualizar turno privado de gestor no Firebase:', err);
        showToast('⚠️ Alteração salva localmente; erro ao sincronizar Firebase.');
      });
    }
  }, [canAccessGestoresSchedule, gestoresProfiles, safeSetStorageItem, showToast]);

  const handleApplyGestorRangeShift = useCallback(async (
    gestorId: string,
    startDate: string,
    endDate: string,
    shift: ShiftType,
    noteLabel?: string
  ): Promise<number> => {
    if (!canAccessGestoresSchedule || !GESTOR_IDS.has(gestorId) || !startDate || !endDate || endDate < startDate) {
      return 0;
    }

    const rangeDates: string[] = [];
    const cursor = parseDateKey(startDate);
    const end = parseDateKey(endDate);
    while (cursor <= end) {
      rangeDates.push(formatDateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    if (rangeDates.length === 0) return 0;

    const gestor = gestoresProfiles.find(g => g.id === gestorId);
    const updatedDays = { ...(gestoresSchedules[gestorId]?.days || {}) };
    for (const dKey of rangeDates) {
      updatedDays[dKey] = {
        date: dKey,
        shift,
        manualOverride: true,
        notes: noteLabel || gestor?.shiftHours
      };
    }

    setGestoresSchedules(prev => {
      const next = {
        ...prev,
        [gestorId]: { technicianId: gestorId, days: updatedDays }
      };
      safeSetStorageItem(STORAGE_KEY_GESTORES_SCHEDULE, JSON.stringify(next));
      return next;
    });

    isSavingGestoresCloudRef.current = true;
    try {
      if (auth.currentUser) {
        const affectedMonths = new Set(rangeDates.map(d => d.slice(0, 7)));
        const byMonth = groupDaysByMonth(updatedDays);
        for (const mKey of affectedMonths) {
          if (byMonth[mKey]) {
            await saveGestorMonthScheduleCloud(
              gestorId as 'gestor-rosemiro' | 'gestor-william',
              mKey,
              byMonth[mKey],
              gestor?.shiftHours
            );
          }
        }
      }
      showToast(`✅ ${shift} salvo para ${gestor?.name} (${rangeDates.length} dia(s))!`);
    } catch (err) {
      console.warn('Erro ao salvar intervalo privado de gestor no Firebase:', err);
      showToast('⚠️ Alteração salva localmente; erro ao sincronizar Firebase.');
    } finally {
      isSavingGestoresCloudRef.current = false;
    }

    return rangeDates.length;
  }, [canAccessGestoresSchedule, gestoresProfiles, gestoresSchedules, safeSetStorageItem, showToast]);

  const handleSaveGestoresAll = useCallback(async (overrideSchedules?: Record<string, TechnicianSchedule>, overrideProfiles?: GestorProfile[]) => {
    if (!canAccessGestoresSchedule) return;
    const schedToSave = overrideSchedules || gestoresSchedules;
    const profilesToUse = overrideProfiles || gestoresProfiles;

    safeSetStorageItem(STORAGE_KEY_GESTORES_SCHEDULE, JSON.stringify(schedToSave));
    safeSetStorageItem(STORAGE_KEY_GESTORES_PROFILES, JSON.stringify(profilesToUse));

    isSavingGestoresCloudRef.current = true;
    try {
      if (auth.currentUser) {
        await saveAllGestoresSchedulesCloud(schedToSave, profilesToUse.map(toGestorProfileData));
      }
      showToast('✅ Escala privada de Rosemiro & William salva no Firebase!');
    } catch (err) {
      console.error('Erro ao salvar escala de gestores no Firebase:', err);
      showToast('⚠️ Erro ao sincronizar escala de gestores no Firebase.');
    } finally {
      isSavingGestoresCloudRef.current = false;
    }
  }, [canAccessGestoresSchedule, gestoresSchedules, gestoresProfiles, safeSetStorageItem, showToast]);

  const handleApplyGestor5x2Month = useCallback(async (monthKey: string) => {
    if (!canAccessGestoresSchedule || !monthKey) return;
    const monthDates = dates.filter(d => d.startsWith(monthKey));
    if (monthDates.length === 0) return;

    const nextSchedules: Record<string, TechnicianSchedule> = { ...gestoresSchedules };
    for (const g of gestoresProfiles) {
      const existingDays = { ...(nextSchedules[g.id]?.days || {}) };
      for (const dKey of monthDates) {
        const existing = existingDays[dKey]?.shift;
        // Preserva férias/atestados/licenças já lançadas manualmente
        if (existing && ['FR', 'A', 'LIC', 'LP', 'TR', 'FN', 'FM', 'FB', 'FP'].includes(existing)) {
          continue;
        }
        const isFds = isSaturday(dKey) || isSunday(dKey);
        existingDays[dKey] = {
          date: dKey,
          shift: isFds ? 'FD' : 'TB',
          manualOverride: true,
          notes: g.shiftHours
        };
      }
      nextSchedules[g.id] = { technicianId: g.id, days: existingDays };
    }

    setGestoresSchedules(nextSchedules);
    await handleSaveGestoresAll(nextSchedules, gestoresProfiles);
  }, [canAccessGestoresSchedule, dates, gestoresSchedules, gestoresProfiles, handleSaveGestoresAll]);

  const handleUpdateGestorHours = useCallback(async (gestorId: string, newHours: string) => {
    if (!canAccessGestoresSchedule || !GESTOR_IDS.has(gestorId)) return;
    const updatedProfiles = gestoresProfiles.map(g =>
      g.id === gestorId ? { ...g, shiftHours: newHours } : g
    );
    setGestoresProfiles(updatedProfiles);
    safeSetStorageItem(STORAGE_KEY_GESTORES_PROFILES, JSON.stringify(updatedProfiles));
    await handleSaveGestoresAll(gestoresSchedules, updatedProfiles);
  }, [canAccessGestoresSchedule, gestoresProfiles, gestoresSchedules, safeSetStorageItem, handleSaveGestoresAll]);

  // Handler: Save all changes to Supabase cloud
  const handleSave = useCallback(async () => {
    safeSetStorageItem(STORAGE_KEY_SCHEDULE, JSON.stringify(schedules));
    try {
      const currentRegime = period.regime || '6x1';
      await saveSchedulesToCloud(schedules, currentRegime, technicians, users);

      showToast('✅ Escala salva com 100% de sucesso na nuvem!');
    } catch (err: any) {
      console.error('Error saving to Firebase:', err);
      const rawMsg = String(err?.message || err || '');

      if (rawMsg === 'NOT_LOGGED_IN') {
        showToast('⚠️ Clique em "Conectar Google" no topo da tela para salvar no Firebase.');
        return;
      }
      if (rawMsg === 'EMAIL_NOT_VERIFIED') {
        showToast('⚠️ Sua conta Google não está verificada. Entre com Rosemiro.A.S@gmail.com.');
        return;
      }
      if (rawMsg.startsWith('WRONG_ACCOUNT:')) {
        const email = rawMsg.slice('WRONG_ACCOUNT:'.length) || 'outra conta';
        showToast(`⚠️ Conectado como ${email}. Clique em "Trocar Conta Google" e entre com Rosemiro.A.S@gmail.com.`);
        return;
      }

      try {
        const parsed = JSON.parse(rawMsg);
        const detail = String(parsed?.error || '');
        const failedPath = String(parsed?.path || 'Firebase');
        if (detail.includes('Quota exceeded')) {
          showToast('⚠️ Cota diária gratuita do Firebase atingida. Ela será renovada amanhã.');
          return;
        }
        if (detail.toLowerCase().includes('permission') || detail.includes('PERMISSION_DENIED')) {
          showToast(`⚠️ Permissão negada em "${failedPath}". Confirme login com Rosemiro.A.S@gmail.com.`);
          return;
        }
        if (detail) {
          showToast(`⚠️ Erro ao salvar em "${failedPath}": ${detail.slice(0, 90)}`);
          return;
        }
      } catch {
        // Non-JSON error
      }

      showToast('⚠️ Erro ao salvar no Firebase. Verifique se você está conectado com Rosemiro.A.S@gmail.com.');
    }
  }, [technicians, schedules, period.regime, users, saveSchedulesToCloud, showToast, safeSetStorageItem]);

  // Handler: Update Technicians List
  const handleUpdateTechnicians = useCallback((updated: Technician[]) => {
    const sorted = [...updated].sort((a, b) => a.name.localeCompare(b.name));
    setTechnicians(sorted);
  }, []);


  return (
    <div className={`min-h-screen flex flex-col font-sans transition-colors duration-200 ${
      darkMode ? 'dark bg-slate-950 text-slate-100' : 'bg-slate-100 text-slate-800'
    }`}>
      {/* Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed top-5 left-1/2 -translate-x-1/2 z-50 text-white px-5 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs sm:text-sm font-bold border backdrop-blur-xs max-w-[92vw] ${
            toastMessage.includes('⚠️')
              ? 'bg-rose-600 border-rose-400/40'
              : 'bg-emerald-600 border-emerald-400/30 animate-bounce'
          }`}
        >
          {toastMessage.includes('⚠️') ? (
            <AlertTriangle className="w-5 h-5 text-rose-100 shrink-0" />
          ) : (
            <Check className="w-5 h-5 text-emerald-200 shrink-0" />
          )}
          <span>{toastMessage}</span>
          <button
            onClick={() => setToastMessage(null)}
            className={`ml-3 p-1 rounded-lg transition-colors cursor-pointer ${
              toastMessage.includes('⚠️')
                ? 'hover:bg-rose-700/80 text-rose-100'
                : 'hover:bg-emerald-700/80 text-emerald-100'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Header & Navigation */}
      <Header
        period={period}
        auditResult={auditResult}
        offRequestsCount={offRequests.length}
        pendingRequestsCount={pendingRequests.length}
        activeTab={activeTab}
        currentUser={currentUser}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode(prev => !prev)}
        onSelectTab={setActiveTab}
        onOpenGenerator={() => setIsGeneratorOpen(true)}
        onOpenRequests={() => handleOpenRequestsModal()}
        onOpenTeam={() => setIsTeamOpen(true)}
        onOpenWhatsApp={() => setIsWhatsAppOpen(true)}
        onOpenAtestado={() => handleOpenAtestadoModal()}
        onOpenBancoHorasModal={() => setIsBancoHorasModalOpen(true)}
        onExportExcel={handleExportExcel}
        onLogout={handleLogout}
        firebaseUserEmail={firebaseUser?.email || null}
        isFirebaseAdmin={Boolean(firebaseUser?.emailVerified && isFirebaseAdminEmail(firebaseUser?.email))}
        firebaseAuthLoading={firebaseAuthLoading}
        onGoogleLogin={handleGoogleLogin}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6">

        {/* Prominent Pending Requests Alert Banner for Admin */}
        {isAdmin && pendingRequests.length > 0 && (
          <div className={`mb-5 p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm transition-all ${
            darkMode
              ? 'bg-amber-950/40 border-amber-800/80 text-amber-200'
              : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500 text-slate-950 flex items-center justify-center font-bold text-lg shrink-0 shadow-sm animate-pulse">
                🔔
              </div>
              <div>
                <h4 className="font-bold text-sm sm:text-base flex items-center gap-2">
                  <span>Atenção Administrador: {pendingRequests.length} Solicitação(ões) de Folga Pendente(s)</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 font-black">
                    Ação Necessária
                  </span>
                </h4>
                <p className={`text-xs mt-0.5 ${darkMode ? 'text-amber-300/80' : 'text-amber-800'}`}>
                  Colaboradores enviaram pedidos de folga que aguardam sua aprovação para entrarem na escala oficial.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <button
                onClick={() => setIsAdminAlertOpen(true)}
                className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer shadow-sm transition-colors"
              >
                Revisar Agora ({pendingRequests.length})
              </button>
              <button
                onClick={() => handleOpenRequestsModal()}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                  darkMode
                    ? 'border-amber-700/80 hover:bg-amber-900/40 text-amber-300'
                    : 'border-amber-300 hover:bg-amber-100 text-amber-900'
                }`}
              >
                Ver Todas
              </button>
            </div>
          </div>
        )}

        {isAdmin && pendingRequests.length > 0 && (
          <PendingRequestsNotificationWidget
            pendingRequests={pendingRequests}
            technicians={technicians}
            onApprove={handleApproveRequest}
            onReject={handleRejectRequest}
            darkMode={darkMode}
          />
        )}

        {/* If user is a technician/collaborator, switch between Minha Escala and Banco de Horas views based on activeTab */}
        {isTechnician && (
          <>
            {activeTab === 'banco_horas' ? (
              <BancoHorasView
                records={bancoHorasRecords}
                currentUser={currentUser}
                technicians={technicians}
                selectedTechId={selectedTechId}
                onSelectTechId={setSelectedTechId}
                darkMode={darkMode}
              />
            ) : (
              <TechnicianView
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                currentUser={currentUser}
                atestados={atestados}
                bancoHorasRecords={bancoHorasRecords}
                selectedTechId={selectedTechId}
                onSelectTechId={setSelectedTechId}
                selectedMonth={selectedMonth}
                onSelectMonth={setSelectedMonth}
                onAddRequest={handleAddRequest}
                onUpdateShift={handleUpdateShift}
                onOpenRequestsModal={handleOpenRequestsModal}
                onOpenAtestadoModal={handleOpenAtestadoModal}
                onDeleteAtestado={handleDeleteAtestado}
                onRefreshSchedule={handleRefreshScheduleFromCloud}
                isRefreshingSchedule={isRefreshingSchedule}
                darkMode={darkMode}
              />
            )}
          </>
        )}

        {/* If user is Viewer (William Rosalini Laiate): strictly Dashboard & Análises and Visão Geral (Matriz Completa - Read Only) */}
        {isViewer && (
          <>
            {activeTab === 'matrix' && (
              <RosterTable
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                onUpdateShift={() => {}}
                onOpenRequests={() => {}}
                readOnly={true}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsDashboard
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                darkMode={darkMode}
              />
            )}

            {activeTab === 'gestores' && canAccessGestoresSchedule && (
              <GestoresScheduleView
                gestores={gestoresProfiles}
                schedules={gestoresSchedules}
                dates={dates}
                currentUserLabel={currentUser?.name || 'William Rosalini Laiate'}
                darkMode={darkMode}
                onUpdateShift={handleUpdateGestorShift}
                onApplyRangeShift={handleApplyGestorRangeShift}
                onApply5x2Month={handleApplyGestor5x2Month}
                onUpdateShiftHours={handleUpdateGestorHours}
                onSaveAll={() => handleSaveGestoresAll()}
              />
            )}
          </>
        )}

        {/* If user is Admin, they have access to the selected tab */}
        {isAdmin && (
          <>
            {activeTab === 'matrix' && (
              <RosterTable
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                onUpdateShift={handleUpdateShift}
                onApplyVacation={handleApplyVacation}
                onOpenRequests={handleOpenRequestsModal}
                onClearSchedule={handleClearSchedule}
                onSave={handleSave}
                onLoadOfficialSchedule={handleLoadOfficialSchedule}
                onUploadScheduleFile={handleUploadScheduleFile}
                onOpenGenerator={() => setIsGeneratorOpen(true)}
              />
            )}

            {activeTab === 'by_ddd' && (
              <DDDView
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
              />
            )}

            {activeTab === 'individual' && (
              <TechnicianView
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                currentUser={currentUser}
                atestados={atestados}
                bancoHorasRecords={bancoHorasRecords}
                selectedTechId={selectedTechId}
                onSelectTechId={setSelectedTechId}
                selectedMonth={selectedMonth}
                onSelectMonth={setSelectedMonth}
                onAddRequest={handleAddRequest}
                onUpdateShift={handleUpdateShift}
                onOpenRequestsModal={handleOpenRequestsModal}
                onOpenAtestadoModal={handleOpenAtestadoModal}
                onDeleteAtestado={handleDeleteAtestado}
                onSave={handleSave}
                onRefreshSchedule={handleRefreshScheduleFromCloud}
                isRefreshingSchedule={isRefreshingSchedule}
                darkMode={darkMode}
              />
            )}

            {activeTab === 'banco_horas' && (
              <BancoHorasView
                records={bancoHorasRecords}
                currentUser={currentUser}
                technicians={technicians}
                selectedTechId={selectedTechId}
                onSelectTechId={setSelectedTechId}
                darkMode={darkMode}
              />
            )}

            {activeTab === 'audit' && (
              <ValidationReport
                auditResult={auditResult}
                technicians={technicians}
                onOpenGenerator={() => setIsGeneratorOpen(true)}
              />
            )}

            {activeTab === 'whatsapp_push' && (
              <WhatsAppPushAlertWidget
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                darkMode={darkMode}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsDashboard
                technicians={technicians}
                schedules={schedules}
                dates={dates}
                period={period}
                auditResult={auditResult}
                offRequests={offRequests}
                darkMode={darkMode}
              />
            )}

            {activeTab === 'gestores' && canAccessGestoresSchedule && (
              <GestoresScheduleView
                gestores={gestoresProfiles}
                schedules={gestoresSchedules}
                dates={dates}
                currentUserLabel="Rosemiro de Almeida Silva"
                darkMode={darkMode}
                isAdmin={isAdmin}
                williamEmail={williamEmail}
                onSaveWilliamEmail={handleSaveWilliamEmail}
                onUpdateShift={handleUpdateGestorShift}
                onApplyRangeShift={handleApplyGestorRangeShift}
                onApply5x2Month={handleApplyGestor5x2Month}
                onUpdateShiftHours={handleUpdateGestorHours}
                onSaveAll={() => handleSaveGestoresAll()}
              />
            )}
          </>
        )}
      </main>

      {/* Admin Startup Alert for Pending Requests */}
      <AdminPendingAlert
        isOpen={isAdminAlertOpen && isAdmin}
        onClose={() => setIsAdminAlertOpen(false)}
        pendingRequests={pendingRequests}
        technicians={technicians}
        onApprove={handleApproveRequest}
        onReject={handleRejectRequest}
        onOpenAllRequests={() => {
          setIsAdminAlertOpen(false);
          setIsRequestsOpen(true);
        }}
        darkMode={darkMode}
      />

      {/* Login Modal (Required on first visit or logout) */}
      <LoginModal
        isOpen={currentUser === null}
        users={users}
        technicians={technicians}
        onLogin={handleLogin}
        onUpdateUserPin={handleUpdateUserPin}
        onGoogleLogin={handleGoogleLogin}
        firebaseUserEmail={firebaseUser?.email || null}
        firebaseAuthError={firebaseAuthError}
        firebaseAuthLoading={firebaseAuthLoading}
      />

      {/* Modals */}
      <GeneratorModal
        isOpen={isGeneratorOpen && isAdmin}
        onClose={() => setIsGeneratorOpen(false)}
        onGenerate={handleGenerate}
        currentPeriod={period}
      />

      <OffRequestsModal
        isOpen={isRequestsOpen && !isViewer}
        onClose={() => setIsRequestsOpen(false)}
        technicians={technicians}
        dates={dates}
        requests={offRequests}
        currentUser={currentUser}
        onAddRequest={handleAddRequest}
        onDeleteRequest={handleDeleteRequest}
        onApproveRequest={handleApproveRequest}
        onRejectRequest={handleRejectRequest}
        schedules={schedules}
      />

      <TeamManagementModal
        isOpen={isTeamOpen && isAdmin}
        onClose={() => setIsTeamOpen(false)}
        technicians={technicians}
        onUpdateTechnicians={handleUpdateTechnicians}
        onResetUserPin={handleResetUserPin}
        users={users}
      />

      <WhatsAppModal
        isOpen={isWhatsAppOpen && !isViewer}
        onClose={() => setIsWhatsAppOpen(false)}
        technicians={technicians}
        schedules={schedules}
        dates={dates}
        period={period}
        offRequests={offRequests}
        currentUser={currentUser}
      />

      <AtestadoUploadModal
        isOpen={isAtestadoModalOpen}
        onClose={() => setIsAtestadoModalOpen(false)}
        technician={
          techForAtestado ||
          (currentUser?.technicianId ? technicians.find(t => t.id === currentUser.technicianId) : null) ||
          technicians[0]
        }
        onSaveAtestado={handleSaveAtestado}
        darkMode={darkMode}
      />

      <BancoHorasModal
        isOpen={isBancoHorasModalOpen}
        onClose={() => setIsBancoHorasModalOpen(false)}
        darkMode={darkMode}
        onSuccess={(records: BancoHorasRecord[]) => {
          setBancoHorasRecords(records);
          showToast('✅ Banco de Horas atualizado com sucesso no Firebase!');
        }}
      />
    </div>
  );
}
