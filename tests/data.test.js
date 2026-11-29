import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDestination, suggestPlaces, normalizeCounty, parsePlace, countyLabel,
  NOT_FOUND_WARNING, NON_CONUS_WARNING,
} from '../js/data.js';
import { fixtureIndex } from './fixtures.js';

const index = fixtureIndex();

test('ZIP with one locality resolves directly', () => {
  const r = resolveDestination(index, '01002', 11);
  assert.equal(r.did, '154');
  assert.equal(r.warning, null);
  assert.deepEqual(r.notes, []);
  assert.match(r.label, /Northampton, MA/);
});

test('ZIP+4 is accepted', () => {
  assert.equal(resolveDestination(index, '01002-1234', 11).did, '154');
});

test('ZIP with several localities: county from the place table decides', () => {
  // 01011 is in Hampshire County per the place table.
  const r = resolveDestination(index, '01011', 11);
  assert.equal(r.did, '154');
  assert.deepEqual(r.notes, []);
});

test('ZIP with several localities and no county match: highest lodging, with a note', () => {
  const r = resolveDestination(index, '01054', 11);
  assert.equal(r.did, '154');
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /Standard CONUS rate \(\$113\)/);
});

test('highest lodging depends on the travel month', () => {
  // Same county, two localities: Seattle leads in summer, Bellevue in winter.
  assert.equal(resolveDestination(index, '98004', 7).did, '389');
  assert.equal(resolveDestination(index, '98004', 1).did, '390');
  assert.match(resolveDestination(index, '98004', 1).notes[0], /Seattle, WA \(\$188\)/);
});

test('unknown ZIP falls back to the standard rate with a warning', () => {
  const r = resolveDestination(index, '99999', 11);
  assert.equal(r.did, '0');
  assert.equal(r.warning, NOT_FOUND_WARNING);
});

test('ZIP listed only under the standard rate has no warning', () => {
  const r = resolveDestination(index, '05001', 11);
  assert.equal(r.did, '0');
  assert.equal(r.warning, null);
});

test('"City, ST" resolves through the place table', () => {
  assert.equal(resolveDestination(index, 'Amherst, MA', 11).did, '154');
  assert.equal(resolveDestination(index, 'agawam, ma', 11).did, '158');
  assert.equal(resolveDestination(index, 'Granby, MA', 11).did, '154');
  assert.equal(resolveDestination(index, 'Seattle, WA', 11).did, '389');
});

test('"City, ST (County)" picks that county and handles independent cities', () => {
  assert.equal(resolveDestination(index, 'Fairfax, VA (Fairfax City)', 11).did, '500');
  assert.equal(resolveDestination(index, 'Fairfax, VA (Fairfax)', 11).did, '75');
});

test('city in several counties without a county: highest lodging across them', () => {
  const r = resolveDestination(index, 'Fairfax, VA', 11);
  assert.equal(r.did, '75');
  assert.match(r.notes[0], /Fairfax City, VA/);
});

test('unmatched text falls back to the standard rate with a warning', () => {
  for (const text of ['Nowhere, ZZ', 'Paris', 'Springfield, XX']) {
    const r = resolveDestination(index, text, 11);
    assert.equal(r.did, '0', text);
    assert.equal(r.warning, NOT_FOUND_WARNING, text);
  }
});

test('non-CONUS destinations use the standard rate with a warning', () => {
  const r = resolveDestination(index, 'Anchorage, AK', 11);
  assert.equal(r.did, '0');
  assert.equal(r.warning, NON_CONUS_WARNING);
});

test('empty destination resolves to null', () => {
  assert.equal(resolveDestination(index, '  ', 11), null);
});

test('county names from GSA and GeoNames normalize to the same key', () => {
  assert.equal(normalizeCounty('Hampshire County, MA'), normalizeCounty('Hampshire'));
  assert.equal(normalizeCounty('Fairfax City, VA'), normalizeCounty('Fairfax (city)'));
  assert.equal(normalizeCounty('Richmond City, VA'), normalizeCounty('City of Richmond'));
  assert.equal(normalizeCounty('Colonial Heights City, VA'), normalizeCounty('Colonial Heights (city'));
  assert.equal(normalizeCounty('Jefferson Parish, LA'), normalizeCounty('Jefferson'));
  assert.equal(normalizeCounty('St. Johns County, FL'), normalizeCounty('Saint Johns'));
  assert.notEqual(normalizeCounty('Fairfax City, VA'), normalizeCounty('Fairfax County, VA'));
  assert.equal(normalizeCounty('James City County, VA'), normalizeCounty('James City'));
});

test('county labels for independent cities', () => {
  assert.equal(countyLabel('Fairfax (city)'), 'Fairfax City');
  assert.equal(countyLabel('City of Richmond'), 'Richmond City');
  assert.equal(countyLabel('Hampshire'), 'Hampshire');
});

test('parsePlace', () => {
  assert.deepEqual(parsePlace('Fairfax, va (Fairfax City)'),
                   { city: 'Fairfax', state: 'VA', county: 'Fairfax City' });
  assert.deepEqual(parsePlace('Seattle,WA'), { city: 'Seattle', state: 'WA', county: null });
  assert.equal(parsePlace('Seattle'), null);
});

test('suggestions show the county only when a city spans several', () => {
  const labels = suggestPlaces(index, 'fair').map((p) => p.label);
  assert.deepEqual(labels.sort(), ['Fairfax, VA (Fairfax City)', 'Fairfax, VA (Fairfax)']);
  assert.deepEqual(suggestPlaces(index, 'sea').map((p) => p.label), ['Seattle, WA']);
  assert.deepEqual(suggestPlaces(index, 'a, m').map((p) => p.label), []);   // too short
  assert.deepEqual(suggestPlaces(index, 'am, m').map((p) => p.label), ['Amherst, MA']);
  assert.deepEqual(suggestPlaces(index, '0100'), []);
});
