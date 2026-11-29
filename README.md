# Travel Budget

A static, browser-only tool that turns a few inputs per trip (month,
destination, nights, travelers) into a budget row using GSA per diem rates.
It runs on GitHub Pages with no server, no build step, and no runtime
dependencies beyond the vendored SheetJS library used for Excel export.

## Using it

Each row is one trip. Fill **Month**, **Destination** ("City, ST" or a ZIP),
**Nights**, and **# ppl** (defaults to 1). The tool fills the rest:

- **M&IE rate** and **Hotel rate** from the GSA locality for that month,
  escalated 5% per fiscal year beyond the loaded data year.
- **M&IE** = rate × (nights − 1 + 2 × 75%); a day trip gets 75% of one day.
- **Hotel** = hotel rate × nights.
- **Mileage** = miles × GSA POV rate in effect for the travel month.
- **Subtotal** (per traveler) and **Total** = subtotal × travelers.

Any rate or default can be overridden in its cell. Overridden cells are
tinted and get a ↺ reset control; overridden rates also show ⚠ with the
default in the tooltip. Changing a row's Destination or Month clears its rate
overrides. **Settings** changes the escalation, the first/last-day factor and
the default airfare, ground transport, conference fee and travelers for this
browser.

Rows are not saved between sessions. **Export Excel** is the saved record: it
writes live formulas, so reviewers can change inputs and see totals update.
**Export CSV** writes values only.

Keyboard: Tab moves right, Enter moves down, Esc reverts the cell you are
editing.

### Destination lookup

- A 5-digit ZIP resolves through GSA's ZIP code file.
- "City, ST" uses a ZIP-to-city table (GeoNames). Pick the suggestion with a
  county, such as "Roanoke, VA (Roanoke City)", when a city spans counties.
- When several GSA localities cover a destination, the county match wins;
  otherwise the tool uses the highest lodging rate for the travel month and
  lists the alternatives in the row note.
- Unrecognized text, and destinations outside the continental U.S., use the
  standard CONUS rate with a ⚠ warning. Enter a ZIP to be sure.

Lodging rates exclude taxes, and GSA rates are federal maximums, not market
prices.

## Running locally

Browsers block `fetch` from `file://`, so serve the folder:

```bash
python -m http.server 8000
```

Then open <http://localhost:8000/>. All URLs are relative, so the site also
works from a GitHub Pages project path.

## Deploying

Enable GitHub Pages for the repository (Settings → Pages → Deploy from a
branch → `main`, `/ (root)`). There is nothing to build.

## Tests

```bash
pip install -r requirements-dev.txt
```

```bash
pytest
```

```bash
node --test "tests/*.test.js"
```

## Repository layout

| Path | Purpose |
|---|---|
| `index.html`, `css/style.css` | Page and styles |
| `js/config.js` | Default constants, edited by hand |
| `js/calc.js` | Pure budget math (unit-tested) |
| `js/data.js` | Loads `data/*.json`, resolves destinations |
| `js/state.js` | Row model and override tracking |
| `js/ui.js` | Table rendering and events |
| `js/export.js` | CSV and XLSX export |
| `vendor/xlsx.mjs` | SheetJS Community Edition 0.20.3 (Apache-2.0) |
| `data/*.json` | Rate tables read by the app |
| `data/raw/` | Downloaded source files, committed for provenance |
| `updater/` | Python tooling: update check, converter, city index |
| `tests/` | JavaScript tests |

## Data sources

- GSA per diem rates and ZIP code files:
  <https://www.gsa.gov/travel/plan-book/per-diem-rates/per-diem-files>
- GSA POV mileage rates:
  <https://www.gsa.gov/travel/plan-book/transportation-airfare-pov-etc/privately-owned-vehicle-pov-mileage-reimbursement>
- City and county names: [GeoNames](https://www.geonames.org/) US postal
  codes, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

`data/meta.json` records each source file's name, URL, SHA-256 and download
date. Maintainers: see [CONTRIBUTING.md](CONTRIBUTING.md).
