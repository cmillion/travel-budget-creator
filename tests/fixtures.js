// Small synthetic data set shared by the data, state and export tests.

import { createIndex } from '../js/data.js';

const flat = (n) => Array(12).fill(n);

export const RATES = {
  fiscal_year: 2027,
  localities: {
    0: { name: 'Standard Rate', state: null, mie: 68, lodging: flat(113) },
    154: { name: 'Northampton', state: 'MA', mie: 80, lodging: flat(157) },
    158: { name: 'Springfield', state: 'MA', mie: 74, lodging: flat(131) },
    // Seasonal: high Jun-Sep and Oct.
    389: { name: 'Seattle', state: 'WA', mie: 92,
           lodging: [188, 188, 188, 188, 188, 255, 255, 255, 255, 255, 188, 188] },
    // Same lodging as Seattle in winter, lower in summer.
    390: { name: 'Bellevue', state: 'WA', mie: 86,
           lodging: [200, 200, 200, 200, 200, 210, 210, 210, 210, 210, 200, 200] },
    75: { name: 'District of Columbia', state: 'DC', mie: 92, lodging: flat(276) },
    500: { name: 'Fairfax City', state: 'VA', mie: 74, lodging: flat(140) },
  },
};

export const ZIPS = {
  '01002': [[154, 'Hampshire County, MA']],
  '01011': [[154, 'Hampshire County, MA'], [158, 'Hampden County, MA']],
  '01054': [[0, null], [154, 'Hampshire County, MA']],
  '01001': [[158, 'Hampden County, MA']],
  '98101': [[389, 'King County, WA']],
  '98004': [[389, 'King County, WA'], [390, 'King County, WA']],
  '22030': [[75, 'Fairfax County, VA'], [500, 'Fairfax City, VA']],
  '22031': [[75, 'Fairfax County, VA'], [500, 'Fairfax City, VA']],
  '05001': [[0, null]],
};

export const PLACES = [
  ['Amherst', 'MA', 'Hampshire', '01002'],
  ['Granby', 'MA', 'Hampshire', '01011'],     // county picks Northampton
  ['Leverett', 'MA', 'Franklin', '01054'],    // no county match: highest lodging
  ['Agawam', 'MA', 'Hampden', '01001'],
  ['Seattle', 'WA', 'King', '98101'],
  ['Bellevue', 'WA', 'King', '98004'],        // two DIDs in the same county
  ['Fairfax', 'VA', 'Fairfax (city)', '22030'],
  ['Fairfax', 'VA', 'Fairfax', '22031'],
  ['White River Junction', 'VT', 'Windsor', '05001'],
  ['Anchorage', 'AK', 'Anchorage Municipality', '99501'],
];

export const MILEAGE = {
  source_url: 'https://example.test/pov',
  rates: [{ effective: '2025-01-01', per_mile: 0.70 }],
};

export const META = {
  fiscal_year: 2027,
  sources: {
    zip_file: { name: 'zip.xlsx', sha256: 'a'.repeat(64), downloaded: '2026-11-29' },
    rates_file: { name: 'rates.xlsx', sha256: 'b'.repeat(64), downloaded: '2026-11-29' },
  },
};

export function fixtureIndex(overrides = {}) {
  return createIndex({ rates: RATES, zips: ZIPS, places: PLACES, mileage: MILEAGE,
                       meta: META, ...overrides });
}

export const SETTINGS = {
  escalationRate: 0.05,
  firstLastDayFactor: 0.75,
  defaults: { airfare: 400, groundTransport: 50, conferenceFee: 0, travelers: 1 },
};
