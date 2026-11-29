"""Convert GSA per diem XLSX files into the JSON tables the app reads.

Usage:
    python -m updater.convert data/raw/<zip-file>.xlsx data/raw/<rates-file>.xlsx

The ZIP code file is the source of rates.json, zips.json, and meta.json.
The per diem rates file is used only to cross-check every locality and
every monthly lodging and M&IE value. Nothing is written unless every
check passes; any layout change or mismatch exits non-zero.
"""

import argparse
import calendar
import datetime as dt
import hashlib
import json
import sys
from pathlib import Path

import pandas as pd

REPO = Path(__file__).resolve().parent.parent
DATA = REPO / "data"
GSA_FILES_URL = "https://www.gsa.gov/system/files/"

FY_MONTHS = ["Oct", "Nov", "Dec", "Jan", "Feb", "Mar",
             "Apr", "May", "Jun", "Jul", "Aug", "Sep"]
CAL_MONTHS = FY_MONTHS[3:] + FY_MONTHS[:3]
ZIP_COLUMNS = ["DestinationID", "Name", "County", "LocationDefined", "State",
               "ZIP", "FiscalYear", *FY_MONTHS, "Meals"]
RATES_COLUMNS = ["STATE", "DESTINATION", "COUNTY/LOCATION DEFINED",
                 "SEASON BEGIN", "SEASON END"]
STANDARD_DID = 0
MIN_ZIP_ROWS = 30_000
MIN_LOCALITIES = 200


class ConversionError(Exception):
    """The input files do not have the expected layout or do not agree."""


# --------------------------------------------------------------------------
# ZIP code file
# --------------------------------------------------------------------------

def read_zip_file(path):
    """Read the GSA ZIP code XLSX as strings and validate its layout."""
    df = pd.read_excel(path, dtype=str)
    if list(df.columns) != ZIP_COLUMNS:
        raise ConversionError(
            f"ZIP file columns changed.\n  expected: {ZIP_COLUMNS}\n"
            f"  found:    {list(df.columns)}")
    df = df.apply(lambda col: col.str.strip())

    bad_zip = ~df["ZIP"].str.fullmatch(r"\d{5}", na=False)
    if bad_zip.any():
        raise ConversionError(
            f"{bad_zip.sum()} ZIP values are not 5 digits, "
            f"e.g. {df.loc[bad_zip, 'ZIP'].head(3).tolist()}")
    for col in ["DestinationID", "FiscalYear", *FY_MONTHS, "Meals"]:
        bad = ~df[col].str.fullmatch(r"\d+", na=False)
        if bad.any():
            raise ConversionError(
                f"Column {col} has {bad.sum()} non-integer values, "
                f"e.g. {df.loc[bad, col].head(3).tolist()}")
    years = df["FiscalYear"].unique()
    if len(years) != 1:
        raise ConversionError(f"ZIP file holds several fiscal years: {sorted(years)}")
    return df


def build_localities(df):
    """Return {did: {name, state, mie, lodging[Jan..Dec]}} from the ZIP file."""
    localities = {}
    rate_cols = [*CAL_MONTHS, "Meals"]
    for did_text, group in df.groupby("DestinationID", sort=False):
        did = int(did_text)
        rates = group[rate_cols].drop_duplicates()
        names = group["Name"].unique()
        if len(rates) != 1 or len(names) != 1:
            raise ConversionError(f"DestinationID {did} has inconsistent rows")
        row = rates.iloc[0]
        # A locality can reach across state lines (District of Columbia
        # includes ZIPs in MD and VA); its home state is the most common one.
        state = group["State"].mode().iloc[0]
        localities[did] = {
            "name": names[0],
            "state": None if did == STANDARD_DID else state,
            "mie": int(row["Meals"]),
            "lodging": [int(row[m]) for m in CAL_MONTHS],
        }
    if STANDARD_DID not in localities:
        raise ConversionError("ZIP file has no standard rate (DestinationID 0)")
    return dict(sorted(localities.items()))


def build_zips(df):
    """Return {zip: [[did, county-or-None], ...]} keeping every locality."""
    zips = {}
    for zip_code, did, county in df[["ZIP", "DestinationID", "County"]].itertuples(index=False):
        did = int(did)
        county = None if did == STANDARD_DID or pd.isna(county) else county
        pairs = zips.setdefault(zip_code, [])
        if [did, county] not in pairs:
            pairs.append([did, county])
    return dict(sorted(zips.items()))


# --------------------------------------------------------------------------
# Per diem rates file (cross-check only)
# --------------------------------------------------------------------------

def _parse_date(text):
    return dt.datetime.strptime(str(text).strip(), "%B %d, %Y").date()


def _season_months(begin, end):
    """Calendar months (1-12) covered by a month-aligned season."""
    if begin.day != 1:
        raise ConversionError(f"Season starts mid-month: {begin}")
    if end.day != calendar.monthrange(end.year, end.month)[1]:
        raise ConversionError(f"Season ends mid-month: {end}")
    months, year, month = [], begin.year, begin.month
    while (year, month) <= (end.year, end.month):
        months.append(month)
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return months


def read_rates_file(path):
    """Return {(state, name): {"mie": int, "lodging": [12]}}; state None = standard."""
    df = pd.read_excel(path, header=1, dtype=str)
    cols = list(df.columns)
    if (cols[:5] != RATES_COLUMNS or len(cols) != 7
            or "Lodging" not in cols[5] or "M&IE" not in cols[6]):
        raise ConversionError(f"Rates file columns changed: {cols}")
    df.columns = [*RATES_COLUMNS, "LODGING", "MIE"]

    table = {}
    for i, row in enumerate(df.itertuples(index=False)):
        state = None if pd.isna(row.STATE) else row.STATE.strip()
        if state is None and i != 0:
            raise ConversionError(f"Rates file row {i + 3} has no state")
        name = "Standard Rate" if state is None else row.DESTINATION.strip()
        try:
            lodging, mie = int(row.LODGING), int(row.MIE)
            months = _season_months(_parse_date(row[3]), _parse_date(row[4]))
        except (TypeError, ValueError) as exc:
            raise ConversionError(f"Rates file row {i + 3}: {exc}") from exc
        entry = table.setdefault((state, name), {"mie": mie, "lodging": [None] * 12})
        if entry["mie"] != mie:
            raise ConversionError(f"{state} {name}: M&IE differs between seasons")
        for m in months:
            if entry["lodging"][m - 1] is not None:
                raise ConversionError(f"{state} {name}: overlapping seasons")
            entry["lodging"][m - 1] = lodging
    for key, entry in table.items():
        if None in entry["lodging"]:
            raise ConversionError(f"{key}: seasons do not cover all 12 months")
    return table


def cross_check(localities, rates_table):
    """List every disagreement between the ZIP file and the rates file."""
    problems = []
    by_key = {(loc["state"], loc["name"]): did for did, loc in localities.items()}
    for key in sorted(set(by_key) - set(rates_table), key=str):
        problems.append(f"Locality in ZIP file but not rates file: {key}")
    for key in sorted(set(rates_table) - set(by_key), key=str):
        problems.append(f"Locality in rates file but not ZIP file: {key}")
    for key in sorted(set(by_key) & set(rates_table), key=str):
        loc, ref = localities[by_key[key]], rates_table[key]
        if loc["mie"] != ref["mie"]:
            problems.append(f"{key}: M&IE {loc['mie']} vs {ref['mie']}")
        for m, (a, b) in enumerate(zip(loc["lodging"], ref["lodging"])):
            if a != b:
                problems.append(f"{key}: {calendar.month_abbr[m + 1]} lodging {a} vs {b}")
    return problems


# --------------------------------------------------------------------------
# Diff and output
# --------------------------------------------------------------------------

def diff_tables(old, new):
    """Human-readable lines describing changes between two rates.json dicts."""
    if not old:
        return ["No existing rates.json; all localities are new."]
    old_locs, new_locs = old["localities"], new["localities"]
    label = lambda loc: f"{loc['name']}, {loc['state'] or 'CONUS'}"
    lines = [f"Fiscal year {old['fiscal_year']} -> {new['fiscal_year']}"]
    for did in sorted(set(new_locs) - set(old_locs), key=int):
        lines.append(f"  + {did} {label(new_locs[did])}")
    for did in sorted(set(old_locs) - set(new_locs), key=int):
        lines.append(f"  - {did} {label(old_locs[did])}")
    for did in sorted(set(old_locs) & set(new_locs), key=int):
        a, b = old_locs[did], new_locs[did]
        changes = []
        if a["mie"] != b["mie"]:
            changes.append(f"M&IE {a['mie']}->{b['mie']}")
        if a["lodging"] != b["lodging"]:
            changes.append(f"lodging {min(a['lodging'])}-{max(a['lodging'])}"
                           f" -> {min(b['lodging'])}-{max(b['lodging'])}")
        if changes:
            lines.append(f"  ~ {did} {label(b)}: {', '.join(changes)}")
    lines.append(f"  {len(new_locs)} localities "
                 f"({len(new_locs) - len(old_locs):+d})")
    return lines


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def source_entry(path, downloaded):
    path = Path(path)
    return {"name": path.name, "url": GSA_FILES_URL + path.name,
            "sha256": sha256(path), "downloaded": downloaded}


def _load_json(path):
    return json.loads(path.read_text()) if path.exists() else None


def _rates_text(rates):
    """rates.json with one locality per line, so diffs stay readable."""
    lines = [f'  "{did}": {json.dumps(loc)}' for did, loc in rates["localities"].items()]
    return (f'{{\n"fiscal_year": {rates["fiscal_year"]},\n"localities": {{\n'
            + ",\n".join(lines) + "\n}\n}")


def _write_json(path, obj, compact=False):
    if path.name == "rates.json":
        text = _rates_text(obj)
    elif compact:
        text = json.dumps(obj, separators=(",", ":"))
    else:
        text = json.dumps(obj, indent=2)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text + "\n")
    tmp.replace(path)


def convert(zip_path, rates_path, data_dir=DATA, downloaded=None, force=False,
            out=sys.stdout):
    """Run every check, then write rates.json, zips.json and meta.json."""
    df = read_zip_file(zip_path)
    if len(df) < MIN_ZIP_ROWS:
        raise ConversionError(f"ZIP file has only {len(df)} rows (< {MIN_ZIP_ROWS})")
    fiscal_year = int(df["FiscalYear"].iloc[0])
    localities = build_localities(df)
    if len(localities) < MIN_LOCALITIES:
        raise ConversionError(f"Only {len(localities)} localities (< {MIN_LOCALITIES})")
    zips = build_zips(df)

    problems = cross_check(localities, read_rates_file(rates_path))
    if problems:
        raise ConversionError("Cross-check against the rates file failed:\n  "
                              + "\n  ".join(problems[:50]))

    data_dir = Path(data_dir)
    old_rates = _load_json(data_dir / "rates.json")
    if old_rates and not force and fiscal_year <= old_rates["fiscal_year"]:
        raise ConversionError(
            f"Fiscal year {fiscal_year} is not newer than the loaded "
            f"FY{old_rates['fiscal_year']} (use --force to rebuild the same year)")

    rates = {"fiscal_year": fiscal_year,
             "localities": {str(did): loc for did, loc in localities.items()}}
    downloaded = downloaded or dt.date.today().isoformat()
    meta = _load_json(data_dir / "meta.json") or {}
    meta.update({
        "fiscal_year": fiscal_year,
        "converted_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "sources": {"zip_file": source_entry(zip_path, downloaded),
                    "rates_file": source_entry(rates_path, downloaded)},
    })

    multi = sum(len(v) > 1 for v in zips.values())
    print(f"FY{fiscal_year}: {len(df)} ZIP rows, {len(localities) - 1} non-standard "
          f"localities, {len(zips)} ZIPs ({multi} with several localities)", file=out)
    print("Cross-check against rates file: all values match", file=out)
    print("\n".join(diff_tables(old_rates, rates)), file=out)

    _write_json(data_dir / "rates.json", rates)
    _write_json(data_dir / "zips.json", zips, compact=True)
    _write_json(data_dir / "meta.json", meta)
    return rates, zips, meta


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("zip_file", type=Path, help="GSA per diem ZIP code XLSX")
    parser.add_argument("rates_file", type=Path, help="GSA per diem rates XLSX")
    parser.add_argument("--data-dir", type=Path, default=DATA)
    parser.add_argument("--downloaded", help="download date, YYYY-MM-DD (default today)")
    parser.add_argument("--force", action="store_true",
                        help="allow a fiscal year that is not newer than the current one")
    args = parser.parse_args(argv)
    try:
        convert(args.zip_file, args.rates_file, args.data_dir, args.downloaded, args.force)
    except ConversionError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
