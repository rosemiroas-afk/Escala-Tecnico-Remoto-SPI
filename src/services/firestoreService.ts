import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  sanitizeFirestoreId,
} from '../firebase';
import {
  AppUser,
  Atestado,
  BancoHorasRecord,
  DaySchedule,
  OffRequest,
  ShiftType,
  Technician,
  TechnicianSchedule,
} from '../types';

export interface GestorProfileData {
  id: 'gestor-rosemiro' | 'gestor-william';
  name: string;
  roleLabel: string;
  ddd: number;
  shiftHours: string;
}

function normalizeDayEntry(date: string, raw: any): DaySchedule {
  const rawShift = raw?.shift || 'TB';
  const shift = (rawShift === 'T' ? 'TB' : rawShift === 'F' ? 'FG' : rawShift) as ShiftType;
  const entry: DaySchedule = {
    date,
    shift,
    manualOverride: raw?.manualOverride ?? true,
  };
  if (raw?.notes) {
    entry.notes = String(raw.notes).slice(0, 200);
  }
  return entry;
}

function serializeDaysMap(days: Record<string, DaySchedule>): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  const entries = Object.entries(days).slice(0, 35);
  for (const [dKey, dObj] of entries) {
    if (!dKey || dKey.length !== 10) continue;
    const item: Record<string, unknown> = {
      date: dKey,
      shift: dObj?.shift || 'TB',
      manualOverride: dObj?.manualOverride ?? true,
    };
    if (dObj?.notes) {
      item.notes = String(dObj.notes).slice(0, 200);
    }
    out[dKey] = item;
  }
  return out;
}

export function groupDaysByMonth(
  days: Record<string, DaySchedule>
): Record<string, Record<string, DaySchedule>> {
  const grouped: Record<string, Record<string, DaySchedule>> = {};
  for (const [dKey, dObj] of Object.entries(days || {})) {
    if (!dKey || dKey.length !== 10) continue;
    const monthKey = dKey.slice(0, 7);
    if (!grouped[monthKey]) grouped[monthKey] = {};
    grouped[monthKey][dKey] = dObj;
  }
  return grouped;
}

function toIsoString(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val.toDate === 'function') return val.toDate().toISOString();
  return new Date().toISOString();
}

// ---- System Config ----
export async function fetchSystemRegime(): Promise<'5x2' | '6x1' | null> {
  const path = 'config/schedule';
  try {
    const snap = await getDoc(doc(db, 'config', 'schedule'));
    if (!snap.exists()) return null;
    const r = snap.data()?.regime;
    return r === '5x2' || r === '6x1' ? r : null;
  } catch (err) {
    console.warn('Firestore config read warning:', err);
    return null;
  }
}

export async function saveSystemRegime(regime: '5x2' | '6x1'): Promise<void> {
  const path = 'config/schedule';
  try {
    await setDoc(doc(db, 'config', 'schedule'), {
      regime,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---- Technicians ----
export async function fetchTechniciansCloud(): Promise<Technician[] | null> {
  const path = 'technicians';
  try {
    const q = query(collection(db, path), limit(100));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || ''),
        ddd: Number(data.ddd || 13),
        active: data.active !== false,
        shiftHours: data.shiftHours ? String(data.shiftHours) : undefined,
        phone: data.phone ? String(data.phone) : undefined,
        notes: data.notes ? String(data.notes) : undefined,
        customColor: data.customColor ? String(data.customColor) : undefined,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveTechniciansBatch(techs: Technician[]): Promise<void> {
  const path = 'technicians';
  try {
    for (let i = 0; i < techs.length; i += 400) {
      const batch = writeBatch(db);
      for (const tech of techs.slice(i, i + 400)) {
        const id = sanitizeFirestoreId(tech.id, 'tech');
        const dddNum = Number(tech.ddd);
        const safeDdd = Number.isFinite(dddNum) && dddNum >= 11 && dddNum <= 99 ? Math.round(dddNum) : 13;
        const payload: Record<string, unknown> = {
          id,
          name: String(tech.name || 'Colaborador').slice(0, 120),
          ddd: safeDdd,
          active: tech.active !== false,
          updatedAt: serverTimestamp(),
        };
        if (tech.shiftHours) payload.shiftHours = String(tech.shiftHours).slice(0, 60);
        if (tech.phone) payload.phone = String(tech.phone).slice(0, 30);
        if (tech.notes) payload.notes = String(tech.notes).slice(0, 500);
        if (tech.customColor) payload.customColor = String(tech.customColor).slice(0, 30);
        batch.set(doc(db, path, id), payload);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---- App Users ----
export async function fetchAppUsersCloud(isAdminUser: boolean, authUid: string): Promise<AppUser[]> {
  const path = 'appUsers';
  try {
    const q = isAdminUser
      ? query(collection(db, path), limit(100))
      : query(collection(db, path), where('authUid', '==', authUid), limit(10));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || ''),
        role: (data.role || 'technician') as AppUser['role'],
        pin: String(data.pin || '1234'),
        isFirstLogin: Boolean(data.isFirstLogin),
        primeiro_acesso: Boolean(data.isFirstLogin),
        technicianId: data.technicianId ? String(data.technicianId) : undefined,
        ddd: data.ddd !== undefined ? Number(data.ddd) : undefined,
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveAppUsersBatch(users: AppUser[]): Promise<void> {
  const path = 'appUsers';
  try {
    for (let i = 0; i < users.length; i += 400) {
      const batch = writeBatch(db);
      for (const u of users.slice(i, i + 400)) {
        const id = sanitizeFirestoreId(u.id, 'user');
        const rawPin = String(u.pin || '1234').trim();
        const safePin = (rawPin.length >= 4 ? rawPin : '1234').slice(0, 40);
        const payload: Record<string, unknown> = {
          id,
          name: String(u.name || 'Usuário').slice(0, 120),
          role: u.role === 'admin' || u.role === 'viewer' ? u.role : 'technician',
          pin: safePin,
          isFirstLogin: Boolean(u.primeiro_acesso ?? u.isFirstLogin ?? false),
          updatedAt: serverTimestamp(),
        };
        if (u.technicianId) payload.technicianId = sanitizeFirestoreId(u.technicianId);
        const uDdd = Number(u.ddd);
        if (u.ddd !== undefined && Number.isFinite(uDdd) && uDdd >= 11 && uDdd <= 99) {
          payload.ddd = Math.round(uDdd);
        }
        batch.set(doc(db, path, id), payload, { merge: true });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateAppUserPinCloud(
  userId: string,
  newPin: string,
  isFirstLogin: boolean
): Promise<void> {
  const id = sanitizeFirestoreId(userId);
  const path = `appUsers/${id}`;
  try {
    await updateDoc(doc(db, 'appUsers', id), {
      pin: String(newPin || '1234').slice(0, 40),
      isFirstLogin,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ---- Monthly Schedules (1 doc per YYYY-MM_techId) ----
export async function fetchAllSchedulesCloud(): Promise<{
  schedules: Record<string, TechnicianSchedule>;
  detectedRegime: '5x2' | '6x1' | null;
}> {
  const path = 'schedules';
  try {
    const q = query(collection(db, path), limit(250));
    const snap = await getDocs(q);
    const schedules: Record<string, TechnicianSchedule> = {};
    let detectedRegime: '5x2' | '6x1' | null = null;

    snap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      const techId = String(data.technicianId || '');
      const monthKey = String(data.monthKey || '');
      if (!techId || monthKey < '2026-11') return;

      if (data.regime === '5x2' || data.regime === '6x1') {
        detectedRegime = data.regime;
      }

      if (!schedules[techId]) {
        schedules[techId] = { technicianId: techId, days: {} };
      }

      const rawDays = data.days || {};
      for (const [dKey, dVal] of Object.entries(rawDays)) {
        if (dKey.slice(0, 7) < '2026-11') continue;
        schedules[techId].days[dKey] = normalizeDayEntry(dKey, dVal);
      }
    });

    return { schedules, detectedRegime };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveTechMonthScheduleCloud(
  techId: string,
  monthKey: string,
  monthDays: Record<string, DaySchedule>,
  regime: '5x2' | '6x1',
  shiftHours?: string
): Promise<void> {
  const safeTechId = sanitizeFirestoreId(techId);
  const docId = sanitizeFirestoreId(`${monthKey}_${safeTechId}`);
  const path = `schedules/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      technicianId: safeTechId,
      monthKey,
      regime,
      days: serializeDaysMap(monthDays),
      updatedAt: serverTimestamp(),
    };
    if (shiftHours) payload.shiftHours = String(shiftHours).slice(0, 60);
    await setDoc(doc(db, 'schedules', docId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveAllSchedulesBatchCloud(
  targetSchedules: Record<string, TechnicianSchedule>,
  techsList: Technician[],
  regime: '5x2' | '6x1'
): Promise<void> {
  const path = 'schedules';
  try {
    const docsToWrite: { docId: string; payload: Record<string, unknown> }[] = [];

    for (const tech of techsList) {
      const safeTechId = sanitizeFirestoreId(tech.id);
      const sched = targetSchedules[tech.id];
      if (!sched?.days) continue;
      const byMonth = groupDaysByMonth(sched.days);

      for (const [monthKey, monthDays] of Object.entries(byMonth)) {
        if (monthKey.length !== 7 || monthKey < '2026-11') continue;
        const docId = sanitizeFirestoreId(`${monthKey}_${safeTechId}`);
        const payload: Record<string, unknown> = {
          id: docId,
          technicianId: safeTechId,
          monthKey,
          regime,
          days: serializeDaysMap(monthDays),
          updatedAt: serverTimestamp(),
        };
        if (tech.shiftHours) payload.shiftHours = String(tech.shiftHours).slice(0, 60);
        docsToWrite.push({ docId, payload });
      }
    }

    for (let i = 0; i < docsToWrite.length; i += 400) {
      const batch = writeBatch(db);
      for (const item of docsToWrite.slice(i, i + 400)) {
        batch.set(doc(db, path, item.docId), item.payload);
      }
      await batch.commit();
    }

    await saveSystemRegime(regime);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteAllTeamSchedulesCloud(): Promise<void> {
  const path = 'schedules';
  try {
    const snap = await getDocs(query(collection(db, path), limit(250)));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = writeBatch(db);
      for (const d of snap.docs.slice(i, i + 400)) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---- Off Requests ----
export async function fetchOffRequestsCloud(
  isAdminUser: boolean,
  authUid: string
): Promise<OffRequest[]> {
  const path = 'offRequests';
  try {
    const q = isAdminUser
      ? query(collection(db, path), limit(200))
      : query(collection(db, path), where('createdByUid', '==', authUid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        technicianId: String(data.technicianId || ''),
        date: String(data.date || ''),
        reasonCategory: (data.reasonCategory || 'pessoal') as OffRequest['reasonCategory'],
        notes: Array.isArray(data.notes) ? data.notes.map(String) : [],
        priority: (data.priority || 'alta') as OffRequest['priority'],
        createdAt: toIsoString(data.createdAt),
        status: (data.status || 'pendente') as OffRequest['status'],
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createOffRequestCloud(
  req: OffRequest,
  technicianName: string,
  authUid: string
): Promise<void> {
  const docId = sanitizeFirestoreId(req.id, `req-${Date.now()}`);
  const path = `offRequests/${docId}`;
  try {
    const notesList = (req.notes || []).slice(0, 20).map((n) => String(n).slice(0, 300));
    await setDoc(doc(db, 'offRequests', docId), {
      id: docId,
      technicianId: sanitizeFirestoreId(req.technicianId),
      technicianName: String(technicianName || 'Colaborador').slice(0, 120),
      date: String(req.date).slice(0, 10),
      reasonCategory: req.reasonCategory || 'pessoal',
      notes: notesList,
      priority: req.priority || 'alta',
      status: 'pendente',
      createdByUid: authUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateOffRequestStatusCloud(
  id: string,
  status: OffRequest['status'],
  notes?: string[]
): Promise<void> {
  const docId = sanitizeFirestoreId(id);
  const path = `offRequests/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      status,
      updatedAt: serverTimestamp(),
    };
    if (notes) {
      payload.notes = notes.slice(0, 20).map((n) => String(n).slice(0, 300));
    }
    await updateDoc(doc(db, 'offRequests', docId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteOffRequestCloud(id: string): Promise<void> {
  const docId = sanitizeFirestoreId(id);
  const path = `offRequests/${docId}`;
  try {
    await deleteDoc(doc(db, 'offRequests', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---- Atestados ----
export async function fetchAtestadosCloud(
  isAdminUser: boolean,
  authUid: string
): Promise<Atestado[]> {
  const path = 'atestados';
  try {
    const q = isAdminUser
      ? query(collection(db, path), limit(100))
      : query(collection(db, path), where('createdByUid', '==', authUid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          technicianId: String(data.technicianId || ''),
          technicianName: String(data.technicianName || ''),
          ddd: Number(data.ddd || 13),
          dataAtestado: String(data.dataAtestado || ''),
          mesReferencia: String(data.mesReferencia || ''),
          diasAfastamento: Number(data.diasAfastamento || 1),
          medicoOuClinica: data.medicoOuClinica ? String(data.medicoOuClinica) : undefined,
          cid: data.cid ? String(data.cid) : undefined,
          observacoes: data.observacoes ? String(data.observacoes) : undefined,
          fileName: String(data.fileName || 'atestado.pdf'),
          fileType: String(data.fileType || 'application/pdf'),
          fileData: data.fileData ? String(data.fileData) : undefined,
          fileSize: data.fileSize !== undefined ? Number(data.fileSize) : undefined,
          createdAt: toIsoString(data.createdAt),
        };
      })
      .sort((a, b) => (b.createdAt || b.dataAtestado).localeCompare(a.createdAt || a.dataAtestado));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createAtestadoCloud(att: Atestado, authUid: string): Promise<string> {
  const docId = sanitizeFirestoreId(att.id, `att-${Date.now()}`);
  const path = `atestados/${docId}`;
  try {
    if (att.fileData && att.fileData.length > 750000) {
      throw new Error('Arquivo do atestado excede o limite de 750 KB do Firestore. Comprima a imagem/PDF e tente novamente.');
    }
    const payload: Record<string, unknown> = {
      id: docId,
      technicianId: sanitizeFirestoreId(att.technicianId),
      technicianName: String(att.technicianName || 'Colaborador').slice(0, 120),
      ddd: Number(att.ddd || 13),
      dataAtestado: String(att.dataAtestado || '').slice(0, 10),
      mesReferencia: String(att.mesReferencia || '').slice(0, 20),
      diasAfastamento: Math.max(1, Math.min(365, Number(att.diasAfastamento || 1))),
      fileName: String(att.fileName || 'atestado.pdf').slice(0, 180),
      fileType: String(att.fileType || 'application/pdf').slice(0, 100),
      createdByUid: authUid,
      createdAt: serverTimestamp(),
    };
    if (att.medicoOuClinica) payload.medicoOuClinica = String(att.medicoOuClinica).slice(0, 160);
    if (att.cid) payload.cid = String(att.cid).slice(0, 40);
    if (att.observacoes) payload.observacoes = String(att.observacoes).slice(0, 500);
    if (att.fileData) payload.fileData = att.fileData;
    if (att.fileSize !== undefined) payload.fileSize = Math.min(1048576, Number(att.fileSize));

    await setDoc(doc(db, 'atestados', docId), payload);
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteAtestadoCloud(id: string): Promise<void> {
  const docId = sanitizeFirestoreId(id);
  const path = `atestados/${docId}`;
  try {
    await deleteDoc(doc(db, 'atestados', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---- Banco de Horas ----
export async function fetchBancoHorasCloud(): Promise<BancoHorasRecord[]> {
  const path = 'bancoHoras';
  try {
    const q = query(collection(db, path), limit(500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        matricula: String(data.matricula || ''),
        nome_colaborador: String(data.nome_colaborador || ''),
        cargo: data.cargo ? String(data.cargo) : undefined,
        status: String(data.status || 'CRÉDITO'),
        descricao: data.descricao ? String(data.descricao) : undefined,
        data_realizacao: data.data_realizacao ? String(data.data_realizacao) : undefined,
        data_vencimento: data.data_vencimento ? String(data.data_vencimento) : undefined,
        saldo_a_compensar: String(data.saldo_compensar || '00:00'),
        saldo_compensar: String(data.saldo_compensar || '00:00'),
        a_vencer_em_dias: Number(data.a_vencer_em_dias || 0),
        updated_at: toIsoString(data.updatedAt),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function replaceAllBancoHorasCloud(records: BancoHorasRecord[]): Promise<void> {
  const path = 'bancoHoras';
  try {
    // 1. Delete existing records
    const existingSnap = await getDocs(query(collection(db, path), limit(500)));
    for (let i = 0; i < existingSnap.docs.length; i += 400) {
      const batch = writeBatch(db);
      for (const d of existingSnap.docs.slice(i, i + 400)) {
        batch.delete(d.ref);
      }
      await batch.commit();
    }

    // 2. Write new records in batches
    const capped = records.slice(0, 500);
    for (let i = 0; i < capped.length; i += 400) {
      const batch = writeBatch(db);
      capped.slice(i, i + 400).forEach((r, idx) => {
        const docId = sanitizeFirestoreId(`bh-${i + idx}-${r.matricula || 'x'}`, `bh-${i + idx}`);
        const descUpper = String(r.descricao || '').toUpperCase();
        const rawSaldo = String(r.saldo_compensar || r.saldo_a_compensar || '00:00').slice(0, 30);
        const isDeb =
          descUpper.includes('DEBITO') ||
          descUpper.includes('DÉBITO') ||
          rawSaldo.startsWith('-');
        const payload: Record<string, unknown> = {
          id: docId,
          matricula: String(r.matricula || '').trim().slice(0, 60),
          nome_colaborador: String(r.nome_colaborador || 'Colaborador').trim().slice(0, 140),
          status: isDeb ? 'DÉBITO' : 'CRÉDITO',
          saldo_compensar: rawSaldo,
          a_vencer_em_dias: Number(r.a_vencer_em_dias || 0),
          updatedAt: serverTimestamp(),
        };
        if (r.cargo) payload.cargo = String(r.cargo).trim().slice(0, 120);
        if (r.descricao) payload.descricao = String(r.descricao).trim().slice(0, 240);
        if (r.data_realizacao) payload.data_realizacao = String(r.data_realizacao).slice(0, 20);
        if (r.data_vencimento) payload.data_vencimento = String(r.data_vencimento).slice(0, 20);
        batch.set(doc(db, path, docId), payload);
      });
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---- Private Gestores Access & Data (STRICTLY Rosemiro & William) ----
export async function fetchWilliamEmailConfig(): Promise<string> {
  const path = 'gestorAccess/config';
  try {
    const snap = await getDoc(doc(db, 'gestorAccess', 'config'));
    if (!snap.exists()) return '';
    return String(snap.data()?.williamEmail || '');
  } catch {
    return '';
  }
}

export async function saveWilliamEmailConfig(williamEmail: string): Promise<void> {
  const path = 'gestorAccess/config';
  try {
    await setDoc(doc(db, 'gestorAccess', 'config'), {
      williamEmail: williamEmail.trim().toLowerCase().slice(0, 160),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchGestoresProfilesCloud(): Promise<GestorProfileData[] | null> {
  const path = 'gestoresProfiles';
  try {
    const snap = await getDocs(query(collection(db, path), limit(5)));
    if (snap.empty) return null;
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: data.id as 'gestor-rosemiro' | 'gestor-william',
        name: String(data.name || ''),
        roleLabel: String(data.roleLabel || ''),
        ddd: Number(data.ddd || 19),
        shiftHours: String(data.shiftHours || '08:00 AS 17:48'),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveGestorProfileCloud(profile: GestorProfileData): Promise<void> {
  const path = `gestoresProfiles/${profile.id}`;
  try {
    await setDoc(doc(db, 'gestoresProfiles', profile.id), {
      id: profile.id,
      name: String(profile.name).slice(0, 120),
      roleLabel: String(profile.roleLabel).slice(0, 80),
      ddd: Number(profile.ddd || 19),
      shiftHours: String(profile.shiftHours || '08:00 AS 17:48').slice(0, 60),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchGestoresSchedulesCloud(): Promise<Record<string, TechnicianSchedule>> {
  const path = 'gestoresSchedules';
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    const result: Record<string, TechnicianSchedule> = {
      'gestor-rosemiro': { technicianId: 'gestor-rosemiro', days: {} },
      'gestor-william': { technicianId: 'gestor-william', days: {} },
    };

    snap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      const gId = String(data.gestorId || '');
      if (gId !== 'gestor-rosemiro' && gId !== 'gestor-william') return;
      const rawDays = data.days || {};
      for (const [dKey, dVal] of Object.entries(rawDays)) {
        result[gId].days[dKey] = normalizeDayEntry(dKey, dVal);
      }
    });

    return result;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveGestorMonthScheduleCloud(
  gestorId: 'gestor-rosemiro' | 'gestor-william',
  monthKey: string,
  monthDays: Record<string, DaySchedule>,
  shiftHours?: string
): Promise<void> {
  const docId = sanitizeFirestoreId(`${monthKey}_${gestorId}`);
  const path = `gestoresSchedules/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      gestorId,
      monthKey,
      days: serializeDaysMap(monthDays),
      updatedAt: serverTimestamp(),
    };
    if (shiftHours) payload.shiftHours = String(shiftHours).slice(0, 60);
    await setDoc(doc(db, 'gestoresSchedules', docId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveAllGestoresSchedulesCloud(
  schedMap: Record<string, TechnicianSchedule>,
  profiles: GestorProfileData[]
): Promise<void> {
  const path = 'gestoresSchedules';
  try {
    const batch = writeBatch(db);
    for (const p of profiles) {
      batch.set(doc(db, 'gestoresProfiles', p.id), {
        id: p.id,
        name: String(p.name).slice(0, 120),
        roleLabel: String(p.roleLabel).slice(0, 80),
        ddd: Number(p.ddd || 19),
        shiftHours: String(p.shiftHours || '08:00 AS 17:48').slice(0, 60),
        updatedAt: serverTimestamp(),
      });

      const gDays = schedMap[p.id]?.days || {};
      const byMonth = groupDaysByMonth(gDays);
      for (const [monthKey, monthDays] of Object.entries(byMonth)) {
        if (monthKey.length !== 7) continue;
        const docId = sanitizeFirestoreId(`${monthKey}_${p.id}`);
        const payload: Record<string, unknown> = {
          id: docId,
          gestorId: p.id,
          monthKey,
          shiftHours: String(p.shiftHours || '08:00 AS 17:48').slice(0, 60),
          days: serializeDaysMap(monthDays),
          updatedAt: serverTimestamp(),
        };
        batch.set(doc(db, path, docId), payload);
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---- Single-Document Real-Time Team State (appData/state) ----
// Compact team-only mirror (1 read per change via onSnapshot).
// NEVER stores private gestoresSchedules, atestados, or user PINs.
const PRIVATE_GESTOR_IDS = new Set(['gestor-rosemiro', 'gestor-william']);

export interface AppDataStateSnapshot {
  regime: '5x2' | '6x1';
  schedules: Record<string, TechnicianSchedule>;
  technicians?: Technician[];
  version: number;
  updatedAt: string;
}

function parseAppDataDoc(data: any): AppDataStateSnapshot | null {
  if (!data || typeof data !== 'object') return null;

  const regime: '5x2' | '6x1' = data.regime === '6x1' ? '6x1' : '5x2';
  const techsList: Technician[] | undefined = Array.isArray(data.technicians)
    ? data.technicians
        .filter((t: any) => t && t.id && !PRIVATE_GESTOR_IDS.has(String(t.id)))
        .map((t: any) => ({
          id: String(t.id),
          name: String(t.name || ''),
          ddd: Number(t.ddd || 13),
          active: t.active !== false,
          shiftHours: t.shiftHours ? String(t.shiftHours) : undefined,
        }))
    : undefined;

  const shiftHoursByTech = new Map<string, string>();
  if (techsList) {
    techsList.forEach((t) => {
      if (t.shiftHours) shiftHoursByTech.set(t.id, t.shiftHours);
    });
  }

  const schedules: Record<string, TechnicianSchedule> = {};
  const rawCompact = data.schedulesCompact;
  if (rawCompact && typeof rawCompact === 'object') {
    for (const [techId, daysMap] of Object.entries(rawCompact)) {
      if (!techId || PRIVATE_GESTOR_IDS.has(techId) || !daysMap || typeof daysMap !== 'object') {
        continue;
      }
      const parsedDays: Record<string, DaySchedule> = {};
      for (const [dKey, shiftVal] of Object.entries(daysMap as Record<string, unknown>)) {
        if (!dKey || dKey.length !== 10 || dKey.slice(0, 7) < '2026-11') continue;
        const rawShift = typeof shiftVal === 'string' ? shiftVal : 'TB';
        const shift = (rawShift === 'T' ? 'TB' : rawShift === 'F' ? 'FG' : rawShift) as ShiftType;
        parsedDays[dKey] = {
          date: dKey,
          shift,
          manualOverride: true,
          notes: shiftHoursByTech.get(techId),
        };
      }
      schedules[techId] = { technicianId: techId, days: parsedDays };
    }
  }

  return {
    regime,
    schedules,
    technicians: techsList && techsList.length > 0 ? techsList : undefined,
    version: Number(data.version || 0),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export async function fetchAppDataStateCloud(): Promise<AppDataStateSnapshot | null> {
  const path = 'appData/state';
  try {
    const snap = await getDoc(doc(db, 'appData', 'state'));
    if (!snap.exists()) return null;
    return parseAppDataDoc(snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveAppDataStateCloud(
  schedules: Record<string, TechnicianSchedule>,
  techsList: Technician[],
  regime: '5x2' | '6x1'
): Promise<void> {
  const path = 'appData/state';
  try {
    const schedulesCompact: Record<string, Record<string, string>> = {};
    const validTechs = techsList
      .filter((t) => t && t.id && !PRIVATE_GESTOR_IDS.has(t.id))
      .slice(0, 100);

    for (const tech of validTechs) {
      const safeId = sanitizeFirestoreId(tech.id, 'tech');
      const sched = schedules[tech.id];
      if (!sched?.days) continue;
      const compactDays: Record<string, string> = {};
      for (const [dKey, dayObj] of Object.entries(sched.days)) {
        if (!dKey || dKey.length !== 10 || dKey.slice(0, 7) < '2026-11') continue;
        compactDays[dKey] = String(dayObj?.shift || 'TB').slice(0, 6);
      }
      schedulesCompact[safeId] = compactDays;
    }

    const techSummaries = validTechs.map((t) => {
      const dddNum = Number(t.ddd);
      const safeDdd = Number.isFinite(dddNum) && dddNum >= 11 && dddNum <= 99 ? Math.round(dddNum) : 13;
      const summary: Record<string, unknown> = {
        id: sanitizeFirestoreId(t.id, 'tech'),
        name: String(t.name || 'Colaborador').slice(0, 120),
        ddd: safeDdd,
        active: t.active !== false,
      };
      if (t.shiftHours) {
        summary.shiftHours = String(t.shiftHours).slice(0, 60);
      }
      return summary;
    });

    await setDoc(doc(db, 'appData', 'state'), {
      regime: regime === '6x1' ? '6x1' : '5x2',
      schedulesCompact,
      technicians: techSummaries,
      version: Math.floor(Date.now()),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeAppDataStateCloud(
  onData: (snapshot: AppDataStateSnapshot) => void,
  onError?: (err: unknown) => void
): () => void {
  const path = 'appData/state';
  return onSnapshot(
    doc(db, 'appData', 'state'),
    (docSnap) => {
      if (!docSnap.exists()) return;
      const parsed = parseAppDataDoc(docSnap.data());
      if (parsed) {
        onData(parsed);
      }
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        handleFirestoreError(error, OperationType.GET, path);
      }
    }
  );
}

