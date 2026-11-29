// node --test tests/
// One test per calculation rule, using a fixture locality rather than real
// GSA data: fy_data = 2027, lodging $113, M&IE $68, mileage $0.70.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as calc from '../js/calc.js';

const FY_DATA = 2027;
const E = 0.05;
const F = 0.75;
const LOCALITY = { name: 'Fixture', state: 'XX', mie: 68, lodging: Array(12).fill(113) };
const AIRFARE = 400;
const GROUND = 50;

function trip(travel, nights, { travelers = 1, miles = 0, mileageRate = 0.70 } = {}) {
  const rates = calc.gsaRates(LOCALITY, travel, FY_DATA, E);
  const costs = calc.tripCosts({
    nights, travelers, mieRate: rates.mieRate, hotelRate: rates.hotelRate,
    airfare: AIRFARE, miles, mileageRate, groundTransport: GROUND, conferenceFee: 0,
  }, F);
  return { ...rates, ...costs };
}

// Rule 1: fiscal year
test('fiscal year: October to December belong to the next year', () => {
  assert.equal(calc.fiscalYear({ year: 2027, month: 9 }), 2027);
  assert.equal(calc.fiscalYear({ year: 2027, month: 10 }), 2028);
  assert.equal(calc.fiscalYear({ year: 2027, month: 12 }), 2028);
  assert.equal(calc.fiscalYear({ year: 2028, month: 1 }), 2028);
});

// Rule 2: years of escalation
test('escalation years from fy_data, never negative', () => {
  assert.deepEqual(calc.escalationYears({ year: 2027, month: 11 }, FY_DATA), { n: 1, beforeData: false });
  assert.deepEqual(calc.escalationYears({ year: 2030, month: 11 }, FY_DATA), { n: 4, beforeData: false });
  assert.deepEqual(calc.escalationYears({ year: 2027, month: 3 }, FY_DATA), { n: 0, beforeData: false });
  assert.deepEqual(calc.escalationYears({ year: 2025, month: 3 }, FY_DATA), { n: 0, beforeData: true });
});

test('travel before fy_data uses fy_data rates unescalated', () => {
  const r = trip({ year: 2025, month: 5 }, 3);
  assert.equal(r.n, 0);
  assert.equal(r.beforeData, true);
  assert.equal(r.mieRate, 68);
  assert.equal(r.hotelRate, 113);
});

// Rule 3: rate lookup by calendar month
test('lodging base is taken from the travel calendar month', () => {
  const seasonal = { ...LOCALITY, lodging: [188, 188, 188, 188, 188, 255, 255, 255, 255, 255, 188, 188] };
  assert.equal(calc.gsaRates(seasonal, { year: 2027, month: 6 }, FY_DATA, E).hotelBase, 255);
  assert.equal(calc.gsaRates(seasonal, { year: 2027, month: 1 }, FY_DATA, E).hotelBase, 188);
  assert.equal(calc.gsaRates(seasonal, { year: 2026, month: 10 }, FY_DATA, E).hotelBase, 255);
});

// Rule 4: escalated rate
test('escalated rate rounds half up from the base', () => {
  assert.equal(calc.escalate(68, E, 1), 71);   // 71.4
  assert.equal(calc.escalate(113, E, 1), 119); // 118.65
  assert.equal(calc.escalate(68, E, 4), 83);   // 82.65
  assert.equal(calc.escalate(113, E, 4), 137); // 137.35
  assert.equal(calc.escalate(113, E, 0), 113);
});

test('escalation is computed from the base, not from rounded years', () => {
  // Compounding rounded values year by year drifts away from the base method.
  // 113 -> 119 -> 125 -> 131 -> 138, while 113 x 1.05^4 = 137.35.
  let chained = 113;
  for (let i = 0; i < 4; i++) chained = calc.roundHalfUp(chained * (1 + E));
  assert.equal(chained, 138);
  assert.equal(calc.escalate(113, E, 4), 137);
});

// Rule 5: M&IE cost
test('M&IE: first and last day at f, full days between', () => {
  assert.equal(calc.mieCost(71, 5, F), 391);  // 71 x 5.5 = 390.5
  assert.equal(calc.mieCost(83, 3, F), 291);  // 83 x 3.5 = 290.5
  assert.equal(calc.mieCost(68, 1, F), 102);  // two partial days
  assert.equal(calc.mieCost(68, 2, F, 0.5), calc.roundHalfUp(68 * 2.5));
});

test('M&IE: day trip is one partial day', () => {
  assert.equal(calc.mieCost(68, 0, F), 51);
});

test('M&IE equals rate x (nights + 0.5) at f = 75%', () => {
  for (const nights of [1, 2, 7, 30]) {
    assert.equal(calc.mieCost(80, nights, F), calc.roundHalfUp(80 * (nights + 0.5)));
  }
});

// Rule 6: hotel cost
test('hotel: rate x nights, zero for a day trip', () => {
  assert.equal(calc.hotelCost(119, 5), 595);
  assert.equal(calc.hotelCost(113, 0), 0);
});

// Rule 7: mileage rate history
const MILEAGE = [
  { effective: '2025-01-01', per_mile: 0.70 },
  { effective: '2026-01-01', per_mile: 0.725 },
  { effective: '2026-07-01', per_mile: 0.76 },
];

test('mileage rate: latest entry on or before the first of the month', () => {
  assert.equal(calc.mileageRateFor(MILEAGE, { year: 2026, month: 6 }), 0.725);
  assert.equal(calc.mileageRateFor(MILEAGE, { year: 2026, month: 7 }), 0.76);
  assert.equal(calc.mileageRateFor(MILEAGE, { year: 2025, month: 12 }), 0.70);
});

test('mileage rate: before the first entry uses the first', () => {
  assert.equal(calc.mileageRateFor(MILEAGE, { year: 2020, month: 3 }), 0.70);
});

test('mileage rate: after the last entry uses the last, unescalated', () => {
  assert.equal(calc.mileageRateFor(MILEAGE, { year: 2031, month: 3 }), 0.76);
});

test('mileage rate: no entries gives null', () => {
  assert.equal(calc.mileageRateFor([], { year: 2027, month: 3 }), null);
});

// Rule 8: mileage cost
test('mileage: miles x rate, alongside airfare', () => {
  assert.equal(calc.mileageCost(400, 0.70), 280);
  const r = trip({ year: 2026, month: 11 }, 0, { miles: 400 });
  assert.equal(r.mileage, 280);
  assert.equal(r.subtotal, 51 + 0 + AIRFARE + 280 + GROUND);
});

// Rule 9: rounding of lines, subtotal, total
test('subtotal is the sum of rounded lines; total multiplies by travelers', () => {
  const r = trip({ year: 2027, month: 11 }, 5, { travelers: 3 });
  assert.equal(r.subtotal, 1436);
  assert.equal(r.total, 4308);
});

test('mileage rate is not rounded, mileage cost is', () => {
  assert.equal(calc.mileageCost(101, 0.725), 73);   // 73.225
  assert.equal(calc.mileageCost(2, 0.725), 1);      // 1.45
  assert.equal(calc.mileageCost(10, 0.655), 7);     // 6.55
});

// Rule 10: half-up rounding
test('roundHalfUp rounds .5 up, unlike banker\'s rounding', () => {
  assert.equal(calc.roundHalfUp(390.5), 391);
  assert.equal(calc.roundHalfUp(290.5), 291);
  assert.equal(calc.roundHalfUp(2.5), 3);
  assert.equal(calc.roundHalfUp(2.4999), 2);
  assert.equal(calc.roundHalfUp(0), 0);
  // 118.65 is stored as 118.64999...; the epsilon still rounds it up.
  assert.equal(calc.roundHalfUp(113 * 1.05), 119);
});

// Worked examples
test('worked example: escalated, 5 nights (Nov 2027)', () => {
  const r = trip({ year: 2027, month: 11 }, 5);
  assert.equal(r.fy, 2028);
  assert.equal(r.n, 1);
  assert.equal(r.mieRate, 71);
  assert.equal(r.hotelRate, 119);
  assert.equal(r.mie, 391);
  assert.equal(r.hotel, 595);
  assert.equal(r.subtotal, 1436);
});

test('worked example: escalated, 3 nights (Nov 2030)', () => {
  const r = trip({ year: 2030, month: 11 }, 3);
  assert.equal(r.fy, 2031);
  assert.equal(r.n, 4);
  assert.equal(r.mieRate, 83);
  assert.equal(r.hotelRate, 137);
  assert.equal(r.mie, 291);
  assert.equal(r.hotel, 411);
  assert.equal(r.subtotal, 1152);
});

test('worked example: no escalation (Nov 2026)', () => {
  const r = trip({ year: 2026, month: 11 }, 3);
  assert.equal(r.fy, 2027);
  assert.equal(r.n, 0);
  assert.equal(r.mieRate, 68);
  assert.equal(r.hotelRate, 113);
});

test('worked example: fiscal-year boundary (Sep vs Oct 2027)', () => {
  assert.equal(trip({ year: 2027, month: 9 }, 1).n, 0);
  assert.equal(trip({ year: 2027, month: 10 }, 1).n, 1);
});

test('worked example: day trip (Nov 2026)', () => {
  const r = trip({ year: 2026, month: 11 }, 0);
  assert.equal(r.mie, 51);
  assert.equal(r.hotel, 0);
});

test('worked example: several travelers', () => {
  const r = trip({ year: 2027, month: 11 }, 5, { travelers: 3 });
  assert.equal(r.subtotal, 1436);
  assert.equal(r.total, 4308);
});

// Month parsing
test('parseMonth accepts YYYY-MM and MM/YYYY only', () => {
  assert.deepEqual(calc.parseMonth('2027-11'), { year: 2027, month: 11 });
  assert.deepEqual(calc.parseMonth('11/2027'), { year: 2027, month: 11 });
  assert.deepEqual(calc.parseMonth('3/2028'), { year: 2028, month: 3 });
  for (const bad of ['', '2027-13', '2027', 'Nov 2027', '2027-11-05', '00/2027']) {
    assert.equal(calc.parseMonth(bad), null, bad);
  }
});

test('days = nights + 1', () => {
  assert.equal(calc.travelDays(0), 1);
  assert.equal(calc.travelDays(5), 6);
});
