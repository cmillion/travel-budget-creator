// Table rendering and events. All budget math lives in calc.js and the row
// model in state.js; this module only reads and writes the DOM.

import { CONFIG } from './config.js';
import { loadData, suggestPlaces } from './data.js';
import * as state from './state.js';
import * as exp from './export.js';

const SETTINGS_KEY = 'gsa-travel-budget.settings.v1';

// Column layout. kind: text (plain input), defaulted (override model),
// calc (read-only output).
const COLUMNS = [
  { field: 'month', kind: 'text', label: 'Month', cls: 'c-month' },
  { field: 'origin', kind: 'text', label: 'Origin', cls: 'c-origin' },
  { field: 'destination', kind: 'text', label: 'Destination', cls: 'c-destination' },
  { field: 'purpose', kind: 'text', label: 'Purpose', cls: 'c-purpose' },
  { field: 'nights', kind: 'text', label: 'Nights', cls: 'c-nights num', numeric: true },
  { field: 'mieRate', kind: 'defaulted', label: 'M&IE rate', cls: 'c-rate num', flag: true },
  { field: 'mie', kind: 'calc', label: 'M&IE' },
  { field: 'hotelRate', kind: 'defaulted', label: 'Hotel rate', cls: 'c-rate num', flag: true },
  { field: 'hotel', kind: 'calc', label: 'Hotel' },
  { field: 'airfare', kind: 'defaulted', label: 'Airfare', cls: 'c-money num' },
  { field: 'miles', kind: 'defaulted', label: 'Miles', cls: 'c-miles num' },
  { field: 'mileageRate', kind: 'defaulted', label: 'Mileage rate', cls: 'c-mileageRate num', flag: true },
  { field: 'mileage', kind: 'calc', label: 'Mileage' },
  { field: 'groundTransport', kind: 'defaulted', label: 'Ground trans.', cls: 'c-money num' },
  { field: 'conferenceFee', kind: 'defaulted', label: 'Conf. fee', cls: 'c-money num' },
  { field: 'subtotal', kind: 'calc', label: 'Subtotal' },
  { field: 'travelers', kind: 'defaulted', label: '# ppl', cls: 'c-travelers num' },
  { field: 'total', kind: 'calc', label: 'Total', cls: 'total' },
];
const INPUT_FIELDS = COLUMNS.filter((c) => c.kind !== 'calc').map((c) => c.field);

const $ = (sel) => document.querySelector(sel);
const money = (n) => (n === null || n === undefined ? '' : `$${n.toLocaleString('en-US')}`);
const MONTH_INPUT_SUPPORTED = (() => {
  const input = document.createElement('input');
  input.setAttribute('type', 'month');
  input.value = 'x';
  return input.type === 'month' && input.value === '';
})();

const app = {
  index: null,
  settings: loadSettings(),
  table: state.createTable(),
  trs: new Map(),          // row id -> <tr>
  snapshot: null,          // row state when the focused cell was entered
  dirty: false,            // edited since the last export
};
const ctx = () => ({ index: app.index, settings: app.settings });

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------

function defaultSettings() {
  return structuredClone({ escalationRate: CONFIG.escalationRate,
                           firstLastDayFactor: CONFIG.firstLastDayFactor,
                           defaults: CONFIG.defaults });
}

function loadSettings() {
  const settings = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
    if (saved) {
      for (const key of ['escalationRate', 'firstLastDayFactor']) {
        if (Number.isFinite(saved[key])) settings[key] = saved[key];
      }
      for (const key of Object.keys(settings.defaults)) {
        if (Number.isFinite(saved.defaults?.[key])) settings.defaults[key] = saved.defaults[key];
      }
    }
  } catch { /* storage unavailable or corrupt: use defaults */ }
  return settings;
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(app.settings));
  } catch { /* storage unavailable: settings last for this page only */ }
}

function clearSettings() {
  try { localStorage.removeItem(SETTINGS_KEY); } catch { /* ignore */ }
}

const SETTING_RULES = {
  escalationRate: { min: 0, max: 1, label: 'Escalation' },
  firstLastDayFactor: { min: 0, max: 1, label: 'First/last day factor' },
  airfare: { min: 0, label: 'Airfare' },
  groundTransport: { min: 0, label: 'Ground transport' },
  conferenceFee: { min: 0, label: 'Conference fee' },
  travelers: { min: 1, max: 99, integer: true, label: 'Travelers' },
};

function fillSettingsForm() {
  const form = $('#settings-form');
  for (const input of form.querySelectorAll('input[name]')) {
    const key = input.name;
    const value = key in app.settings ? app.settings[key] : app.settings.defaults[key];
    input.value = input.dataset.scale ? +(value * 100).toFixed(4) : value;
    input.removeAttribute('aria-invalid');
  }
  $('#settings-error').textContent = '';
}

function onSettingsInput(event) {
  const input = event.target;
  const key = input.name;
  const rule = SETTING_RULES[key];
  let value = state.parseNumber(input.value);
  if (value !== null && input.dataset.scale) value /= Number(input.dataset.scale);
  const ok = value !== null && Number.isFinite(value) && value >= rule.min
    && (rule.max === undefined || value <= rule.max) && (!rule.integer || Number.isInteger(value));
  input.setAttribute('aria-invalid', String(!ok));
  if (!ok) {
    $('#settings-error').textContent = `${rule.label}: enter a valid number.`;
    return;
  }
  $('#settings-error').textContent = '';
  if (key in app.settings) app.settings[key] = value;
  else app.settings.defaults[key] = value;
  saveSettings();
  renderAll();
}

// --------------------------------------------------------------------------
// Rendering
// --------------------------------------------------------------------------

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) node.append(child);
  return node;
}

function buildRow(row) {
  const tr = el('tr');
  tr.dataset.id = row.id;
  for (const col of COLUMNS) {
    const td = el('td', { className: `${col.cls ?? ''} ${col.kind === 'calc' ? 'calc num' : ''}`.trim() });
    td.dataset.field = col.field;
    if (col.kind !== 'calc') {
      const input = el('input', { autocomplete: 'off', spellcheck: false });
      input.dataset.field = col.field;
      if (col.field === 'month') {
        input.type = MONTH_INPUT_SUPPORTED ? 'month' : 'text';
        if (!MONTH_INPUT_SUPPORTED) input.placeholder = 'YYYY-MM';
      } else {
        input.type = 'text';
      }
      if (col.field === 'destination') {
        input.setAttribute('list', 'places');
        input.placeholder = 'City, ST or ZIP';
      }
      if (col.numeric || col.kind === 'defaulted') input.inputMode = 'decimal';
      const cell = el('div', { className: 'cell' }, [input]);
      if (col.flag) {
        cell.append(el('span', { className: 'flag', textContent: '⚠', hidden: true,
                                 role: 'img', ariaLabel: 'Overridden rate' }));
      }
      if (col.kind === 'defaulted') {
        const reset = el('button', { type: 'button', className: 'reset', textContent: '↺',
                                     hidden: true, tabIndex: -1 });
        reset.dataset.action = 'reset';
        reset.dataset.field = col.field;
        cell.append(reset);
      }
      td.append(cell);
      if (col.field === 'destination' || col.field === 'nights') {
        td.append(el('span', { className: 'sub' }));
      }
    }
    tr.append(td);
  }
  const note = el('button', { type: 'button', className: 'note', textContent: 'ⓘ', hidden: true });
  note.dataset.action = 'note';
  const copy = el('button', { type: 'button', textContent: '⧉', title: 'Copy row' });
  copy.dataset.action = 'copy';
  const del = el('button', { type: 'button', textContent: '✕', title: 'Delete row' });
  del.dataset.action = 'delete';
  tr.append(el('td', { className: 'actions' }, [note, ' ', copy, ' ', del]));
  return tr;
}

function inputText(col, row, view) {
  if (col.kind === 'text') return row[col.field];
  const override = row.overrides[col.field];
  if (override !== null) return override;
  if (row.blank) return '';
  const value = view.values[col.field];
  if (value === null || value === undefined) return '';
  if (col.field === 'mileageRate') return value.toFixed(3);
  if (col.field === 'conferenceFee' && value === 0) return '';
  return String(value);
}

function placeholderText(col, view) {
  if (col.kind !== 'defaulted') return null;
  const value = view.defaults[col.field];
  if (value === null || value === undefined) return '';
  if (col.field === 'mileageRate') return value.toFixed(3);
  if (col.field === 'conferenceFee' && value === 0) return '';
  return String(value);
}

function updateRow(tr, row, view, position) {
  tr.classList.toggle('blank', row.blank);
  const rowLabel = row.blank ? 'new trip' : `trip ${position}`;
  for (const col of COLUMNS) {
    const td = tr.querySelector(`td[data-field="${col.field}"]`);
    if (col.kind === 'calc') {
      td.textContent = view.costs ? money(view.costs[col.field]) : '';
      td.setAttribute('aria-label', `${col.label}, ${rowLabel}`);
      continue;
    }
    const input = td.querySelector('input');
    input.setAttribute('aria-label', `${col.label}, ${rowLabel}`);
    if (document.activeElement !== input) input.value = inputText(col, row, view);
    const placeholder = placeholderText(col, view);
    if (placeholder !== null) input.placeholder = placeholder;

    const cell = td.querySelector('.cell');
    const error = row.blank ? null : view.errors[col.field];
    const missing = row.blank ? null : view.missing[col.field];
    const overridden = col.kind === 'defaulted' && view.overridden[col.field];
    cell.classList.toggle('invalid', Boolean(error));
    cell.classList.toggle('missing', Boolean(missing) && !error);
    cell.classList.toggle('overridden', overridden);
    input.setAttribute('aria-invalid', String(Boolean(error)));

    const tips = [];
    if (error) tips.push(error);
    else if (missing) tips.push(missing);
    if (col.kind === 'defaulted' && view.tips[col.field]) {
      tips.push(overridden ? `Overridden. Default: ${view.tips[col.field].replace(/^Default: /, '')}`
                           : view.tips[col.field]);
    }
    input.title = tips.join(' ');

    const flag = td.querySelector('.flag');
    if (flag) {
      flag.hidden = !overridden;
      flag.title = overridden ? `Overridden. ${view.tips[col.field] ?? 'No default available.'}` : '';
    }
    const reset = td.querySelector('.reset');
    if (reset) {
      reset.hidden = !overridden;
      reset.title = `Reset ${col.label} to default`;
      reset.setAttribute('aria-label', `Reset ${col.label} to default, ${rowLabel}`);
    }
  }

  const nightsSub = tr.querySelector('td[data-field="nights"] .sub');
  nightsSub.textContent = view.days === null ? '' : `${view.days} day${view.days === 1 ? '' : 's'}`;
  const destSub = tr.querySelector('td[data-field="destination"] .sub');
  const resolution = row.blank ? null : row.resolution;
  const resolvedTo = resolution?.label.replace(/^\d{5} → /, '') ?? '';
  const sameAsTyped = resolvedTo.toLowerCase() === row.destination.trim().toLowerCase();
  destSub.textContent = !resolution || (sameAsTyped && !view.warnings.length)
    ? ''
    : `${view.warnings.length ? '⚠ ' : '→ '}${resolvedTo}`;
  destSub.classList.toggle('warn', view.warnings.length > 0);
  destSub.title = view.warnings.join(' ');

  const note = tr.querySelector('.note');
  const messages = [...view.warnings, ...view.notes];
  note.hidden = row.blank || messages.length === 0;
  note.textContent = view.warnings.length ? '⚠' : 'ⓘ';
  note.classList.toggle('warn', view.warnings.length > 0);
  note.title = messages.join('\n');
  note.setAttribute('aria-label', `Notes, ${rowLabel}: ${messages.join(' ')}`);
  for (const button of tr.querySelectorAll('[data-action="copy"], [data-action="delete"]')) {
    button.disabled = row.blank;
    button.setAttribute('aria-label', `${button.title}, ${rowLabel}`);
  }
}

/** Put <tr>s in table order without moving rows that are already in place. */
function reconcile() {
  const tbody = $('#budget tbody');
  const live = new Set(app.table.rows.map((r) => r.id));
  for (const [id, tr] of app.trs) {
    if (!live.has(id)) {
      tr.remove();
      app.trs.delete(id);
    }
  }
  app.table.rows.forEach((row, i) => {
    let tr = app.trs.get(row.id);
    if (!tr) {
      tr = buildRow(row);
      app.trs.set(row.id, tr);
    }
    if (tbody.children[i] !== tr) tbody.insertBefore(tr, tbody.children[i] ?? null);
  });
}

function renderAll() {
  if (!app.index) return;
  reconcile();
  let trip = 0;
  const views = app.table.rows.map((row) => {
    const view = state.computeRow(row, ctx());
    updateRow(app.trs.get(row.id), row, view, row.blank ? null : ++trip);
    return view;
  });
  $('#grand-total').textContent = money(state.grandTotal(views));
  const trips = state.tripRows(app.table).length;
  $('#export-csv').disabled = trips === 0;
  $('#export-xlsx').disabled = trips === 0;
  renderChrome();
}

function renderChrome() {
  const { meta, rates, mileage } = app.index;
  $('#footnote').textContent = exp.footnote(rates.fiscal_year, app.settings.escalationRate);
  const footer = $('#footer');
  footer.replaceChildren();
  const src = meta.sources?.zip_file;
  const parts = [`GSA rates through FY${rates.fiscal_year}`];
  if (src) parts.push(`source file ${src.name}, downloaded ${src.downloaded}`);
  footer.append(parts.join(' · '), '. ');
  footer.append(el('a', { href: 'https://www.gsa.gov/travel/plan-book/per-diem-rates/per-diem-files',
                          textContent: 'GSA per diem rate files' }), ' · ');
  footer.append(el('a', { href: mileage.source_url, textContent: 'GSA POV mileage rates' }), '. ');
  if (meta.places) {
    footer.append('City names from ',
                  el('a', { href: 'https://www.geonames.org/', textContent: 'GeoNames' }),
                  ', licensed under ',
                  el('a', { href: meta.places.license_url, textContent: meta.places.license }), '.');
  }
}

// --------------------------------------------------------------------------
// Notices
// --------------------------------------------------------------------------

let noticeTimer = null;

function notify(message, action = null, ms = 6000) {
  const box = $('#notice');
  box.replaceChildren(el('span', { textContent: message }));
  if (action) {
    const button = el('button', { type: 'button', textContent: action.label });
    button.addEventListener('click', () => { action.run(); hideNotice(); });
    box.append(button);
  }
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(hideNotice, ms);
}

function hideNotice() {
  $('#notice').hidden = true;
}

// --------------------------------------------------------------------------
// Events
// --------------------------------------------------------------------------

function rowFor(node) {
  const tr = node.closest('tr[data-id]');
  return tr && app.table.rows.find((r) => r.id === Number(tr.dataset.id));
}

function focusCell(rowId, field) {
  app.trs.get(rowId)?.querySelector(`input[data-field="${field}"]`)?.focus();
}

function applyEdit(row, field, text) {
  const wasBlank = row.blank;
  const { ratesReset } = state.setField(row, field, text, ctx());
  if (wasBlank) state.ensureBlankRow(app.table);
  if (ratesReset) notify(`Rate overrides cleared because ${field === 'month' ? 'Month' : 'Destination'} changed.`);
  app.dirty = true;
  renderAll();
}

function onInput(event) {
  const input = event.target;
  if (!input.matches('input[data-field]')) return;
  const row = rowFor(input);
  if (!row) return;
  if (input.dataset.field === 'destination') updateSuggestions(input.value);
  applyEdit(row, input.dataset.field, input.value);
}

function onFocusIn(event) {
  const input = event.target;
  if (!input.matches?.('input[data-field]')) return;
  const row = rowFor(input);
  app.snapshot = row ? { id: row.id, row: structuredClone(row) } : null;
  if (input.dataset.field === 'destination') updateSuggestions(input.value);
}

function onFocusOut(event) {
  // Re-render so a defaulted field shows its normalized value.
  if (event.target.matches?.('input[data-field]')) {
    queueMicrotask(renderAll);
  }
}

function revert(input) {
  const row = rowFor(input);
  if (!row || !app.snapshot || app.snapshot.id !== row.id) return;
  Object.assign(row, structuredClone(app.snapshot.row));
  // A revert can turn the row blank again: keep exactly one blank row, last.
  const trips = app.table.rows.filter((r) => !r.blank);
  const blank = app.table.rows.find((r) => r.blank && r.id === row.id)
    ?? app.table.rows.find((r) => r.blank);
  app.table.rows = blank ? [...trips, blank] : trips;
  state.ensureBlankRow(app.table);
  const field = input.dataset.field;
  input.value = inputText(COLUMNS.find((c) => c.field === field), row, state.computeRow(row, ctx()));
  renderAll();
  input.select?.();
}

function onKeyDown(event) {
  const input = event.target;
  if (!input.matches('input[data-field]')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    revert(input);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const row = rowFor(input);
    const i = app.table.rows.indexOf(row);
    const next = app.table.rows[i + 1];
    if (next) focusCell(next.id, input.dataset.field);
  }
}

function onClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const row = rowFor(button);
  if (!row) return;
  switch (button.dataset.action) {
    case 'reset':
      state.resetOverride(row, button.dataset.field);
      app.dirty = true;
      renderAll();
      focusCell(row.id, button.dataset.field);
      break;
    case 'copy': {
      const copy = state.copyRow(app.table, row.id);
      app.dirty = true;
      renderAll();
      if (copy) focusCell(copy.id, 'month');
      notify('Row copied below.');
      break;
    }
    case 'delete': {
      const i = app.table.rows.indexOf(row);
      state.deleteRow(app.table, row.id);
      app.dirty = true;
      renderAll();
      focusCell(app.table.rows[Math.min(i, app.table.rows.length - 1)].id, 'month');
      notify('Row deleted.', {
        label: 'Undo',
        run: () => {
          const restored = state.undoDelete(app.table);
          renderAll();
          if (restored) focusCell(restored.id, 'month');
        },
      }, 10000);
      break;
    }
    case 'note':
      notify(button.title.replaceAll('\n', ' '), null, 12000);
      break;
  }
}

function updateSuggestions(query) {
  const list = $('#places');
  const places = suggestPlaces(app.index, query);
  list.replaceChildren(...places.map((p) => el('option', { value: p.label })));
}

// --------------------------------------------------------------------------
// Export
// --------------------------------------------------------------------------

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCSV() {
  const records = exp.exportRecords(app.table, ctx());
  download(exp.toCSV(records), exp.exportFileName('csv'), 'text/csv;charset=utf-8');
  app.dirty = false;
}

async function exportXLSX() {
  const button = $('#export-xlsx');
  button.disabled = true;
  try {
    const XLSX = await import('../vendor/xlsx.mjs');
    const records = exp.exportRecords(app.table, ctx());
    const { rates, meta, mileage } = app.index;
    const today = new Date();
    const wb = exp.buildWorkbook(XLSX, records, {
      fiscalYear: rates.fiscal_year,
      settings: app.settings,
      meta,
      mileageSource: mileage.source_url,
      exportDate: today.toISOString().slice(0, 10),
      footnote: exp.footnote(rates.fiscal_year, app.settings.escalationRate),
    });
    download(exp.writeWorkbook(XLSX, wb), exp.exportFileName('xlsx', today),
             'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    app.dirty = false;
  } catch (error) {
    notify(`Excel export failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

// --------------------------------------------------------------------------
// Start-up
// --------------------------------------------------------------------------

function wireEvents() {
  const tbody = $('#budget tbody');
  tbody.addEventListener('input', onInput);
  tbody.addEventListener('focusin', onFocusIn);
  tbody.addEventListener('focusout', onFocusOut);
  tbody.addEventListener('keydown', onKeyDown);
  tbody.addEventListener('click', onClick);

  $('#export-csv').addEventListener('click', exportCSV);
  $('#export-xlsx').addEventListener('click', exportXLSX);

  const dialog = $('#settings');
  $('#open-settings').addEventListener('click', () => {
    fillSettingsForm();
    dialog.showModal();
  });
  $('#settings-form').addEventListener('input', onSettingsInput);
  $('#reset-settings').addEventListener('click', () => {
    app.settings = defaultSettings();
    clearSettings();
    fillSettingsForm();
    renderAll();
  });

  window.addEventListener('beforeunload', (event) => {
    if (CONFIG.warnOnUnexportedRows && app.dirty && state.tripRows(app.table).length) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

async function start() {
  wireEvents();
  try {
    app.index = await loadData();
  } catch (error) {
    const loading = $('#loading');
    loading.classList.add('error');
    loading.textContent = `Could not load the GSA rate data (${error.message}). ` +
      'If you opened this file directly, serve the folder instead: python -m http.server';
    return;
  }
  $('#loading').hidden = true;
  $('#table-wrap').hidden = false;
  renderAll();
}

start();
