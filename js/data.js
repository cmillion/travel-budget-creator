// Loads data/*.json and resolves destinations to GSA localities.
// Everything except loadData() is pure, so it can be tested with node --test.

export const STANDARD_DID = '0';
export const NOT_FOUND_WARNING =
  'Destination not found, standard CONUS rate used. Enter a ZIP to be sure.';
export const NON_CONUS_WARNING =
  'Outside the continental U.S. Non-CONUS rates are not loaded yet, ' +
  'so the standard CONUS rate is used.';
const NON_CONUS_STATES = new Set(['AK', 'HI', 'PR', 'VI', 'GU', 'AS', 'MP', 'MH', 'FM', 'PW']);

/** Fetch every data file relative to the page, so a project path works. */
export async function loadData(base = 'data/') {
  const root = new URL(base, document.baseURI);
  const get = async (name) => {
    const response = await fetch(new URL(name, root));
    if (!response.ok) throw new Error(`Could not load ${name}: HTTP ${response.status}`);
    return response.json();
  };
  const [rates, zips, places, mileage, meta] = await Promise.all(
    ['rates.json', 'zips.json', 'places.json', 'mileage.json', 'meta.json'].map(get));
  return createIndex({ rates, zips, places, mileage, meta });
}

// --------------------------------------------------------------------------
// Index
// --------------------------------------------------------------------------

/**
 * Build lookup structures. places is an array of [city, state, county, zip];
 * the index groups it into one place per (city, state, county).
 */
export function createIndex({ rates, zips, places = [], mileage = { rates: [] }, meta = {} }) {
  const groups = new Map();
  const zipCounty = new Map();
  for (const [city, state, county, zip] of places) {
    if (county && !zipCounty.has(zip)) zipCounty.set(zip, county);
    const key = `${city.toLowerCase()}|${state}|${county ?? ''}`;
    if (!groups.has(key)) {
      groups.set(key, { city, state, county, countyLabel: countyLabel(county), zips: [] });
    }
    groups.get(key).zips.push(zip);
  }

  const byCityState = new Map();
  for (const place of groups.values()) {
    const key = cityKey(place.city, place.state);
    if (!byCityState.has(key)) byCityState.set(key, []);
    byCityState.get(key).push(place);
  }

  const suggestions = [...groups.values()]
    .map((place) => {
      const showCounty = byCityState.get(cityKey(place.city, place.state)).length > 1;
      return { ...place, label: placeLabel(place, showCounty), search: place.city.toLowerCase() };
    })
    .sort((a, b) => a.search.localeCompare(b.search) || a.state.localeCompare(b.state)
                    || a.label.localeCompare(b.label));
  return { rates, zips, mileage, meta, byCityState, suggestions, zipCounty };
}

function cityKey(city, state) {
  return `${city.trim().toLowerCase()}|${state.trim().toUpperCase()}`;
}

function placeLabel(place, showCounty) {
  const base = `${place.city}, ${place.state}`;
  return showCounty && place.county ? `${base} (${place.countyLabel})` : base;
}

/** GeoNames "Fairfax (city)" or "City of Richmond" shown as "Fairfax City". */
export function countyLabel(county) {
  if (!county) return null;
  const m = county.match(/^(.+?)\s*\(city\)?$/) ?? county.match(/^City of (.+)$/);
  return m ? `${m[1]} City` : county;
}

/**
 * Reduce a county name from either source to a comparable key.
 * GSA:      "Hampshire County, MA", "Fairfax City, VA", "Baltimore City, MD"
 * GeoNames: "Hampshire", "Fairfax (city)", "City of Richmond", "Colonial Heights (city"
 * Independent cities keep a trailing " city", so "Fairfax City" and
 * "Fairfax County" stay distinct.
 */
export function normalizeCounty(name) {
  if (!name) return '';
  let s = name.toLowerCase().replace(/,\s*[a-z]{2}$/, '').trim();
  s = s.replace(/\s*\(city\)?$/, ' city');
  s = s.replace(/^city of (.+)$/, '$1 city');
  s = s.replace(/\s+(county|parish|borough|census area|municipality|city and borough)$/, '');
  return s.replace(/\bsaint\b/g, 'st').replace(/[^a-z0-9]+/g, ' ').trim();
}

const countyMatches = (gsa, place) => normalizeCounty(gsa) === normalizeCounty(place);

// GSA sometimes labels an independent city as a county ("Alexandria County, VA"),
// so a second pass ignores the "city" marker.
const countyMatchesLoosely = (gsa, place) => {
  const strip = (s) => normalizeCounty(s).replace(/ city$/, '');
  return strip(gsa) === strip(place);
};

// --------------------------------------------------------------------------
// Autocomplete
// --------------------------------------------------------------------------

/** Up to `limit` places whose city starts with the query ("spring", "spring, m"). */
export function suggestPlaces(index, query, limit = 12) {
  const match = String(query).trim().toLowerCase()
    .match(/^([^,(]*?)\s*(?:,\s*([a-z]{0,2}))?(?:\s*\(.*)?$/);
  if (!match || match[1].length < 2 || /^\d/.test(match[1])) return [];
  const [, city, state] = match;
  const out = [];
  for (const place of index.suggestions) {
    if (!place.search.startsWith(city)) continue;
    if (state && !place.state.toLowerCase().startsWith(state)) continue;
    out.push(place);
    if (out.length >= limit) break;
  }
  return out;
}

/** Parse "City, ST" or "City, ST (County)", or return null. */
export function parsePlace(text) {
  const m = String(text).trim().match(/^(.+?)\s*,\s*([A-Za-z]{2})\s*(?:\((.+)\))?$/);
  return m ? { city: m[1], state: m[2].toUpperCase(), county: m[3]?.trim() ?? null } : null;
}

// --------------------------------------------------------------------------
// Resolution
// --------------------------------------------------------------------------

const lodgingFor = (index, did, month) => index.rates.localities[did].lodging[(month ?? 1) - 1];

function localityLabel(index, did) {
  const loc = index.rates.localities[did];
  return loc.state ? `${loc.name}, ${loc.state}` : 'Standard CONUS rate';
}

/** Order DIDs by lodging for the month, then M&IE, highest first. */
function rankByLodging(index, dids, month) {
  return [...dids].sort((a, b) =>
    lodgingFor(index, b, month) - lodgingFor(index, a, month)
    || index.rates.localities[b].mie - index.rates.localities[a].mie
    || Number(a) - Number(b));
}

/**
 * Choose among candidate [did, county] pairs: one candidate is used as is;
 * otherwise the county match, then the highest lodging rate for the travel
 * month (conservative for a budget). Returns {did, alternatives} or null.
 */
export function chooseLocality(index, candidates, county, month) {
  const dids = [...new Set(candidates.map(([did]) => String(did)))]
    .filter((did) => did in index.rates.localities);
  if (dids.length === 0) return null;
  if (dids.length === 1) return { did: dids[0], alternatives: [] };

  let pool = dids;
  if (county) {
    for (const matches of [countyMatches, countyMatchesLoosely]) {
      const hits = [...new Set(candidates
        .filter(([, c]) => c && matches(c, county))
        .map(([did]) => String(did)))];
      if (hits.length === 1) return { did: hits[0], alternatives: [] };
      if (hits.length > 1) {
        pool = hits;
        break;
      }
    }
  }
  const did = rankByLodging(index, pool, month)[0];
  return { did, alternatives: dids.filter((d) => d !== did) };
}

/** Pick for one place: its ZIPs' candidates, narrowed by its county. */
function choosePlace(index, place, month) {
  const candidates = place.zips.flatMap((z) => index.zips[z] ?? []);
  return chooseLocality(index, candidates, place.county, month);
}

function standardResult(index, warning) {
  return { did: STANDARD_DID, label: localityLabel(index, STANDARD_DID), warning, notes: [] };
}

function result(index, choice, month, prefix = null) {
  const label = localityLabel(index, choice.did);
  const notes = [];
  if (choice.alternatives.length) {
    const alternatives = rankByLodging(index, choice.alternatives, month)
      .map((d) => `${localityLabel(index, d)} ($${lodgingFor(index, d, month)})`)
      .join('; ');
    notes.push(`Several GSA localities cover this destination; used ${label} ` +
               `($${lodgingFor(index, choice.did, month)}). Alternatives: ${alternatives}.`);
  }
  return { did: choice.did, label: prefix ? `${prefix} → ${label}` : label, warning: null, notes };
}

function resolveZip(index, zip, month) {
  const candidates = index.zips[zip];
  if (!candidates) return standardResult(index, NOT_FOUND_WARNING);
  const choice = chooseLocality(index, candidates, index.zipCounty.get(zip) ?? null, month);
  return choice ? result(index, choice, month, zip) : standardResult(index, NOT_FOUND_WARNING);
}

function resolvePlace(index, place, month) {
  if (NON_CONUS_STATES.has(place.state)) return standardResult(index, NON_CONUS_WARNING);
  let matches = index.byCityState.get(cityKey(place.city, place.state)) ?? [];
  if (place.county) {
    const wanted = place.county.toLowerCase();
    const exact = matches.filter((p) => p.countyLabel?.toLowerCase() === wanted
                                        || p.county?.toLowerCase() === wanted);
    if (exact.length) matches = exact;
  }
  // Apply the county rule within each county the city spans, then take the
  // highest lodging rate among the per-county picks.
  const picks = matches.map((p) => choosePlace(index, p, month)).filter(Boolean);
  if (picks.length === 0) return standardResult(index, NOT_FOUND_WARNING);
  const did = rankByLodging(index, [...new Set(picks.map((p) => p.did))], month)[0];
  const all = new Set(picks.flatMap((p) => [p.did, ...p.alternatives]));
  all.delete(did);
  return result(index, { did, alternatives: [...all] }, month);
}

/**
 * Resolve destination text for a travel month (1-12, or null if unknown).
 * Returns {did, label, warning, notes}, or null for empty text.
 */
export function resolveDestination(index, text, month = null) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const zip = s.match(/^(\d{5})(?:-\d{4})?$/);
  if (zip) return resolveZip(index, zip[1], month);
  const place = parsePlace(s);
  return place ? resolvePlace(index, place, month) : standardResult(index, NOT_FOUND_WARNING);
}
