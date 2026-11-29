// Pure budget math. No DOM access, so every rule can be tested with node --test.
//
// Months are {year, month} with month 1-12. Rates are per person, per night
// (lodging) or per day (M&IE). Every cost is per traveler; only the total
// multiplies by the number of travelers.

/** Round half up to a whole number. Valid for non-negative x. */
export function roundHalfUp(x) {
  return Math.floor(x + 0.5 + 1e-9);
}

/** Parse "YYYY-MM", "MM/YYYY" or "M/YYYY" into {year, month}, or null. */
export function parseMonth(text) {
  const s = String(text ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})$/);
  let year, month;
  if (m) [year, month] = [Number(m[1]), Number(m[2])];
  else if ((m = s.match(/^(\d{1,2})\/(\d{4})$/))) [year, month] = [Number(m[2]), Number(m[1])];
  else return null;
  if (month < 1 || month > 12 || year < 1900 || year > 2200) return null;
  return { year, month };
}

/** Format {year, month} as "YYYY-MM". */
export function formatMonth({ year, month }) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Federal fiscal year: October through December belong to the next year. */
export function fiscalYear({ year, month }) {
  return month >= 10 ? year + 1 : year;
}

/** Years of escalation from the loaded data year to the travel month. */
export function escalationYears(travel, fyData) {
  const n = fiscalYear(travel) - fyData;
  return { n: Math.max(0, n), beforeData: n < 0 };
}

/** Escalate a base rate n years, always from the unrounded base. */
export function escalate(base, rate, n) {
  return roundHalfUp(base * (1 + rate) ** n);
}

/** Days on travel: nights + 1. */
export function travelDays(nights) {
  return nights + 1;
}

/** M&IE cost: full days in between, f of a day on the first and last day. */
export function mieCost(rate, nights, f) {
  const days = nights === 0 ? f : (nights - 1) + 2 * f;
  return roundHalfUp(rate * days);
}

export function hotelCost(rate, nights) {
  return roundHalfUp(rate * nights);
}

export function mileageCost(miles, rate) {
  return roundHalfUp(miles * rate);
}

/**
 * POV rate for a travel month: the latest entry effective on or before the
 * first of the month. Before the first entry use the first; after the last
 * use the last, unescalated. Returns null when there are no entries.
 */
export function mileageRateFor(rates, travel) {
  if (!rates?.length) return null;
  const first = `${formatMonth(travel)}-01`;
  const sorted = [...rates].sort((a, b) => a.effective.localeCompare(b.effective));
  let chosen = sorted[0];
  for (const entry of sorted) {
    if (entry.effective <= first) chosen = entry;
  }
  return chosen.per_mile;
}

/**
 * GSA rates for a locality in a travel month, escalated beyond the data year.
 * Returns {mieRate, hotelRate, mieBase, hotelBase, fy, n, beforeData}.
 */
export function gsaRates(locality, travel, fyData, escalationRate) {
  const { n, beforeData } = escalationYears(travel, fyData);
  const hotelBase = locality.lodging[travel.month - 1];
  const mieBase = locality.mie;
  return {
    mieBase,
    hotelBase,
    mieRate: escalate(mieBase, escalationRate, n),
    hotelRate: escalate(hotelBase, escalationRate, n),
    fy: fiscalYear(travel),
    n,
    beforeData,
  };
}

/**
 * Costs for one trip. Every argument is a number; mileageRate may be null
 * only when miles is 0.
 */
export function tripCosts({ nights, travelers, mieRate, hotelRate, airfare, miles,
                            mileageRate, groundTransport, conferenceFee }, f) {
  const mie = mieCost(mieRate, nights, f);
  const hotel = hotelCost(hotelRate, nights);
  const mileage = miles === 0 ? 0 : mileageCost(miles, mileageRate);
  const subtotal = mie + hotel + airfare + mileage + groundTransport + conferenceFee;
  return { mie, hotel, mileage, subtotal, total: subtotal * travelers };
}
