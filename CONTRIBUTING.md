# Maintainer guide

GSA data changes rarely: new per diem rates take effect each October 1, and
the POV mileage rate changes on January 1 and sometimes mid-year. The
**Check for new GSA data** workflow runs weekly from July to October and
monthly otherwise. It only detects changes. When it finds one, or cannot read
the GSA pages, it opens an issue labeled `gsa-update` (or comments on the open
one). A maintainer then adds the data by hand as below.

Set up the tooling once:

```bash
pip install -r requirements-dev.txt
```

## New per diem rates

1. **Download** the new ZIP code XLSX and per diem rates XLSX linked in the
   issue into `data/raw/`. Keep GSA's file names. Do not delete older raw
   files; they document what earlier versions were built from.

2. **Convert**:

   ```bash
   python -m updater.convert data/raw/<zip-file>.xlsx data/raw/<rates-file>.xlsx
   ```

   This rewrites `data/rates.json`, `data/zips.json` and `data/meta.json`.
   Pass `--downloaded YYYY-MM-DD` if you downloaded the files on an earlier
   day. `data/places.json` is not touched.

3. **Read the output.** Before writing anything, the script checks:

   - the ZIP file's exact columns, 5-digit ZIPs, integer rates, a single
     fiscal year, and minimum row and locality counts;
   - that the fiscal year is newer than the one loaded (use `--force` only to
     rebuild the same year);
   - that every locality, every monthly lodging value and every M&IE value
     matches the per diem rates file, matched by state and name.

   It exits non-zero and writes nothing on a layout change or a mismatch.
   On success it prints a diff: localities added (`+`), removed (`-`) and
   changed (`~`).

   If the layout check fails because GSA renamed or reordered columns,
   update `ZIP_COLUMNS` or `RATES_COLUMNS` in `updater/convert.py`, add a
   test for the new layout, and run it again. If the cross-check fails, do
   not force it through; compare the two files and ask GSA if needed.

4. **Test and review**:

   ```bash
   pytest
   ```

   ```bash
   node --test "tests/*.test.js"
   ```

   Serve the site (`python -m http.server`) and spot-check a few
   destinations against the [GSA lookup](https://www.gsa.gov/travel/plan-book/per-diem-rates).
   Then open a pull request that closes the issue.

## New mileage rate

Edit `data/mileage.json` by hand. Add an entry at the end with the effective
date and the automobile rate (the "no government vehicle authorized or
available" column) from the
[GSA POV page](https://www.gsa.gov/travel/plan-book/transportation-airfare-pov-etc/privately-owned-vehicle-pov-mileage-reimbursement):

```json
{ "effective": "2027-01-01", "per_mile": 0.000 }
```

Keep entries in date order and copy the value exactly; do not estimate.
Update the `note` line with the date you copied it. Then run the tests and
open a pull request.

## City index (rarely)

`data/places.json` comes from the GeoNames US postal code file, not from GSA.
Refresh it every year or two:

```bash
curl -L -o data/raw/geonames-US.zip https://download.geonames.org/export/zip/US.zip
```

```bash
python -m updater.build_places data/raw/geonames-US.zip
```

The script also records the source, hash, license and attribution under
`places` in `data/meta.json`. GeoNames data is licensed CC BY 4.0; the page
footer carries the attribution.

## Default constants

Escalation, the first/last-day factor and the default airfare, ground
transport, conference fee and travelers live in `js/config.js`. Edit them
there; users can still override them in Settings for their own browser.
`warnOnUnexportedRows` controls the "leave page?" prompt.

## If the update check breaks

GSA occasionally redesigns pages or blocks scripted requests. The check sends
a descriptive User-Agent and matches links by fiscal-year label and file type
rather than fixed URLs. If it reports an error repeatedly:

- Run `python -m updater.check` locally to see the message.
- Update the parsing in `updater/check.py` and refresh the saved pages in
  `updater/tests/fixtures/`.
- As a fallback, the [GSA per diem API](https://open.gsa.gov/api/perdiem/)
  (free api.data.gov key stored as a repository secret) can serve the check.
  The converter still uses the downloaded XLSX files.

## Code layout

All budget math is in `js/calc.js` as pure functions; `js/data.js`,
`js/state.js` and `js/export.js` are also DOM-free and covered by
`node --test`. Only `js/ui.js` touches the page. The app has no build step
and no npm dependencies; `package.json` exists only to declare ES modules and
the test command.
