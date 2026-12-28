import React, { useState, useMemo, useRef, useEffect } from 'react';
import * as XLSX from 'xlsx';
import {
  TechnicianSchedule,
  ShiftType,
  SHIFT_TYPES,
  OFFICIAL_LEGEND_ITEMS
} from '../types';
import {
  formatDisplayDate,
  parseDateKey,
  isSaturday,
  isSunday,
  MONTHS_PT,
  getCurrentAndNextMonthKeys
} from '../utils/dateUtils';
import { isOffShift, isWorkingShift } from '../utils/validator';
import {
  Lock,
  ShieldCheck,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  User,
  Sparkles,
  FileSpreadsheet,
  Clock,
  AlertTriangle,
  Star,
  Edit3
} from 'lucide-react';

export interface GestorProfile {
  id: 'gestor-rosemiro' | 'gestor-william';
  name: string;
  roleTitle: string;
  shiftHours: string;
}

export const DEFAULT_GESTORES: GestorProfile[] = [
  {
    id: 'gestor-rosemiro',
    name: 'Rosemiro de Almeida Silva',
    roleTitle: 'Supervisor / Administrador',
    shiftHours: '08:00 AS 17:24'
  },
  {
    id: 'gestor-william',
    name: 'William Rosalini Laiate',
    roleTitle: 'Coordenador / Gestor',
    shiftHours: '08:00 AS 17:24'
  }
];

interface GestoresScheduleViewProps {
  gestores: GestorProfile[];
  schedules: Record<string, TechnicianSchedule>;
  dates: string[];
  currentUserLabel: string;
  darkMode: boolean;
  onUpdateShift: (gestorId: string, date: string, shift: ShiftType) => void;
  onApplyRangeShift: (gestorId: string, startDate: string, endDate: string, shift: ShiftType, noteLabel?: string) => Promise<number> | number | void;
  onApply5x2Month: (monthKey: string) => Promise<void> | void;
  onUpdateShiftHours: (gestorId: string, newHours: string) => Promise<void> | void;
  onSaveAll: () => Promise<void> | void;
  isAdmin?: boolean;
  williamEmail?: string;
  onSaveWilliamEmail?: (email: string) => Promise<void> | void;
}

interface ActiveCellPicker {
  gestorId: string;
  gestorName: string;
  date: string;
  currentShift: ShiftType;
}

const MONTHS_SHORT_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export const GestoresScheduleView: React.FC<GestoresScheduleViewProps> = ({
  gestores,
  schedules,
  dates,
  currentUserLabel,
  darkMode,
  onUpdateShift,
  onApplyRangeShift,
  onApply5x2Month,
  onUpdateShiftHours,
  onSaveAll,
  isAdmin = false,
  williamEmail = '',
  onSaveWilliamEmail
}) => {
  const [williamEmailInput, setWilliamEmailInput] = useState<string>(williamEmail || '');
  const [isSavingEmail, setIsSavingEmail] = useState<boolean>(false);

  useEffect(() => {
    setWilliamEmailInput(williamEmail || '');
  }, [williamEmail]);
  const [activeCurrentMonthKey, activeNextMonthKey] = useMemo(() => getCurrentAndNextMonthKeys(), []);

  const scopedDates = useMemo(() => {
    return dates.filter(d => {
      if (!d || d.length < 7) return false;
      const mKey = d.slice(0, 7);
      return mKey === activeCurrentMonthKey || mKey === activeNextMonthKey;
    });
  }, [dates, activeCurrentMonthKey, activeNextMonthKey]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const d of scopedDates) {
      set.add(d.slice(0, 7));
    }
    return Array.from(set).sort();
  }, [scopedDates]);

  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [activePicker, setActivePicker] = useState<ActiveCellPicker | null>(null);
  const [showLegend, setShowLegend] = useState<boolean>(true);
  const pickerRef = useRef<HTMLDivElement>(null);

  // Quick Férias (FR) bar state
  const [vacationGestorId, setVacationGestorId] = useState<string>('');
  const [vacationStart, setVacationStart] = useState<string>('');
  const [vacationEnd, setVacationEnd] = useState<string>('');
  const [isSavingRange, setIsSavingRange] = useState<boolean>(false);
  const [rangeFeedback, setRangeFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  // Inline hours edit state
  const [editingHoursId, setEditingHoursId] = useState<string | null>(null);
  const [editingHoursValue, setEditingHoursValue] = useState<string>('');

  useEffect(() => {
    if (selectedMonth !== 'all' && !availableMonths.includes(selectedMonth)) {
      setSelectedMonth('all');
    }
  }, [availableMonths, selectedMonth]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActivePicker(null);
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setActivePicker(null);
      }
    };
    if (activePicker) {
      document.addEventListener('keydown', handleKeyDown);
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [activePicker]);

  const displayDates = useMemo(() => {
    if (selectedMonth === 'all') return scopedDates;
    return scopedDates.filter(d => d.startsWith(selectedMonth));
  }, [scopedDates, selectedMonth]);

  const currentMonthIndex = selectedMonth === 'all' ? -1 : availableMonths.indexOf(selectedMonth);

  const handlePrevMonth = () => {
    if (availableMonths.length === 0) return;
    if (currentMonthIndex <= 0) {
      setSelectedMonth(availableMonths[availableMonths.length - 1]);
    } else {
      setSelectedMonth(availableMonths[currentMonthIndex - 1]);
    }
  };

  const handleNextMonth = () => {
    if (availableMonths.length === 0) return;
    if (currentMonthIndex === -1 || currentMonthIndex >= availableMonths.length - 1) {
      setSelectedMonth(availableMonths[0]);
    } else {
      setSelectedMonth(availableMonths[currentMonthIndex + 1]);
    }
  };

  // Group displayDates by month
  const monthGroups = useMemo(() => {
    const groups: { monthName: string; year: number; dates: string[] }[] = [];
    let currentKey = '';
    let currentGroup: { monthName: string; year: number; dates: string[] } | null = null;

    for (const d of displayDates) {
      const dObj = parseDateKey(d);
      const m = dObj.getMonth();
      const y = dObj.getFullYear();
      const key = `${y}-${m}`;

      if (key !== currentKey) {
        currentKey = key;
        currentGroup = {
          monthName: MONTHS_PT[m],
          year: y,
          dates: [d]
        };
        groups.push(currentGroup);
      } else if (currentGroup) {
        currentGroup.dates.push(d);
      }
    }
    return groups;
  }, [displayDates]);

  // Consecutive working streak check (>= 7 consecutive TB)
  const consecutiveViolationCells = useMemo(() => {
    const map = new Map<string, { streakLength: number; dayIndexInStreak: number }>();
    const timeline = scopedDates.length > 0 ? scopedDates : displayDates;

    for (const g of gestores) {
      const sched = schedules[g.id];
      if (!sched || !sched.days || Object.keys(sched.days).length === 0) continue;

      let currentRun: string[] = [];
      const flushRun = () => {
        if (currentRun.length > 6) {
          const total = currentRun.length;
          currentRun.forEach((dKey, idx) => {
            map.set(`${g.id}__${dKey}`, {
              streakLength: total,
              dayIndexInStreak: idx + 1
            });
          });
        }
        currentRun = [];
      };

      for (const dKey of timeline) {
        const day = sched.days[dKey];
        if (!day) {
          flushRun();
          continue;
        }
        if (isOffShift(day.shift)) {
          flushRun();
        } else {
          currentRun.push(dKey);
        }
      }
      flushRun();
    }

    return map;
  }, [gestores, schedules, scopedDates, displayDates]);

  const vacationDaysCount = useMemo(() => {
    if (!vacationStart || !vacationEnd || vacationEnd < vacationStart) return 0;
    const start = parseDateKey(vacationStart);
    const end = parseDateKey(vacationEnd);
    return Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  }, [vacationStart, vacationEnd]);

  const handleSaveVacationRange = async () => {
    if (!vacationGestorId) {
      setRangeFeedback({ type: 'error', text: 'Selecione Rosemiro ou William.' });
      return;
    }
    if (!vacationStart || !vacationEnd) {
      setRangeFeedback({ type: 'error', text: 'Preencha Saída e Retorno.' });
      return;
    }
    if (vacationEnd < vacationStart) {
      setRangeFeedback({ type: 'error', text: 'Retorno deve ser igual ou após a Saída.' });
      return;
    }

    setRangeFeedback(null);
    setIsSavingRange(true);
    try {
      const count = await onApplyRangeShift(vacationGestorId, vacationStart, vacationEnd, 'FR', `Férias (${vacationStart} a ${vacationEnd})`);
      const gestor = gestores.find(g => g.id === vacationGestorId);
      setRangeFeedback({
        type: 'success',
        text: `FR aplicado em ${count || vacationDaysCount} dia(s) para ${gestor?.name}`
      });
      setVacationStart('');
      setVacationEnd('');
    } finally {
      setIsSavingRange(false);
    }
  };

  const getShiftBadgeStyle = (shift: string) => {
    const norm = shift === 'T' ? 'TB' : shift === 'F' ? 'FG' : shift === 'FE' ? 'FR' : shift === 'LI' ? 'LIC' : shift === 'AT' ? 'A' : shift;
    const item = SHIFT_TYPES[norm];
    if (item && item.badgeClass) return item.badgeClass;
    return 'bg-white text-slate-800 border-slate-300 font-bold';
  };

  const handleExportGestoresExcel = () => {
    const wb = XLSX.utils.book_new();
    const headerRow = [
      'NOME',
      'CARGO',
      'ESCALA',
      ...displayDates.map(d => {
        const dt = parseDateKey(d);
        return `${String(dt.getDate()).padStart(2, '0')}/${MONTHS_SHORT_PT[dt.getMonth()]}`;
      })
    ];
    const rows: any[][] = [headerRow];

    for (const g of gestores) {
      const gDays = schedules[g.id]?.days || {};
      const row: any[] = [g.name, g.roleTitle, g.shiftHours];
      for (const d of displayDates) {
        row.push(gDays[d]?.shift || '-');
      }
      rows.push(row);
    }

    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 30 }, { wch: 24 }, { wch: 16 }, ...displayDates.map(() => ({ wch: 7 }))];
    XLSX.utils.book_append_sheet(wb, ws, 'ESCALA GESTORES');
    XLSX.writeFile(wb, 'Escala_Privada_Rosemiro_William.xlsx');
  };

  const targetMonthFor5x2 = selectedMonth === 'all' ? (availableMonths[0] || activeCurrentMonthKey) : selectedMonth;

  return (
    <div className="space-y-4">
      {/* Restricted Access Header Banner */}
      <div className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs ${
        darkMode
          ? 'bg-slate-900 border-indigo-900/70 text-slate-100'
          : 'bg-gradient-to-r from-indigo-50 via-white to-slate-50 border-indigo-200 text-slate-900'
      }`}>
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-black tracking-tight">
                Escala Privada dos Gestores
              </h2>
              <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800">
                <ShieldCheck className="w-3 h-3" />
                Acesso Exclusivo: Rosemiro & William
              </span>
            </div>
            <p className={`text-xs mt-0.5 ${darkMode ? 'text-slate-400' : 'text-slate-600'}`}>
              Logado como <strong>{currentUserLabel}</strong>. Somente Rosemiro de Almeida Silva e William Rosalini Laiate visualizam e editam esta escala.
            </p>
            {isAdmin && onSaveWilliamEmail && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  value={williamEmailInput}
                  onChange={e => setWilliamEmailInput(e.target.value)}
                  placeholder="E-mail Google do William (ex: william@gmail.com)"
                  className={`text-xs px-2.5 py-1 rounded-lg border w-64 max-w-full ${
                    darkMode
                      ? 'bg-slate-800 border-slate-700 text-slate-100 placeholder-slate-400'
                      : 'bg-white border-indigo-200 text-slate-800 placeholder-slate-400'
                  }`}
                />
                <button
                  type="button"
                  disabled={isSavingEmail}
                  onClick={async () => {
                    setIsSavingEmail(true);
                    try {
                      await onSaveWilliamEmail(williamEmailInput.trim());
                    } finally {
                      setIsSavingEmail(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isSavingEmail ? 'Salvando...' : 'Autorizar E-mail William'}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => onApply5x2Month(targetMonthFor5x2)}
            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            title={`Preencher escala 5x2 (Seg-Sex TB / Sáb-Dom FD) para ${targetMonthFor5x2}`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            <span>Preencher 5x2 ({targetMonthFor5x2.slice(5, 7)}/{targetMonthFor5x2.slice(0, 4)})</span>
          </button>

          <button
            type="button"
            onClick={handleExportGestoresExcel}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
              darkMode
                ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            <span>Excel Gestores</span>
          </button>

          <button
            type="button"
            onClick={onSaveAll}
            className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Salvar Escala</span>
          </button>
        </div>
      </div>

      {/* Main Container */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col">
        {/* Top Month Filter Bar */}
        <div className="p-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900">
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="flex items-center gap-1 text-xs font-bold text-indigo-700 dark:text-indigo-400 uppercase tracking-wider mr-1">
              <Calendar className="w-3.5 h-3.5" />
              Mês da Escala:
            </div>

            <button
              type="button"
              onClick={handlePrevMonth}
              className="p-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            {availableMonths.map(mKey => {
              const [y, m] = mKey.split('-').map(Number);
              const monthNum = String(m).padStart(2, '0');
              const monthName = MONTHS_PT[m - 1] || '';
              const isSelected = selectedMonth === mKey;
              return (
                <button
                  type="button"
                  key={mKey}
                  onClick={() => setSelectedMonth(mKey)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-400/50'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <span>{monthNum}/{y}</span>
                  <span className={`text-[10px] font-normal ${isSelected ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}`}>
                    ({monthName.slice(0, 3)})
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={handleNextMonth}
              className="p-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setSelectedMonth('all')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedMonth === 'all'
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Todos
            </button>
          </div>

          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            Clique em qualquer dia da matriz para alterar a sigla ou editar o horário
          </span>
        </div>

        {/* Quick Férias (FR) Bar */}
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-[#e2efda]/45 dark:bg-emerald-950/25 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#e2efda] text-[#274e13] border border-[#c5e0b4] text-xs font-black uppercase tracking-wider shadow-2xs">
              <Calendar className="w-3.5 h-3.5" />
              <span>Férias Gestores (FR):</span>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="gestor-vacation-select" className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                <User className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                Gestor:
              </label>
              <select
                id="gestor-vacation-select"
                value={vacationGestorId}
                onChange={e => {
                  setVacationGestorId(e.target.value);
                  setRangeFeedback(null);
                }}
                className="text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-800 dark:text-slate-100 font-medium focus:ring-2 focus:ring-emerald-500 min-w-[210px]"
              >
                <option value="">Selecionar Rosemiro ou William...</option>
                {gestores.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="gestor-vacation-start" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Saída:
              </label>
              <input
                id="gestor-vacation-start"
                type="date"
                value={vacationStart}
                onChange={e => {
                  const val = e.target.value;
                  setVacationStart(val);
                  if (vacationEnd && val && vacationEnd < val) setVacationEnd(val);
                  setRangeFeedback(null);
                }}
                className="text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="gestor-vacation-end" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Retorno:
              </label>
              <input
                id="gestor-vacation-end"
                type="date"
                min={vacationStart || undefined}
                value={vacationEnd}
                onChange={e => {
                  setVacationEnd(e.target.value);
                  setRangeFeedback(null);
                }}
                className="text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {vacationDaysCount > 0 && (
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 text-emerald-800 dark:text-emerald-300 border border-[#c5e0b4] dark:border-emerald-800">
                {vacationDaysCount} dia(s) com FR
              </span>
            )}

            <button
              type="button"
              onClick={handleSaveVacationRange}
              disabled={isSavingRange || !vacationGestorId || !vacationStart || !vacationEnd || vacationEnd < vacationStart}
              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Check className="w-3.5 h-3.5 text-white" />
              <span>{isSavingRange ? 'Salvando...' : 'Salvar Férias (FR)'}</span>
            </button>
          </div>

          {rangeFeedback && (
            <div
              className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${
                rangeFeedback.type === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                  : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
              }`}
            >
              {rangeFeedback.text}
            </div>
          )}
        </div>

        {/* Matrix Table */}
        <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800">
          <table className="w-full text-left border-collapse min-w-max select-none">
            <thead>
              {/* Month Group Header */}
              <tr className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold border-b border-slate-200 dark:border-slate-700">
                <th className="sticky left-0 z-30 bg-slate-100 dark:bg-slate-800 px-3 py-2 min-w-[230px] w-[230px] border-r border-slate-200 dark:border-slate-700">
                  Gestor
                </th>
                <th className="sticky left-[230px] z-30 bg-slate-100 dark:bg-slate-800 px-2 py-2 min-w-[130px] w-[130px] text-center border-r border-slate-200 dark:border-slate-700 text-[11px]">
                  Escala (Horário)
                </th>
                <th className="sticky left-[360px] z-30 bg-slate-100 dark:bg-slate-800 px-2 py-2 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-700 text-[11px]">
                  TB
                </th>
                <th className="sticky left-[425px] z-30 bg-slate-100 dark:bg-slate-800 px-2 py-2 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-700 text-[11px]">
                  Folgas
                </th>
                <th className="sticky left-[490px] z-30 bg-slate-100 dark:bg-slate-800 px-2 py-2 min-w-[70px] w-[70px] text-center border-r-2 border-slate-300 dark:border-slate-700 text-[11px] shadow-[4px_0_10px_-2px_rgba(0,0,0,0.12)]">
                  FD (2d)
                </th>

                {monthGroups.map((mg, idx) => (
                  <th
                    key={idx}
                    colSpan={mg.dates.length}
                    className="px-4 py-2 text-center border-r border-slate-300 dark:border-slate-700 bg-indigo-100 dark:bg-slate-800 text-indigo-900 dark:text-indigo-300 font-bold uppercase tracking-wider text-[11px]"
                  >
                    {mg.monthName} {mg.year} ({mg.dates.length} dias)
                  </th>
                ))}
              </tr>

              {/* Day Columns Header */}
              <tr className="bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                <th className="sticky left-0 z-30 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 min-w-[230px] w-[230px] border-r border-slate-200 dark:border-slate-700">
                  {gestores.length} gestores exclusivos
                </th>
                <th className="sticky left-[230px] z-30 bg-slate-100 dark:bg-slate-800 px-2 py-1.5 min-w-[130px] w-[130px] text-center border-r border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                  Turno
                </th>
                <th className="sticky left-[360px] z-30 bg-slate-100 dark:bg-slate-800 px-1 py-1.5 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                  Trab.
                </th>
                <th className="sticky left-[425px] z-30 bg-slate-100 dark:bg-slate-800 px-1 py-1.5 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400">
                  Total
                </th>
                <th className="sticky left-[490px] z-30 bg-slate-100 dark:bg-slate-800 px-1 py-1.5 min-w-[70px] w-[70px] text-center border-r-2 border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.12)]">
                  FDS
                </th>

                {displayDates.map(d => {
                  const dateObj = parseDateKey(d);
                  const isSat = isSaturday(d);
                  const isSun = isSunday(d);

                  let headerBg = 'bg-slate-50 text-slate-700';
                  if (isSun) headerBg = 'bg-yellow-100 text-yellow-950 font-black';
                  else if (isSat) headerBg = 'bg-rose-100 text-rose-950 font-black';

                  return (
                    <th
                      key={d}
                      className={`px-1 py-1 text-center min-w-[34px] w-[34px] border-r border-slate-200 text-[10px] uppercase tracking-tighter ${headerBg}`}
                      title={formatDisplayDate(d)}
                    >
                      <div>{isSun ? 'Dom' : isSat ? 'Sáb' : ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'][dateObj.getDay() - 1]}</div>
                      <div className="font-extrabold text-[11px]">{dateObj.getDate()}</div>
                    </th>
                  );
                })}
              </tr>

              {/* ATUANTES DIA */}
              <tr className="bg-emerald-100 dark:bg-emerald-950 text-[10px] font-black text-emerald-950 dark:text-emerald-100 border-b-2 border-slate-300">
                <th className="sticky left-0 z-30 bg-emerald-100 dark:bg-emerald-950 px-3 py-1.5 min-w-[230px] w-[230px] border-r border-slate-200 uppercase tracking-wider">
                  ATUANTES DIA (GESTÃO)
                </th>
                <th className="sticky left-[230px] z-30 bg-emerald-100 dark:bg-emerald-950 px-2 py-1.5 min-w-[130px] w-[130px] text-center border-r border-slate-200">
                  -
                </th>
                <th className="sticky left-[360px] z-30 bg-emerald-100 dark:bg-emerald-950 px-1 py-1.5 min-w-[65px] w-[65px] text-center border-r border-slate-200">
                  -
                </th>
                <th className="sticky left-[425px] z-30 bg-emerald-100 dark:bg-emerald-950 px-1 py-1.5 min-w-[65px] w-[65px] text-center border-r border-slate-200">
                  -
                </th>
                <th className="sticky left-[490px] z-30 bg-emerald-100 dark:bg-emerald-950 px-1 py-1.5 min-w-[70px] w-[70px] text-center border-r-2 border-slate-300 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.12)]">
                  -
                </th>

                {displayDates.map(d => {
                  let workingCount = 0;
                  for (const g of gestores) {
                    const s = schedules[g.id]?.days[d]?.shift;
                    if (s && isWorkingShift(s)) workingCount++;
                  }
                  return (
                    <th
                      key={d}
                      className="px-1 py-1 text-center border-r border-slate-200 font-extrabold text-[11px] text-emerald-900 dark:text-emerald-200 bg-emerald-100 dark:bg-emerald-950"
                      title={`${workingCount} gestor(es) atuando`}
                    >
                      {workingCount}
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {gestores.map(gestor => {
                const gSched = schedules[gestor.id];
                const gDays = gSched?.days || {};

                let workCount = 0;
                let offCount = 0;
                let fdPairCount = 0;
                let maxViolation = 0;

                for (let idx = 0; idx < displayDates.length; idx++) {
                  const dKey = displayDates[idx];
                  const shift = gDays[dKey]?.shift;
                  if (shift) {
                    if (isWorkingShift(shift)) workCount++;
                    else if (isOffShift(shift)) offCount++;
                  }
                  const v = consecutiveViolationCells.get(`${gestor.id}__${dKey}`);
                  if (v && v.streakLength > maxViolation) maxViolation = v.streakLength;

                  if (isSaturday(dKey) && idx + 1 < displayDates.length && isSunday(displayDates[idx + 1])) {
                    const satS = gDays[dKey]?.shift;
                    const sunS = gDays[displayDates[idx + 1]]?.shift;
                    if (satS && sunS && isOffShift(satS) && isOffShift(sunS)) {
                      fdPairCount++;
                    }
                  }
                }

                const hasSchedule = displayDates.some(d => Boolean(gDays[d]?.shift));

                return (
                  <tr key={gestor.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors group">
                    {/* Sticky Col 1: Name & Role */}
                    <td className="sticky left-0 z-20 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/80 px-3 py-2 min-w-[230px] w-[230px] border-r border-slate-200 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="min-w-0">
                          <span className="font-bold text-slate-900 dark:text-white block text-xs truncate">
                            {gestor.name}
                          </span>
                          <span className="inline-block text-[9px] px-1.5 py-0.2 rounded-md font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 mt-0.5">
                            {gestor.roleTitle}
                          </span>
                        </div>
                        {maxViolation > 6 && (
                          <div
                            className="text-rose-500 p-0.5 cursor-help shrink-0"
                            title={`Atingiu ${maxViolation} dias seguidos (limite: 6).`}
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Sticky Col 2: Editable Horário */}
                    <td className="sticky left-[230px] z-20 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/80 px-2 py-2 min-w-[130px] w-[130px] text-center border-r border-slate-200 dark:border-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                      {editingHoursId === gestor.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={editingHoursValue}
                            onChange={e => setEditingHoursValue(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                onUpdateShiftHours(gestor.id, editingHoursValue.trim() || gestor.shiftHours);
                                setEditingHoursId(null);
                              } else if (e.key === 'Escape') {
                                setEditingHoursId(null);
                              }
                            }}
                            className="w-full text-[10px] px-1.5 py-0.5 rounded border border-indigo-400 bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-center font-bold"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateShiftHours(gestor.id, editingHoursValue.trim() || gestor.shiftHours);
                              setEditingHoursId(null);
                            }}
                            className="p-0.5 bg-emerald-600 text-white rounded cursor-pointer"
                            title="Salvar horário"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingHoursId(gestor.id);
                            setEditingHoursValue(gestor.shiftHours);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-indigo-50 dark:hover:bg-slate-700 cursor-pointer transition-colors"
                          title="Clique para editar o horário"
                        >
                          <Clock className="w-3 h-3 text-indigo-500 shrink-0" />
                          <span>{gestor.shiftHours}</span>
                          <Edit3 className="w-2.5 h-2.5 text-slate-400" />
                        </button>
                      )}
                    </td>

                    {/* Sticky Col 3: TB Count */}
                    <td className="sticky left-[360px] z-20 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/80 px-1 py-2 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-800 font-bold text-emerald-800 dark:text-emerald-400">
                      {hasSchedule ? workCount : '-'}
                    </td>

                    {/* Sticky Col 4: Offs Count */}
                    <td className="sticky left-[425px] z-20 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/80 px-1 py-2 min-w-[65px] w-[65px] text-center border-r border-slate-200 dark:border-slate-800 font-bold text-yellow-900 dark:text-yellow-400">
                      {hasSchedule ? offCount : '-'}
                    </td>

                    {/* Sticky Col 5: FD Pair Count */}
                    <td className="sticky left-[490px] z-20 bg-white dark:bg-slate-900 group-hover:bg-slate-50 dark:group-hover:bg-slate-800/80 px-1 py-2 min-w-[70px] w-[70px] text-center border-r-2 border-slate-300 dark:border-slate-700 shadow-[4px_0_10px_-2px_rgba(0,0,0,0.12)]">
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-bold text-[10px] ${
                          !hasSchedule
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                            : fdPairCount > 0
                            ? 'bg-orange-100 dark:bg-orange-950/80 text-orange-800 dark:text-orange-300 border border-orange-300 dark:border-orange-800'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {hasSchedule && fdPairCount > 0 && <Star className="w-2.5 h-2.5 fill-orange-600" />}
                        {hasSchedule ? fdPairCount : '-'}
                      </span>
                    </td>

                    {/* Day cells */}
                    {displayDates.map(dateKey => {
                      const day = gDays[dateKey];
                      const rawShift = day?.shift;
                      const shift = rawShift ? (rawShift === 'T' ? 'TB' : rawShift === 'F' ? 'FG' : rawShift) : '-';
                      const isSat = isSaturday(dateKey);
                      const isSun = isSunday(dateKey);
                      const violationInfo = consecutiveViolationCells.get(`${gestor.id}__${dateKey}`);
                      const isViolation = Boolean(violationInfo);

                      const badgeStyle = isViolation
                        ? violationInfo!.dayIndexInStreak >= 7
                          ? 'bg-rose-200 text-rose-950 border border-rose-400 ring-1 ring-rose-400/80 font-black shadow-xs dark:bg-rose-800/90 dark:text-rose-50 dark:border-rose-500'
                          : 'bg-rose-100 text-rose-900 border border-rose-300 font-black shadow-xs dark:bg-rose-900/75 dark:text-rose-100 dark:border-rose-700'
                        : shift === '-'
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 font-normal border border-slate-200 dark:border-slate-700'
                        : getShiftBadgeStyle(shift);

                      const cellBg = isViolation
                        ? 'bg-rose-100/90 dark:bg-rose-950/55 border-rose-200 dark:border-rose-900/70'
                        : isSun
                        ? 'bg-yellow-50/30 dark:bg-yellow-950/20 border-slate-100 dark:border-slate-800'
                        : isSat
                        ? 'bg-rose-50/20 dark:bg-rose-950/20 border-slate-100 dark:border-slate-800'
                        : 'border-slate-100 dark:border-slate-800';

                      return (
                        <td
                          key={dateKey}
                          onClick={() =>
                            setActivePicker({
                              gestorId: gestor.id,
                              gestorName: gestor.name,
                              date: dateKey,
                              currentShift: (shift === '-' ? 'TB' : shift) as ShiftType
                            })
                          }
                          className={`p-0.5 text-center border-r transition-all relative cursor-pointer hover:ring-2 hover:ring-indigo-500 hover:z-10 ${cellBg}`}
                          title={`${gestor.name} - ${formatDisplayDate(dateKey)}: ${shift} - Clique para alterar`}
                        >
                          <div className="w-full h-8 flex items-center justify-center">
                            <span className={`w-7 h-5 flex items-center justify-center text-[10px] rounded-xs ${badgeStyle}`}>
                              {shift}
                            </span>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Compact Legend */}
        <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 flex flex-col gap-1.5">
          <div className="flex items-center justify-between flex-wrap gap-1.5">
            <div className="flex items-center flex-wrap gap-1.5">
              <span className="px-2 py-0.5 rounded-sm bg-[#e2efda] text-[#274e13] border border-[#c5e0b4] font-black text-[10px] uppercase tracking-wider">
                Legenda SPI
              </span>
              <span className="text-[10px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-100/80 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900/60 px-2 py-0.5 rounded-sm flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-rose-200 border border-rose-400 inline-block shrink-0" />
                7+ dias seguidos
              </span>
              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                • Clique na célula para alterar a sigla
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowLegend(prev => !prev)}
              className="text-[10px] font-bold px-2 py-0.5 rounded-sm bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            >
              {showLegend ? 'Ocultar siglas' : 'Mostrar siglas (13)'}
            </button>
          </div>

          {showLegend && (
            <div className="flex flex-wrap items-center gap-1.5">
              {OFFICIAL_LEGEND_ITEMS.map(item => (
                <div
                  key={item.type}
                  style={{
                    backgroundColor: item.bgColor,
                    borderColor: item.borderColor
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border shadow-2xs"
                >
                  <span className="px-1 py-0.2 font-black text-[10px] rounded-xs bg-white border border-slate-300 text-black leading-tight">
                    {item.shortLabel}
                  </span>
                  <span className="text-[10px] font-medium text-black whitespace-nowrap leading-tight">
                    {item.label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Shift Picker Modal */}
      {activePicker && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setActivePicker(null)}
        >
          <div
            ref={pickerRef}
            onClick={e => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 dark:border-slate-800 animate-in zoom-in-95"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800 mb-3">
              <div>
                <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
                  Alterar Escala (Gestores)
                </h3>
                <p className="text-xs text-indigo-600 dark:text-indigo-400 font-semibold">
                  {activePicker.gestorName} &bull; {formatDisplayDate(activePicker.date)} (Atual: {activePicker.currentShift})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePicker(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 max-h-[340px] overflow-y-auto pr-1">
              {OFFICIAL_LEGEND_ITEMS.map(item => (
                <button
                  type="button"
                  key={item.type}
                  onClick={() => {
                    onUpdateShift(activePicker.gestorId, activePicker.date, item.type);
                    setActivePicker(null);
                  }}
                  style={{
                    backgroundColor: item.bgColor,
                    color: item.textColor,
                    borderColor: item.borderColor
                  }}
                  className="flex items-center gap-2 p-2 rounded-xl border text-left cursor-pointer hover:brightness-95 hover:scale-[1.02] transition-all shadow-2xs"
                >
                  <span className="w-8 h-6 flex items-center justify-center text-xs font-black rounded-sm bg-white border border-slate-300 shadow-2xs shrink-0 text-black">
                    {item.shortLabel}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold truncate leading-tight text-black">
                      {item.label}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
