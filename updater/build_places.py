"""Build data/places.json, the "City, ST" autocomplete index.

Usage:
    python -m updater.build_places data/raw/US.zip

The GSA files carry no city names, so the index comes from the GeoNames
US postal code file (https://download.geonames.org/export/zip/US.zip),
licensed CC BY 4.0. Each entry is [city, state, county, zip]. Run this
rarely; it is independent of the yearly GSA update.
"""

import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DATA = REPO / "data"
SOURCE_URL = "https://download.geonames.org/export/zip/US.zip"
ATTRIBUTION = ("City and county names from GeoNames (geonames.org), "
               "licensed under CC BY 4.0")
LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/"


def read_geonames(lines):
    """Yield [city, state, county, zip] from GeoNames postal-code rows.

    Columns: country, postal code, place name, admin1 name, admin1 code,
    admin2 name, admin2 code, ... Rows without a state (APO/FPO military
    codes) are skipped.
    """
    for row in csv.reader(lines, delimiter="\t", quoting=csv.QUOTE_NONE):
        if len(row) < 7 or row[0] != "US":
            continue
        zip_code, city, state, county = row[1], row[2].strip(), row[4].strip(), row[5].strip()
        if not state or not city or len(zip_code) != 5 or not zip_code.isdigit():
            continue
        yield [city, state, county or None, zip_code]


def build_places(zip_path):
    with zipfile.ZipFile(zip_path) as archive:
        with archive.open("US.txt") as fh:
            places = list(read_geonames(io.TextIOWrapper(fh, encoding="utf-8")))
    unique = {tuple(p) for p in places}
    return sorted((list(p) for p in unique), key=lambda p: (p[1], p[0], p[2] or "", p[3]))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("geonames_zip", type=Path, help="GeoNames US.zip")
    parser.add_argument("--data-dir", type=Path, default=DATA)
    parser.add_argument("--downloaded", help="download date, YYYY-MM-DD (default today)")
    args = parser.parse_args(argv)

    places = build_places(args.geonames_zip)
    if len(places) < 30_000:
        print(f"ERROR: only {len(places)} places; the file layout may have changed",
              file=sys.stderr)
        return 1
    (args.data_dir / "places.json").write_text(
        json.dumps(places, separators=(",", ":"), ensure_ascii=False) + "\n",
        encoding="utf-8")

    meta_path = args.data_dir / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    meta["places"] = {
        "name": args.geonames_zip.name,
        "url": SOURCE_URL,
        "sha256": hashlib.sha256(args.geonames_zip.read_bytes()).hexdigest(),
        "downloaded": args.downloaded or dt.date.today().isoformat(),
        "license": "CC BY 4.0",
        "license_url": LICENSE_URL,
        "attribution": ATTRIBUTION,
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n")
    print(f"Wrote {len(places)} places")
    return 0


if __name__ == "__main__":
    sys.exit(main())
