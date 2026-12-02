import * as XLSX from 'xlsx';
import { Technician, TechnicianSchedule, OffRequest, SchedulePeriod } from '../types';
import { formatDisplayDate, parseDateKey, isSaturday, isSunday, extractWeekends, MONTHS_PT } from './dateUtils';
import { validateSchedule, isWorkingShift, isOffShift } from './validator';

const MONTHS_SHORT_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function formatExcelDateHeader(dateKey: string): string {
  const dt = parseDateKey(dateKey);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mmm = MONTHS_SHORT_PT[dt.getMonth()];
  return `${dd}/${mmm}`;
}

export function exportScheduleToExcel(
  technicians: Technician[],
  schedules: Record<string, TechnicianSchedule>,
  dates: string[],
  period: SchedulePeriod,
  _offRequests: OffRequest[]
) {
  const wb = XLSX.utils.book_new();
  const sortedTechs = [...technicians]
    .filter(t => t.active)
    .sort((a, b) => a.ddd - b.ddd || a.name.localeCompare(b.name, 'pt-BR'));

  // Clean flat matrix matching exact spreadsheet template:
  // NOME | DDD | ESCALA | 01/dez | 02/dez | ...
  const headerRow = ['NOME', 'DDD', 'ESCALA', ...dates.map(formatExcelDateHeader)];
  const rows: any[][] = [headerRow];

  for (const tech of sortedTechs) {
    const techSched = schedules[tech.id];
    const rowData: any[] = [
      tech.name,
      tech.ddd,
      tech.shiftHours || '08:00 AS 16:20'
    ];

    for (const d of dates) {
      const rawShift = techSched?.days[d]?.shift || 'TB';
      const shift =
        rawShift === 'T'
          ? 'TB'
          : rawShift === 'F'
          ? 'FG'
          : rawShift === 'FE'
          ? 'FR'
          : rawShift === 'LI'
          ? 'LIC'
          : rawShift === 'AT'
          ? 'A'
          : rawShift;
      rowData.push(shift);
    }

    rows.push(rowData);
  }

  const wsEscala = XLSX.utils.aoa_to_sheet(rows);
  wsEscala['!cols'] = [
    { wch: 28 },
    { wch: 6 },
    { wch: 16 },
    ...dates.map(() => ({ wch: 7 }))
  ];

  XLSX.utils.book_append_sheet(wb, wsEscala, 'ESCALA SPI');

  const fileName = `Escala_Tecnico_Remoto_SPI_${period.name.replace(/\s+/g, '_')}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

export function generateIndividualWhatsAppMessage(
  tech: Technician,
  schedule: TechnicianSchedule,
  dates: string[],
  period: SchedulePeriod,
  offRequests: OffRequest[]
): string {
  const techRequests = offRequests.filter(r => r.technicianId === tech.id);
  const weekends = extractWeekends(dates);

  const offDays: string[] = [];
  const doubleWeekends: string[] = [];

  for (const d of dates) {
    const rawShift = schedule?.days[d]?.shift;
    const shift = rawShift === 'T' ? 'TB' : rawShift === 'F' ? 'FG' : rawShift;
    if (isOffShift(shift)) {
      let typeLabel = 'Folga Regular';
      if (shift === 'FD') typeLabel = 'Folga Dupla';
      else if (shift === 'FC') typeLabel = 'Folga Compensada';
      else if (shift === 'FR') typeLabel = 'Férias';
      else if (shift === 'LIC' || shift === 'A') typeLabel = 'Afastado';
      else if (shift === 'LP') typeLabel = 'Licença';
      else if (shift === 'TR') typeLabel = 'Treinamento';

      offDays.push(`${formatDisplayDate(d)} (${typeLabel})`);
    }
  }

  for (const wk of weekends) {
    const sat = schedule?.days[wk.saturday]?.shift;
    const sun = schedule?.days[wk.sunday]?.shift;
    if ((sat === 'FD' || sat === 'FG' || sat === 'F') && (sun === 'FD' || sun === 'FG' || sun === 'F')) {
      doubleWeekends.push(`${formatDisplayDate(wk.saturday)} e ${formatDisplayDate(wk.sunday)}`);
    }
  }

  let msg = `📅 *ESCALA TÉCNICO REMOTO SPI - 6x1*\n`;
  msg += `👤 *Técnico:* ${tech.name}\n`;
  msg += `📍 *Região:* DDD ${tech.ddd}\n`;
  msg += `⏰ *Horário / Turno:* ${tech.shiftHours || '08:00 AS 16:20'}\n`;
  msg += `🗓️ *Período:* ${period.name}\n\n`;

  msg += `⭐ *SEU FIM DE SEMANA DUPLADO (Sábado + Domingo LIVRES):*\n`;
  if (doubleWeekends.length > 0) {
    doubleWeekends.forEach(dw => {
      msg += `  🎉 *${dw}*\n`;
    });
  } else {
    msg += `  (Ajuste em andamento com a supervisão)\n`;
  }

  msg += `\n🏖️ *PROGRAMAÇÃO DE FOLGAS NO BIMESTRE (${offDays.length} folgas):*\n`;
  offDays.forEach(f => {
    msg += `  • ${f}\n`;
  });

  if (techRequests.length > 0) {
    msg += `\n📝 *Pedidos de Folga Registrados:*\n`;
    techRequests.forEach(req => {
      const shift = schedule?.days[req.date]?.shift;
      const isGranted = isOffShift(shift);
      msg += `  ${isGranted ? '✅' : '⚠️'} ${formatDisplayDate(req.date)}: ${req.notes.join(', ')} (${isGranted ? 'Atendido' : 'Em análise'})\n`;
    });
  }

  msg += `\n_Escala oficial 6x1 validada sem excesso de folgas (limite de 6 dias trabalhados)._`;
  return msg;
}

export function generateTeamGroupWhatsAppSummary(
  technicians: Technician[],
  schedules: Record<string, TechnicianSchedule>,
  dates: string[],
  period: SchedulePeriod
): string {
  const weekends = extractWeekends(dates);

  let msg = `📋 *ESCALA TÉCNICO REMOTO SPI - GERAL 6x1*\n`;
  msg += `🗓️ *Período:* ${period.name.toUpperCase()}\n`;
  msg += `👥 Equipes DDD 13, 14, 15 e 19\n\n`;
  msg += `🏖️ *DISTRIBUIÇÃO DOS FINAIS DE SEMANA DUPLADOS (Sáb + Dom):*\n`;

  for (const wk of weekends) {
    msg += `\n*Fim de Semana: ${formatDisplayDate(wk.saturday)} & ${formatDisplayDate(wk.sunday)}*\n`;
    const offTechs: Technician[] = [];
    for (const tech of technicians) {
      const sat = schedules[tech.id]?.days[wk.saturday]?.shift;
      const sun = schedules[tech.id]?.days[wk.sunday]?.shift;
      if ((sat === 'FD' || sat === 'FG' || sat === 'F') && (sun === 'FD' || sun === 'FG' || sun === 'F')) {
        offTechs.push(tech);
      }
    }

    if (offTechs.length === 0) {
      msg += `  • Nenhuma folga dupla programada\n`;
    } else {
      offTechs.forEach(t => {
        msg += `  • [DDD ${t.ddd}] ${t.name}\n`;
      });
    }
  }

  msg += `\n*Totais:* ${technicians.length} técnicos escalados | Escala 6x1 validada.`;
  return msg;
}
