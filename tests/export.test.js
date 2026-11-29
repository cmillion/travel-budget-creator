import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from '../vendor/xlsx.mjs';
import * as state from '../js/state.js';
import * as exp from '../js/export.js';
import { fixtureIndex, SETTINGS, META } from './fixtures.js';

function sampleTable() {
  const c = { index: fixtureIndex(), settings: structuredClone(SETTINGS) };
  const table = state.createTable();
  const set = (row, values) => {
    for (const [f, t] of Object.entries(values)) state.setField(row, f, t, c);
    state.ensureBlankRow(table);
  };
  set(table.rows[0], { month: '2027-11', destination: '05001', nights: '5', travelers: '3',
                       purpose: 'Review, "phase B"' });
  set(table.rows.at(-1), { month: '2026-11', destination: '05001', nights: '0', miles: '400' });
  return { table, c };
}

test('records skip the blank row and split Month into Year and Month', () => {
  const { table, c } = sampleTable();
  assert.equal(table.rows.length, 3);
  const records = exp.exportRecords(table, c);
  assert.equal(records.length, 2);
  assert.equal(records[0].year, 2027);
  assert.equal(records[0].month, 11);
  assert.equal(records[0].origin, '');
  assert.equal(records[0].subtotal, 1436);
  assert.equal(records[0].total, 4308);
  assert.match(records[0].notes, /Escalated 1 year/);
});

test('CSV: BOM, header in table order, unformatted values, quoting', () => {
  const { table, c } = sampleTable();
  const csv = exp.toCSV(exp.exportRecords(table, c));
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).trimEnd().split('\r\n');
  assert.equal(lines[0], 'Year,Month,Origin,Destination,Purpose,Nights,M&IE rate,M&IE,' +
    'Hotel rate,Hotel,Airfare,Miles,Mileage rate,Mileage,Ground trans.,Conf. fee,Subtotal,' +
    '# ppl,Total,Notes');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith('2027,11,,05001,"Review, ""phase B""",5,71,391,119,595,400,0,0.7,0,50,0,1436,3,4308,'));
  assert.ok(!csv.includes('$'));
});

test('file names carry the date', () => {
  assert.equal(exp.exportFileName('csv', new Date(2026, 10, 29)), 'travel-budget-2026-11-29.csv');
});

function workbook() {
  const { table, c } = sampleTable();
  const records = exp.exportRecords(table, c);
  const wb = exp.buildWorkbook(XLSX, records, {
    fiscalYear: 2027, settings: c.settings, meta: META, exportDate: '2026-11-29',
    footnote: exp.footnote(2027, 0.05),
  });
  return XLSX.read(exp.writeWorkbook(XLSX, wb), { type: 'array', cellFormula: true, cellNF: true });
}

test('XLSX: formulas with cached values, plain input values, formats', () => {
  const ws = workbook().Sheets['Travel Budget'];
  assert.equal(ws.A1.v, 'Year');
  assert.equal(ws.H2.f, 'ROUND(IF(F2=0,G2*Assumptions!$B$4,G2*(F2-1+2*Assumptions!$B$4)),0)');
  assert.equal(ws.H2.v, 391);
  assert.equal(ws.J2.f, 'ROUND(I2*F2,0)');
  assert.equal(ws.N3.f, 'ROUND(L3*M3,0)');
  assert.equal(ws.N3.v, 280);
  assert.equal(ws.Q2.f, 'H2+J2+K2+N2+O2+P2');
  assert.equal(ws.S2.f, 'Q2*R2');
  assert.equal(ws.S2.v, 4308);
  assert.equal(ws.G2.f, undefined);    // rates are values
  assert.equal(ws.F2.v, 5);
  assert.equal(ws.G2.z, '$#,##0');
  assert.equal(ws.M3.z, '$0.000');
  assert.equal(ws.S4.f, 'SUM(S2:S3)');
  assert.equal(ws.S4.v, 4308 + 781);
  assert.match(ws.A6.v, /Uses GSA FY2027 rates, escalated 5% per annum beyond FY2027/);
});

test('XLSX: Assumptions sheet holds the factor where formulas expect it', () => {
  const ws = workbook().Sheets.Assumptions;
  assert.equal(ws.A4.v, 'First/last day M&IE factor');
  assert.equal(ws.B4.v, 0.75);
  assert.equal(ws.B2.v, 2027);
  assert.equal(ws.B10.v, 'a'.repeat(64));
});

test('XLSX: header row is frozen', () => {
  const { table, c } = sampleTable();
  const wb = exp.buildWorkbook(XLSX, exp.exportRecords(table, c), {
    fiscalYear: 2027, settings: c.settings, meta: META, exportDate: '2026-11-29', footnote: '',
  });
  const zip = XLSX.CFB.read(exp.writeWorkbook(XLSX, wb), { type: 'array' });
  const xml = new TextDecoder().decode(XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml').content);
  assert.match(xml, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
});
