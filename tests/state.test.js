import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as state from '../js/state.js';
import { fixtureIndex, SETTINGS } from './fixtures.js';

const ctx = () => ({ index: fixtureIndex(), settings: structuredClone(SETTINGS) });

function fill(row, c, values) {
  for (const [field, text] of Object.entries(values)) state.setField(row, field, text, c);
  return state.computeRow(row, c);
}

const BASIC = { month: '2027-11', destination: '05001', nights: '5' };

test('filling Month, Destination and Nights completes a row (# ppl defaults to 1)', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, BASIC);
  assert.equal(v.complete, true);
  assert.deepEqual(v.costs, { mie: 391, hotel: 595, mileage: 0, subtotal: 1436, total: 1436 });
  assert.deepEqual(v.notes, ['Escalated 1 year from FY2027.']);
});

test('calculated cells stay empty until the row is complete', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, { month: '2027-11', nights: '5' });
  assert.equal(v.complete, false);
  assert.equal(v.costs, null);
  assert.ok(v.missing.destination);
});

test('invalid inputs are reported', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, { month: '2027-13', destination: '05001', nights: '366', travelers: '0' });
  assert.ok(v.errors.month);
  assert.ok(v.errors.nights);
  assert.ok(v.errors.travelers);
  assert.equal(v.complete, false);
});

test('a value equal to the default, or blank, removes the override', () => {
  const c = ctx();
  const row = state.newRow();
  fill(row, c, BASIC);
  state.setField(row, 'airfare', '650', c);
  assert.equal(row.overrides.airfare, '650');
  state.setField(row, 'airfare', '400', c);
  assert.equal(row.overrides.airfare, null);
  state.setField(row, 'hotelRate', '150', c);
  state.setField(row, 'hotelRate', '', c);
  assert.equal(row.overrides.hotelRate, null);
  state.setField(row, 'hotelRate', '$119', c);
  assert.equal(row.overrides.hotelRate, null);
});

test('overriding a rate changes the costs and keeps the default for the tooltip', () => {
  const c = ctx();
  const row = state.newRow();
  fill(row, c, BASIC);
  state.setField(row, 'hotelRate', '150', c);
  const v = state.computeRow(row, c);
  assert.equal(v.overridden.hotelRate, true);
  assert.equal(v.defaults.hotelRate, 119);
  assert.equal(v.costs.hotel, 750);
  assert.equal(v.tips.hotelRate, 'GSA FY2027 rate escalated 5% for 1 year: $119.');
});

test('changing Destination or Month clears the rate overrides only', () => {
  const c = ctx();
  const row = state.newRow();
  fill(row, c, BASIC);
  for (const [f, t] of [['mieRate', '90'], ['hotelRate', '150'], ['mileageRate', '0.8'],
                        ['airfare', '700'], ['miles', '20']]) state.setField(row, f, t, c);
  let result = state.setField(row, 'nights', '3', c);
  assert.equal(result.ratesReset, false);
  assert.equal(row.overrides.hotelRate, '150');

  result = state.setField(row, 'destination', '01002', c);
  assert.equal(result.ratesReset, true);
  assert.equal(row.overrides.mieRate, null);
  assert.equal(row.overrides.hotelRate, null);
  assert.equal(row.overrides.mileageRate, null);
  assert.equal(row.overrides.airfare, '700');
  assert.equal(row.overrides.miles, '20');

  state.setField(row, 'hotelRate', '150', c);
  assert.equal(state.setField(row, 'month', '2027-12', c).ratesReset, true);
  assert.equal(row.overrides.hotelRate, null);
});

test('settings defaults reach rows that are not overridden', () => {
  const c = ctx();
  const a = state.newRow();
  const b = state.newRow();
  fill(a, c, BASIC);
  fill(b, c, BASIC);
  state.setField(b, 'airfare', '650', c);
  c.settings.defaults.airfare = 500;
  c.settings.escalationRate = 0;
  const va = state.computeRow(a, c);
  assert.equal(va.values.airfare, 500);
  assert.equal(va.values.hotelRate, 113);
  assert.equal(state.computeRow(b, c).values.airfare, 650);
});

test('a row with airfare and miles adds both', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, { ...BASIC, month: '2026-11', nights: '0', miles: '400' });
  assert.equal(v.values.mileageRate, 0.70);
  assert.equal(v.costs.mileage, 280);
  assert.equal(v.costs.subtotal, 51 + 0 + 400 + 280 + 50);
});

test('no mileage data: rate blank, required only when miles are entered', () => {
  const c = ctx();
  c.index = { ...c.index, mileage: { rates: [] } };
  const row = state.newRow();
  let v = fill(row, c, BASIC);
  assert.equal(v.values.mileageRate, null);
  assert.equal(v.complete, true);
  v = fill(row, c, { miles: '100' });
  assert.ok(v.missing.mileageRate);
  assert.equal(v.complete, false);
  v = fill(row, c, { mileageRate: '0.70' });
  assert.equal(v.costs.mileage, 70);
});

test('travel before the loaded data adds a note', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, { ...BASIC, month: '2025-03' });
  assert.equal(v.values.hotelRate, 113);
  assert.match(v.notes.join(' '), /precedes loaded data/);
});

test('unresolved destination carries the warning', () => {
  const c = ctx();
  const row = state.newRow();
  const v = fill(row, c, { ...BASIC, destination: 'Atlantis, ZZ' });
  assert.equal(v.complete, true);
  assert.match(v.warnings[0], /standard CONUS rate used/);
});

test('table: blank row, copy with overrides, delete and undo', () => {
  const c = ctx();
  const table = state.createTable();
  const first = table.rows[0];
  fill(first, c, BASIC);
  state.setField(first, 'hotelRate', '150', c);
  state.ensureBlankRow(table);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows.at(-1).blank, true);

  const copy = state.copyRow(table, first.id);
  assert.equal(table.rows[1], copy);
  assert.notEqual(copy.id, first.id);
  assert.equal(copy.overrides.hotelRate, '150');
  assert.equal(copy.destination, '05001');
  copy.overrides.hotelRate = '160';
  assert.equal(first.overrides.hotelRate, '150');   // deep copy

  assert.equal(state.copyRow(table, table.rows.at(-1).id), null);  // blank row
  state.deleteRow(table, first.id);
  assert.equal(state.tripRows(table).length, 1);
  state.undoDelete(table);
  assert.equal(table.rows[0], first);
  assert.equal(table.rows.at(-1).blank, true);
  assert.equal(state.undoDelete(table), null);   // only the last deletion
});

test('deleting the only trip leaves one blank row', () => {
  const c = ctx();
  const table = state.createTable();
  fill(table.rows[0], c, BASIC);
  state.ensureBlankRow(table);
  state.deleteRow(table, table.rows[0].id);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0].blank, true);
});

test('grand total sums the Total column', () => {
  const c = ctx();
  const a = state.newRow();
  const b = state.newRow();
  const views = [fill(a, c, BASIC), fill(b, c, { ...BASIC, travelers: '3' }), state.computeRow(state.newRow(), c)];
  assert.equal(state.grandTotal(views), 1436 + 4308);
});

test('parseNumber tolerates $ and commas', () => {
  assert.equal(state.parseNumber('$1,234'), 1234);
  assert.equal(state.parseNumber(' 0.725 '), 0.725);
  assert.equal(state.parseNumber(''), null);
  assert.ok(Number.isNaN(state.parseNumber('abc')));
  assert.ok(Number.isNaN(state.parseNumber('-5')));
});
