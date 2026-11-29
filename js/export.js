// CSV and XLSX export. Record building and CSV are pure; the workbook
// builder takes the SheetJS module as an argument so tests can pass it in.

import { computeRow, tripRows } from './state.js';

export const COLUMNS = [
  ['year', 'Year'], ['month', 'Month'], ['origin', 'Origin'],
  ['destination', 'Destination'], ['purpose', 'Purpose'], ['nights', 'Nights'],
  ['mieRate', 'M&IE rate'], ['mie', 'M&IE'], ['hotelRate', 'Hotel rate'], ['hotel', 'Hotel'],
  ['airfare', 'Airfare'], ['miles', 'Miles'], ['mileageRate', 'Mileage rate'],
  ['mileage', 'Mileage'], ['groundTransport', 'Ground trans.'], ['conferenceFee', 'Conf. fee'],
  ['subtotal', 'Subtotal'], ['travelers', '# ppl'], ['total', 'Total'], ['notes', 'Notes'],
];
const KEYS = COLUMNS.map(([key]) => key);
const col = (key) => String.fromCharCode(65 + KEYS.indexOf(key));   // A..T

const MONEY = '$#,##0';
const MILEAGE_RATE = '$0.000';
const MONEY_KEYS = ['mieRate', 'mie', 'hotelRate', 'hotel', 'airfare', 'mileage',
                    'groundTransport', 'conferenceFee', 'subtotal', 'total'];

export const DISCLAIMER = 'Lodging rates exclude taxes. GSA rates are federal maximums, ' +
  'not market prices.';

export function footnote(fiscalYear, escalationRate) {
  return `* Uses GSA FY${fiscalYear} rates, escalated ${+(escalationRate * 100).toFixed(4)}% ` +
         `per annum beyond FY${fiscalYear}.`;
}

const num = (x) => (Number.isFinite(x) ? x : null);

/** One plain record per trip row (the blank row is skipped). */
export function exportRecords(table, ctx) {
  return tripRows(table).map((row) => {
    const v = computeRow(row, ctx);
    const notes = [...v.warnings, ...v.notes];
    if (row.resolution) notes.unshift(`GSA locality: ${row.resolution.label}.`);
    for (const field of ['mieRate', 'hotelRate', 'mileageRate']) {
      if (v.overridden[field]) notes.push(`${field === 'mieRate' ? 'M&IE' : field === 'hotelRate'
        ? 'Hotel' : 'Mileage'} rate overridden (default ${v.defaults[field] ?? 'none'}).`);
    }
    if (!v.complete) notes.push('Incomplete row: totals not calculated.');
    return {
      year: v.travel?.year ?? null,
      month: v.travel?.month ?? null,
      origin: row.origin,
      destination: row.destination,
      purpose: row.purpose,
      nights: v.nights,
      mieRate: num(v.values.mieRate),
      mie: v.costs?.mie ?? null,
      hotelRate: num(v.values.hotelRate),
      hotel: v.costs?.hotel ?? null,
      airfare: num(v.values.airfare),
      miles: num(v.values.miles),
      mileageRate: num(v.values.mileageRate),
      mileage: v.costs?.mileage ?? null,
      groundTransport: num(v.values.groundTransport),
      conferenceFee: num(v.values.conferenceFee),
      subtotal: v.costs?.subtotal ?? null,
      travelers: num(v.values.travelers),
      total: v.costs?.total ?? null,
      notes: notes.join(' '),
      complete: v.complete,
    };
  });
}

// --------------------------------------------------------------------------
// CSV
// --------------------------------------------------------------------------

function csvField(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** UTF-8 CSV text with a byte order mark, values only. */
export function toCSV(records) {
  const lines = [COLUMNS.map(([, label]) => label)];
  for (const r of records) lines.push(KEYS.map((k) => r[k]));
  return '﻿' + lines.map((line) => line.map(csvField).join(',')).join('\r\n') + '\r\n';
}

export function exportFileName(ext, date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `travel-budget-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.${ext}`;
}

// --------------------------------------------------------------------------
// XLSX
// --------------------------------------------------------------------------

// Cell on the Assumptions sheet that holds the first/last day factor.
export const FACTOR_CELL = 'Assumptions!$B$4';

function formulas(r) {
  const c = (key) => `${col(key)}${r}`;
  return {
    mie: `ROUND(IF(${c('nights')}=0,${c('mieRate')}*${FACTOR_CELL},` +
         `${c('mieRate')}*(${c('nights')}-1+2*${FACTOR_CELL})),0)`,
    hotel: `ROUND(${c('hotelRate')}*${c('nights')},0)`,
    mileage: `ROUND(${c('miles')}*${c('mileageRate')},0)`,
    subtotal: ['mie', 'hotel', 'airfare', 'mileage', 'groundTransport', 'conferenceFee']
      .map(c).join('+'),
    total: `${c('subtotal')}*${c('travelers')}`,
  };
}

function cell(value, format) {
  if (value === null || value === undefined || value === '') return null;
  const out = typeof value === 'number' ? { t: 'n', v: value } : { t: 's', v: String(value) };
  if (format && out.t === 'n') out.z = format;
  return out;
}

function formatFor(key) {
  if (key === 'mileageRate') return MILEAGE_RATE;
  return MONEY_KEYS.includes(key) ? MONEY : undefined;
}

function budgetSheet(XLSX, records, info) {
  const ws = {};
  const put = (ref, c) => { if (c) ws[ref] = c; };
  COLUMNS.forEach(([, label], i) => put(XLSX.utils.encode_cell({ r: 0, c: i }), cell(label)));

  records.forEach((rec, i) => {
    const r = i + 2;
    const f = rec.complete ? formulas(r) : {};
    for (const key of KEYS) {
      const c = cell(rec[key], formatFor(key));
      if (c && f[key]) c.f = f[key];
      put(`${col(key)}${r}`, c);
    }
  });

  const last = records.length + 1;
  const totalRow = last + 1;
  put(`${col('subtotal')}${totalRow}`, cell('Grand total'));
  const grand = records.reduce((sum, rec) => sum + (rec.total ?? 0), 0);
  put(`${col('total')}${totalRow}`, {
    t: 'n', v: grand, z: MONEY, f: records.length ? `SUM(${col('total')}2:${col('total')}${last})` : '0',
  });
  put(`A${totalRow + 2}`, cell(info.footnote));
  put(`A${totalRow + 3}`, cell(DISCLAIMER));

  ws['!ref'] = `A1:${col('notes')}${totalRow + 3}`;
  const widths = { year: 6, month: 7, origin: 16, destination: 24, purpose: 22, nights: 7,
                   miles: 7, travelers: 6, notes: 60 };
  ws['!cols'] = KEYS.map((k) => ({ wch: widths[k] ?? 11 }));
  return ws;
}

function assumptionsSheet(XLSX, info) {
  const { settings, meta } = info;
  const src = meta.sources ?? {};
  const rows = [
    ['Assumption', 'Value'],
    ['GSA fiscal year of loaded rates', info.fiscalYear],
    ['Escalation rate per fiscal year', { t: 'n', v: settings.escalationRate, z: '0.0%' }],
    ['First/last day M&IE factor', { t: 'n', v: settings.firstLastDayFactor, z: '0%' }],
    ['Default airfare per traveler', { t: 'n', v: settings.defaults.airfare, z: MONEY }],
    ['Default ground transport per traveler', { t: 'n', v: settings.defaults.groundTransport, z: MONEY }],
    ['Default conference fee per traveler', { t: 'n', v: settings.defaults.conferenceFee, z: MONEY }],
    ['Default travelers per trip', settings.defaults.travelers],
    ['GSA ZIP code file', src.zip_file?.name ?? ''],
    ['GSA ZIP code file SHA-256', src.zip_file?.sha256 ?? ''],
    ['GSA per diem rates file', src.rates_file?.name ?? ''],
    ['GSA per diem rates file SHA-256', src.rates_file?.sha256 ?? ''],
    ['GSA files downloaded', src.zip_file?.downloaded ?? ''],
    ['POV mileage source', info.mileageSource ?? ''],
    ['City names', meta.places?.attribution ?? ''],
    ['Disclaimer', DISCLAIMER],
    ['Export date', info.exportDate],
  ];
  const ws = {};
  rows.forEach((row, r) => row.forEach((value, c) => {
    const content = typeof value === 'object' ? value : cell(value);
    if (content) ws[XLSX.utils.encode_cell({ r, c })] = content;
  }));
  // Keep the factor cell where the M&IE formulas expect it.
  if (rows[3][0] !== 'First/last day M&IE factor') throw new Error('Assumptions layout changed');
  ws['!ref'] = `A1:B${rows.length}`;
  ws['!cols'] = [{ wch: 38 }, { wch: 70 }];
  return ws;
}

/** Build the workbook object. info: {fiscalYear, settings, meta, exportDate, footnote}. */
export function buildWorkbook(XLSX, records, info) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, budgetSheet(XLSX, records, info), 'Travel Budget');
  XLSX.utils.book_append_sheet(wb, assumptionsSheet(XLSX, info), 'Assumptions');
  return wb;
}

const FROZEN_VIEW = '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" ' +
  'activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" ' +
  'sqref="A2"/></sheetView>';

/**
 * Serialize to XLSX bytes. SheetJS Community Edition does not write frozen
 * panes, so the header row is frozen by editing sheet1.xml in the zip.
 */
export function writeWorkbook(XLSX, wb) {
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
  const zip = XLSX.CFB.read(new Uint8Array(bytes), { type: 'array' });
  const entry = XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml');
  const xml = new TextDecoder().decode(entry.content);
  const patched = xml.replace(/<sheetView workbookViewId="0"\s*\/>/, FROZEN_VIEW);
  if (patched === xml) return new Uint8Array(bytes);
  entry.content = new TextEncoder().encode(patched);
  entry.size = entry.content.length;
  return new Uint8Array(XLSX.CFB.write(zip, { fileType: 'zip', type: 'array', compression: true }));
}
