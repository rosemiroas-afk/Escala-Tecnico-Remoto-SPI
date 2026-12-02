import * as XLSX from 'xlsx';
import { ShiftType } from '../types';
import { parseDateKey } from './dateUtils';

export interface ParsedScheduleRow {
  date: string; // YYYY-MM-DD
  name: string;
  ddd?: number;
  shiftHours?: string;
  status: ShiftType;
}

export interface ParseResult {
  rows: ParsedScheduleRow[];
  totalLines: number;
  validRowsCount: number;
  uniqueNames: string[];
  errors: string[];
}

const MONTH_ABBR_MAP: Record<string, number> = {
  jan: 1,
  janeiro: 1,
  fev: 2,
  feb: 2,
  fevereiro: 2,
  mar: 3,
  marco: 3,
  março: 3,
  abr: 4,
  apr: 4,
  abril: 4,
  mai: 5,
  may: 5,
  maio: 5,
  jun: 6,
  junho: 6,
  jul: 7,
  julho: 7,
  ago: 8,
  aug: 8,
  agosto: 8,
  set: 9,
  sep: 9,
  setembro: 9,
  out: 10,
  oct: 10,
  outubro: 10,
  nov: 11,
  novembro: 11,
  dez: 12,
  dec: 12,
  dezembro: 12
};

export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // remove diacritics
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDateToIso(raw: string): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^["']|["']$/g, '');

  // Format: YYYY-MM-DD
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(clean)) {
    const [y, m, d] = clean.split('-');
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // Format: DD/MM/YYYY or DD-MM-YYYY
  if (/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(clean)) {
    const parts = clean.split(/[/-]/);
    const day = parts[0].padStart(2, '0');
    const month = parts[1].padStart(2, '0');
    const year = parts[2];
    return `${year}-${month}-${day}`;
  }

  // Format: DD/MM/YY or DD-MM-YY
  if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2}$/.test(clean)) {
    const parts = clean.split(/[/-]/);
    const day = parts[0].padStart(2, '0');
    const month = parts[1].padStart(2, '0');
    const year = `20${parts[2]}`;
    return `${year}-${month}-${day}`;
  }

  return null;
}

interface ParsedHeaderDateToken {
  day: number;
  month: number;
  year?: number;
}

function parseHeaderDateToken(rawValue: unknown, formattedValue: unknown): ParsedHeaderDateToken | null {
  // 1. Handle numeric Excel date serial (e.g. 46357)
  if (typeof rawValue === 'number' && rawValue > 35000 && rawValue < 80000) {
    const parsed = XLSX.SSF.parse_date_code(rawValue);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return { day: parsed.d, month: parsed.m, year: parsed.y };
    }
  }

  // 2. Handle JS Date object if any
  if (rawValue instanceof Date && !isNaN(rawValue.getTime())) {
    return {
      day: rawValue.getDate(),
      month: rawValue.getMonth() + 1,
      year: rawValue.getFullYear()
    };
  }

  const clean = String(formattedValue ?? rawValue ?? '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .split(/\s+/)[0] // strip weekday suffix like "01/dez (Ter)" -> "01/dez"
    .toLowerCase();

  if (!clean) return null;

  // Full ISO: YYYY-MM-DD
  const isoMatch = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    return { year: Number(isoMatch[1]), month: Number(isoMatch[2]), day: Number(isoMatch[3]) };
  }

  // Full numeric: DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
  const fullNumMatch = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (fullNumMatch) {
    const y = fullNumMatch[3].length === 2 ? Number(`20${fullNumMatch[3]}`) : Number(fullNumMatch[3]);
    return { day: Number(fullNumMatch[1]), month: Number(fullNumMatch[2]), year: y };
  }

  // DD/mmm or DD-mmm or DD/mmm/YYYY or DD-mmm-YY (e.g. "01/dez", "02/jan", "1-dez")
  const ptMonthMatch = clean.match(/^(\d{1,2})[/-]([a-zç]+)(?:[/-](\d{2,4}))?$/);
  if (ptMonthMatch) {
    const day = Number(ptMonthMatch[1]);
    const monthKey = ptMonthMatch[2].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const month = MONTH_ABBR_MAP[monthKey];
    if (month && day >= 1 && day <= 31) {
      let year: number | undefined;
      if (ptMonthMatch[3]) {
        year = ptMonthMatch[3].length === 2 ? Number(`20${ptMonthMatch[3]}`) : Number(ptMonthMatch[3]);
      }
      return { day, month, year };
    }
  }

  // Short numeric DD/MM (e.g. "01/12")
  const shortNumMatch = clean.match(/^(\d{1,2})[/-](\d{1,2})$/);
  if (shortNumMatch) {
    const day = Number(shortNumMatch[1]);
    const month = Number(shortNumMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { day, month };
    }
  }

  return null;
}

function inferInitialYear(firstMonth: number, refDate: Date): number {
  const refYear = refDate.getFullYear();
  const refMonth = refDate.getMonth() + 1;
  const refTotal = refYear * 12 + refMonth;

  let bestYear = refYear;
  let minDiff = Infinity;
  for (const candidate of [refYear - 1, refYear, refYear + 1]) {
    const diff = Math.abs(candidate * 12 + firstMonth - refTotal);
    if (diff < minDiff) {
      minDiff = diff;
      bestYear = candidate;
    }
  }
  return bestYear;
}

export function normalizeShiftCode(raw: string): ShiftType {
  const clean = raw.trim().toUpperCase().replace(/^["']|["']$/g, '');
  if (clean === 'T') return 'TB';
  if (clean === 'F') return 'FG';
  if (clean === 'FE') return 'FR';
  if (clean === 'LI') return 'LIC';
  if (clean === 'AT') return 'A';

  const validCodes: ShiftType[] = ['TB', 'FG', 'FD', 'FR', 'FN', 'FB', 'FC', 'LIC', 'A', 'LP', 'TR', 'FM', 'FP'];
  if (validCodes.includes(clean as ShiftType)) {
    return clean as ShiftType;
  }

  return clean ? (clean as ShiftType) : 'TB';
}

function detectDelimiter(lines: string[]): string {
  let semicolonCount = 0;
  let commaCount = 0;
  let tabCount = 0;

  for (const line of lines.slice(0, 15)) {
    semicolonCount += (line.match(/;/g) || []).length;
    commaCount += (line.match(/,/g) || []).length;
    tabCount += (line.match(/\t/g) || []).length;
  }

  if (tabCount > semicolonCount && tabCount > commaCount) return '\t';
  if (semicolonCount >= commaCount && semicolonCount > 0) return ';';
  return ',';
}

function parseCsvLine(line: string, delimiter: string): string[] {
  if (!line.includes('"')) {
    return line.split(delimiter).map(s => s.trim());
  }

  const result: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += c;
    }
  }
  result.push(cur.trim());
  return result;
}

function tryParseWideMatrix(
  formattedMatrix: any[][],
  rawMatrix: any[][],
  referenceDates?: string[]
): ParseResult | null {
  if (!formattedMatrix || formattedMatrix.length < 2) return null;

  let headerRowIdx = -1;
  let nameColIdx = -1;
  let dddColIdx = -1;
  let escalaColIdx = -1;
  let dateTokens: { colIdx: number; token: ParsedHeaderDateToken }[] = [];

  for (let r = 0; r < Math.min(6, formattedMatrix.length); r++) {
    const row = formattedMatrix[r] || [];
    const rawRow = rawMatrix[r] || row;

    let foundNameIdx = -1;
    let foundDddIdx = -1;
    let foundEscalaIdx = -1;
    const foundDates: { colIdx: number; token: ParsedHeaderDateToken }[] = [];

    for (let c = 0; c < row.length; c++) {
      const cellStr = String(row[c] ?? '').trim();
      const norm = normalizeName(cellStr);

      if (foundNameIdx === -1 && (norm === 'NOME' || norm === 'COLABORADOR' || norm === 'TECNICO' || norm.includes('TECNICO  REGIAO'))) {
        foundNameIdx = c;
        continue;
      }
      if (foundDddIdx === -1 && (norm === 'DDD' || norm === 'REGIAO')) {
        foundDddIdx = c;
        continue;
      }
      if (foundEscalaIdx === -1 && (norm === 'ESCALA' || norm === 'HORARIO' || norm === 'TURNO' || norm.includes('ESCALA HORARIO'))) {
        foundEscalaIdx = c;
        continue;
      }

      const token = parseHeaderDateToken(rawRow[c], row[c]);
      if (token) {
        foundDates.push({ colIdx: c, token });
      }
    }

    if (foundNameIdx !== -1 && foundDates.length >= 2) {
      headerRowIdx = r;
      nameColIdx = foundNameIdx;
      dddColIdx = foundDddIdx;
      escalaColIdx = foundEscalaIdx;
      dateTokens = foundDates;
      break;
    }
  }

  if (headerRowIdx === -1 || dateTokens.length === 0) {
    return null;
  }

  const refDate =
    referenceDates && referenceDates.length > 0 ? parseDateKey(referenceDates[0]) : new Date();

  let rollingYear = dateTokens[0].token.year ?? inferInitialYear(dateTokens[0].token.month, refDate);
  let prevMonth: number | null = null;

  const dateCols: { colIdx: number; isoDate: string }[] = [];
  for (const { colIdx, token } of dateTokens) {
    if (token.year) {
      rollingYear = token.year;
    } else if (prevMonth !== null && token.month < prevMonth) {
      rollingYear += 1;
    }
    prevMonth = token.month;
    const isoDate = `${rollingYear}-${String(token.month).padStart(2, '0')}-${String(token.day).padStart(2, '0')}`;
    dateCols.push({ colIdx, isoDate });
  }

  const rows: ParsedScheduleRow[] = [];
  const errors: string[] = [];
  const uniqueNamesSet = new Set<string>();
  let processedLines = 0;

  for (let r = headerRowIdx + 1; r < formattedMatrix.length; r++) {
    const row = formattedMatrix[r] || [];
    const rawName = String(row[nameColIdx] ?? '').trim().replace(/^["']|["']$/g, '');
    if (!rawName) continue;

    const normName = normalizeName(rawName);
    if (
      normName === 'ATUANTES DIA' ||
      normName === 'TOTAL FOLGANDO NO DIA' ||
      normName === 'NOME' ||
      normName === 'CODIGO' ||
      normName.startsWith('LEGENDA')
    ) {
      continue;
    }

    processedLines++;

    let parsedDdd: number | undefined;
    if (dddColIdx !== -1) {
      const dddDigits = String(row[dddColIdx] ?? '').replace(/\D/g, '');
      if (dddDigits) {
        const d = parseInt(dddDigits, 10);
        if (!isNaN(d)) parsedDdd = d;
      }
    }

    const cleanEscala =
      escalaColIdx !== -1
        ? String(row[escalaColIdx] ?? '').trim().replace(/^["']|["']$/g, '') || undefined
        : undefined;

    for (const { colIdx, isoDate } of dateCols) {
      const rawCell = String(row[colIdx] ?? '').trim();
      if (!rawCell) continue;
      const status = normalizeShiftCode(rawCell);

      rows.push({
        date: isoDate,
        name: rawName,
        ddd: parsedDdd,
        shiftHours: cleanEscala,
        status
      });
    }

    uniqueNamesSet.add(rawName);
  }

  return {
    rows,
    totalLines: processedLines,
    validRowsCount: rows.length,
    uniqueNames: Array.from(uniqueNamesSet),
    errors
  };
}

/**
 * Parses structured long CSV/text schedule with pattern:
 * Data, Nome, DDD, Escala (Horário), Status
 * Also supports wide matrix CSV/TSV format: NOME, DDD, ESCALA, 01/dez, 02/dez, ...
 */
export function parseScheduleLongCsv(content: string, referenceDates?: string[]): ParseResult {
  // Strip UTF-8 BOM if present
  const cleanContent = content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content;
  const rawLines = cleanContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  if (rawLines.length === 0) {
    return {
      rows: [],
      totalLines: 0,
      validRowsCount: 0,
      uniqueNames: [],
      errors: ['O arquivo selecionado está vazio.']
    };
  }

  const delimiter = detectDelimiter(rawLines);
  const matrixRows = rawLines.map(line => parseCsvLine(line, delimiter));
  const wideResult = tryParseWideMatrix(matrixRows, matrixRows, referenceDates);
  if (wideResult) {
    return wideResult;
  }

  const rows: ParsedScheduleRow[] = [];
  const errors: string[] = [];
  const uniqueNamesSet = new Set<string>();

  let dataColIdx = 0;
  let nomeColIdx = 1;
  let dddColIdx = 2;
  let escalaColIdx = 3;
  let statusColIdx = 4;

  let startIndex = 0;
  const firstLineCols = matrixRows[0].map(c => c.toLowerCase());

  // Check if first row is header
  const isHeader = firstLineCols.some(c =>
    c.includes('data') ||
    c.includes('nome') ||
    c.includes('status') ||
    c.includes('colaborador') ||
    c.includes('escala')
  );

  if (isHeader) {
    startIndex = 1;
    firstLineCols.forEach((col, idx) => {
      if (col.includes('data') || col.includes('date')) dataColIdx = idx;
      else if (col.includes('nome') || col.includes('tecnico') || col.includes('colaborador')) nomeColIdx = idx;
      else if (col.includes('ddd') || col.includes('regiao')) dddColIdx = idx;
      else if (col.includes('escala') || col.includes('horario') || col.includes('turno')) {
        // If status isn't matched yet and column is just 'status', statusColIdx wins
        if (!col.includes('status')) escalaColIdx = idx;
      }
      if (col.includes('status') || col.includes('legenda')) statusColIdx = idx;
    });
  }

  for (let i = startIndex; i < rawLines.length; i++) {
    const cols = matrixRows[i];
    if (cols.length < 2) continue;

    let rawDate = cols[dataColIdx] ?? '';
    let rawNome = cols[nomeColIdx] ?? '';
    let rawDdd = cols[dddColIdx] ?? '';
    let rawEscala = cols[escalaColIdx] ?? '';
    let rawStatus = cols[statusColIdx] ?? '';

    // Smart fallback if indices didn't match perfectly (e.g. 4 columns without DDD)
    if (!parseDateToIso(rawDate)) {
      // Find the column that has a valid date
      const foundDateIdx = cols.findIndex(c => parseDateToIso(c) !== null);
      if (foundDateIdx !== -1) {
        rawDate = cols[foundDateIdx];
        // Guess other columns
        const remaining = cols.filter((_, idx) => idx !== foundDateIdx);
        if (remaining.length >= 1) rawNome = remaining[0];
        if (remaining.length >= 2) {
          // Last column is usually status
          rawStatus = remaining[remaining.length - 1];
        }
      }
    }

    const isoDate = parseDateToIso(rawDate);
    if (!isoDate) {
      errors.push(`Linha ${i + 1}: Data inválida "${rawDate}"`);
      continue;
    }

    const cleanNome = rawNome.trim().replace(/^["']|["']$/g, '').toUpperCase();
    if (!cleanNome) {
      errors.push(`Linha ${i + 1}: Nome do colaborador não informado`);
      continue;
    }

    const cleanStatus = normalizeShiftCode(rawStatus);

    let parsedDdd: number | undefined;
    const dddDigits = rawDdd.replace(/\D/g, '');
    if (dddDigits) {
      const d = parseInt(dddDigits, 10);
      if (!isNaN(d)) parsedDdd = d;
    }

    const cleanEscala = rawEscala ? rawEscala.trim().replace(/^["']|["']$/g, '') : undefined;

    rows.push({
      date: isoDate,
      name: cleanNome,
      ddd: parsedDdd,
      shiftHours: cleanEscala,
      status: cleanStatus
    });

    uniqueNamesSet.add(cleanNome);
  }

  return {
    rows,
    totalLines: rawLines.length - startIndex,
    validRowsCount: rows.length,
    uniqueNames: Array.from(uniqueNamesSet),
    errors
  };
}

/**
 * Unified parser for Excel (.xlsx/.xls) and CSV/TSV/TXT schedule spreadsheets.
 * Automatically recognizes the wide matrix format (NOME | DDD | ESCALA | 01/dez | 02/dez...)
 * as well as the legacy long CSV format.
 */
export async function parseScheduleFile(file: File, referenceDates?: string[]): Promise<ParseResult> {
  const lowerName = file.name.toLowerCase();
  const isExcel = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');

  if (isExcel) {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) {
      return {
        rows: [],
        totalLines: 0,
        validRowsCount: 0,
        uniqueNames: [],
        errors: ['A planilha Excel selecionada não possui abas válidas.']
      };
    }

    const ws = wb.Sheets[sheetName];
    const formattedMatrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: false });
    const rawMatrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: true });

    const wideResult = tryParseWideMatrix(formattedMatrix, rawMatrix, referenceDates);
    if (wideResult) {
      return wideResult;
    }

    // Fallback: try parsing first sheet as CSV if it was an Excel long table
    const csvText = XLSX.utils.sheet_to_csv(ws, { FS: ';' });
    return parseScheduleLongCsv(csvText, referenceDates);
  }

  const text = await file.text();
  return parseScheduleLongCsv(text, referenceDates);
}
