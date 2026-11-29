// Row model and override tracking. No DOM access.
//
// A row stores what the user typed. Defaulted fields hold an override string
// only when it differs from the current default; null means "use the
// default", so changing a default in Settings reaches every row that is not
// overridden.

import * as calc from './calc.js';
import { resolveDestination } from './data.js';

export const TEXT_FIELDS = ['month', 'origin', 'destination', 'purpose', 'nights'];
export const RATE_FIELDS = ['mieRate', 'hotelRate', 'mileageRate'];
export const DEFAULTED_FIELDS = [...RATE_FIELDS, 'airfare', 'miles', 'groundTransport',
                                 'conferenceFee', 'travelers'];
const SETTINGS_FIELDS = ['airfare', 'groundTransport', 'conferenceFee', 'travelers'];

let nextId = 1;

export function newRow() {
  return {
    id: nextId++,
    blank: true,
    month: '', origin: '', destination: '', purpose: '', nights: '',
    overrides: Object.fromEntries(DEFAULTED_FIELDS.map((f) => [f, null])),
    resolution: null,
  };
}

export function cloneRow(row) {
  return { ...structuredClone(row), id: nextId++ };
}

// --------------------------------------------------------------------------
// Parsing
// --------------------------------------------------------------------------

/** "$1,234.50" -> 1234.5; "" -> null; junk -> NaN. */
export function parseNumber(text) {
  const s = String(text ?? '').replace(/[$,\s]/g, '');
  if (s === '') return null;
  return /^\d*\.?\d+$|^\d+\.$/.test(s) ? Number(s) : NaN;
}

function parseInteger(text, min, max) {
  const s = String(text ?? '').trim();
  if (!/^\d+$/.test(s)) return NaN;
  const n = Number(s);
  return n >= min && n <= max ? n : NaN;
}

/** Normalize an entered value for a defaulted field to its stored number. */
function coerce(field, value) {
  if (value === null || Number.isNaN(value)) return value;
  return field === 'mileageRate' ? value : calc.roundHalfUp(value);
}

// --------------------------------------------------------------------------
// Defaults and the computed view of a row
// --------------------------------------------------------------------------

const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const yearsText = (n) => `${n} year${n === 1 ? '' : 's'}`;

function percent(x) {
  return `${+(x * 100).toFixed(4)}%`;
}

function rateDefaults(row, travel, ctx) {
  const { index, settings } = ctx;
  const out = { values: {}, tips: {}, notes: [], gsa: null };
  const fyData = index.rates.fiscal_year;
  if (travel && row.resolution) {
    const locality = index.rates.localities[row.resolution.did];
    const gsa = calc.gsaRates(locality, travel, fyData, settings.escalationRate);
    out.gsa = gsa;
    out.values.mieRate = gsa.mieRate;
    out.values.hotelRate = gsa.hotelRate;
    const basis = gsa.n > 0
      ? `GSA FY${fyData} rate escalated ${percent(settings.escalationRate)} for ${yearsText(gsa.n)}`
      : `GSA FY${fyData} rate`;
    out.tips.mieRate = `${basis}: ${money(gsa.mieRate)}.`;
    out.tips.hotelRate = `${basis}: ${money(gsa.hotelRate)}.`;
    if (gsa.n > 0) out.notes.push(`Escalated ${yearsText(gsa.n)} from FY${fyData}.`);
    if (gsa.beforeData) {
      out.notes.push(`Travel month precedes loaded data; FY${fyData} rates used without escalation.`);
    }
  }
  if (travel) {
    const rate = calc.mileageRateFor(index.mileage.rates, travel);
    out.values.mileageRate = rate;
    if (rate !== null) {
      const entry = [...index.mileage.rates]
        .sort((a, b) => a.effective.localeCompare(b.effective))
        .filter((e) => e.effective <= `${calc.formatMonth(travel)}-01`).pop()
        ?? index.mileage.rates[0];
      out.tips.mileageRate = `GSA POV rate effective ${entry.effective}: $${rate.toFixed(3)}/mile.`;
    }
  }
  return out;
}

/** Current default for every defaulted field (null when not yet known). */
function defaultsFor(row, travel, ctx) {
  const rates = rateDefaults(row, travel, ctx);
  const d = ctx.settings.defaults;
  const values = {
    mieRate: rates.values.mieRate ?? null,
    hotelRate: rates.values.hotelRate ?? null,
    mileageRate: rates.values.mileageRate ?? null,
    miles: 0,
  };
  const tips = { ...rates.tips, miles: 'Default: 0 miles.' };
  for (const field of SETTINGS_FIELDS) {
    values[field] = d[field];
    tips[field] = field === 'travelers' ? `Default: ${d[field]}.` : `Default: ${money(d[field])}.`;
  }
  return { values, tips, notes: rates.notes };
}

/**
 * Everything the table and the exports need for one row:
 * {travel, nights, days, values, defaults, tips, overridden, errors,
 *  missing, complete, costs, notes, warnings}.
 */
export function computeRow(row, ctx) {
  const errors = {};
  const missing = {};
  const travel = calc.parseMonth(row.month);
  if (!row.month.trim()) missing.month = 'Required: travel month (YYYY-MM).';
  else if (!travel) errors.month = 'Enter a month as YYYY-MM or MM/YYYY.';
  if (!row.destination.trim()) missing.destination = 'Required: "City, ST" or a 5-digit ZIP.';

  let nights = null;
  if (String(row.nights).trim() === '') missing.nights = 'Required: nights, 0 to 365.';
  else {
    nights = parseInteger(row.nights, 0, 365);
    if (Number.isNaN(nights)) {
      errors.nights = 'Nights must be a whole number from 0 to 365.';
      nights = null;
    }
  }

  const defaults = defaultsFor(row, travel, ctx);
  const values = {};
  const overridden = {};
  for (const field of DEFAULTED_FIELDS) {
    const text = row.overrides[field];
    overridden[field] = text !== null;
    if (text === null) {
      values[field] = defaults.values[field];
      continue;
    }
    const parsed = field === 'travelers' ? parseInteger(text, 1, 99) : coerce(field, parseNumber(text));
    values[field] = parsed;
    if (Number.isNaN(parsed)) {
      errors[field] = field === 'travelers'
        ? 'Travelers must be a whole number from 1 to 99.'
        : 'Enter a number of zero or more.';
    } else if (RATE_FIELDS.includes(field) && parsed <= 0) {
      errors[field] = 'Rate must be greater than zero.';
    }
  }
  if (values.miles > 0 && values.mileageRate === null && !errors.mileageRate) {
    missing.mileageRate = 'No GSA mileage rate is loaded; enter the rate per mile.';
  }

  const notes = [...defaults.notes];
  const warnings = [];
  if (row.resolution) {
    notes.push(...row.resolution.notes);
    if (row.resolution.warning) warnings.push(row.resolution.warning);
  }

  const complete = Object.keys(errors).length === 0 && Object.keys(missing).length === 0
    && travel !== null && nights !== null && row.resolution !== null;
  const costs = complete
    ? calc.tripCosts({ ...values, nights, mileageRate: values.mileageRate ?? 0 },
                     ctx.settings.firstLastDayFactor)
    : null;

  return {
    travel, nights, days: nights === null ? null : calc.travelDays(nights),
    values, defaults: defaults.values, tips: defaults.tips, overridden,
    errors, missing, complete, costs, notes, warnings,
  };
}

// --------------------------------------------------------------------------
// Editing
// --------------------------------------------------------------------------

function refreshResolution(row, ctx) {
  const travel = calc.parseMonth(row.month);
  row.resolution = resolveDestination(ctx.index, row.destination, travel?.month ?? null);
}

/**
 * Apply an edit. Returns {ratesReset: true} when a Destination or Month
 * change cleared rate overrides, so the UI can say so.
 */
export function setField(row, field, text, ctx) {
  row.blank = false;
  if (TEXT_FIELDS.includes(field)) {
    const changed = row[field] !== text;
    row[field] = text;
    if (changed && (field === 'destination' || field === 'month')) {
      refreshResolution(row, ctx);
      const hadOverrides = RATE_FIELDS.some((f) => row.overrides[f] !== null);
      for (const f of RATE_FIELDS) row.overrides[f] = null;
      return { ratesReset: hadOverrides };
    }
    return { ratesReset: false };
  }
  if (!DEFAULTED_FIELDS.includes(field)) throw new Error(`Unknown field ${field}`);
  const view = computeRow(row, ctx);
  const raw = String(text ?? '').trim();
  const parsed = field === 'travelers' ? parseInteger(raw, 1, 99) : coerce(field, parseNumber(raw));
  const isDefault = raw === '' || (Number.isFinite(parsed) && parsed === view.defaults[field]);
  row.overrides[field] = isDefault ? null : raw;
  return { ratesReset: false };
}

export function resetOverride(row, field) {
  row.overrides[field] = null;
}

/** Re-resolve every row, e.g. after the data finished loading. */
export function refreshAll(rows, ctx) {
  for (const row of rows) if (!row.blank) refreshResolution(row, ctx);
}

// --------------------------------------------------------------------------
// Table
// --------------------------------------------------------------------------

/** The budget table: trips plus one permanent blank row at the end. */
export function createTable() {
  return { rows: [newRow()], lastDeleted: null };
}

export function ensureBlankRow(table) {
  const last = table.rows.at(-1);
  if (!last || !last.blank) table.rows.push(newRow());
}

export function tripRows(table) {
  return table.rows.filter((r) => !r.blank);
}

export function copyRow(table, id) {
  const i = table.rows.findIndex((r) => r.id === id);
  if (i < 0 || table.rows[i].blank) return null;
  const copy = cloneRow(table.rows[i]);
  table.rows.splice(i + 1, 0, copy);
  return copy;
}

export function deleteRow(table, id) {
  const i = table.rows.findIndex((r) => r.id === id);
  if (i < 0 || table.rows[i].blank) return null;
  const [row] = table.rows.splice(i, 1);
  table.lastDeleted = { row, index: i };
  ensureBlankRow(table);
  return row;
}

export function undoDelete(table) {
  if (!table.lastDeleted) return null;
  const { row, index } = table.lastDeleted;
  table.rows.splice(Math.min(index, table.rows.length - 1), 0, row);
  table.lastDeleted = null;
  return row;
}

export function grandTotal(views) {
  return views.reduce((sum, v) => sum + (v.costs?.total ?? 0), 0);
}
