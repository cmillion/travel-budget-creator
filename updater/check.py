"""Detect new GSA per diem files or a new POV mileage rate.

Usage:
    python -m updater.check [--report report.md]

Standard library only, so the GitHub Action needs no installs. The script
never converts data and never writes to data/. It prints a Markdown report
and, under GitHub Actions, sets the step output `status` to one of
`unchanged`, `changed` or `error` (the page could not be read or parsed).
"""

import argparse
import datetime as dt
import hashlib
import html
import json
import os
import re
import sys
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin

REPO = Path(__file__).resolve().parent.parent
DATA = REPO / "data"
FILES_URL = "https://www.gsa.gov/travel/plan-book/per-diem-rates/per-diem-files"
MILEAGE_URL = ("https://www.gsa.gov/travel/plan-book/transportation-airfare-pov-etc/"
               "privately-owned-vehicle-pov-mileage-reimbursement")
USER_AGENT = ("gsa-travel-budget-update-check/1.0 "
              "(weekly check for new GSA per diem files; static budgeting tool)")


class CheckError(Exception):
    """A GSA page could not be fetched or no longer has the expected layout."""


# --------------------------------------------------------------------------
# Fetching
# --------------------------------------------------------------------------

def fetch(url, timeout=60):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.read()
    except OSError as exc:
        raise CheckError(f"Could not fetch {url}: {exc}") from exc


# --------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------

class _LinkParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self._href, self._text = [], None, []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self._href, self._text = dict(attrs).get("href"), []

    def handle_data(self, data):
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self._href is not None:
            self.links.append((self._href, " ".join("".join(self._text).split())))
            self._href = None


def _fiscal_year(href, text):
    """Fiscal year from link text ("FY 27") or file name ("FY2027")."""
    if m := re.search(r"\bFY\s*(\d{2})\b", text, re.I):
        return 2000 + int(m.group(1))
    if m := re.search(r"FY\s*_?(20\d{2})", href, re.I):
        return int(m.group(1))
    return None


def _file_kind(href, text):
    haystack = f"{text} {href.rsplit('/', 1)[-1]}".lower().replace("_", "")
    if "zip code" in haystack or "zipcode" in haystack:
        return "zip_file"
    if "per diem rates" in haystack or "perdiemrates" in haystack or "masterrates" in haystack:
        return "rates_file"
    return None


def extract_file_links(page, base_url=FILES_URL):
    """Return {"zip_file": {...}, "rates_file": {...}} for the newest fiscal year.

    GSA file names change from year to year, so links are classified by
    fiscal-year label and file type rather than by a fixed URL.
    """
    parser = _LinkParser()
    parser.feed(page)
    newest = {}
    for href, text in parser.links:
        if not href or not href.lower().split("?")[0].endswith(".xlsx"):
            continue
        kind, year = _file_kind(href, text), _fiscal_year(href, text)
        if kind and year and year > newest.get(kind, {}).get("fiscal_year", 0):
            url = urljoin(base_url, href)
            newest[kind] = {"fiscal_year": year, "url": url,
                            "name": url.rsplit("/", 1)[-1], "text": text}
    missing = {"zip_file", "rates_file"} - set(newest)
    if missing:
        raise CheckError(f"No XLSX link found for: {', '.join(sorted(missing))}")
    return newest


def _page_text(page):
    page = re.sub(r"<(script|style)\b.*?</\1>", " ", page, flags=re.S | re.I)
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", page)).split())


def parse_gsa_date(text):
    """Parse "July 1, 2026", "Jan. 1, 2026" or "Sept. 1, 2026"."""
    cleaned = text.replace(".", "").replace("Sept ", "Sep ").strip()
    for fmt in ("%B %d, %Y", "%b %d, %Y"):
        try:
            return dt.datetime.strptime(cleaned, fmt).date()
        except ValueError:
            pass
    raise CheckError(f"Unrecognized date: {text!r}")


def extract_current_mileage(page):
    """Return (effective date, automobile $/mile) from the POV mileage page."""
    text = _page_text(page)
    heading = re.search(r"Current mileage rates for official travel on or after "
                        r"([A-Z][a-z]+\.? \d{1,2}, \d{4})", text)
    if not heading:
        raise CheckError("POV page: 'Current mileage rates ... on or after <date>' not found")
    rest = text[heading.end():]
    rate = re.search(r"Automobile An automobile was authorized.*?\$(\d+\.\d+) per mile", rest)
    if not rate:
        raise CheckError("POV page: current automobile rate not found")
    return parse_gsa_date(heading.group(1)), float(rate.group(1))


# --------------------------------------------------------------------------
# Comparison
# --------------------------------------------------------------------------

def compare_files(newest, meta, download=fetch):
    """List changes between the newest GSA files and data/meta.json."""
    changes = []
    sources = meta.get("sources", {})
    for kind, link in sorted(newest.items()):
        current, label = sources.get(kind, {}), kind.replace("_", " ")
        link["sha256"] = hashlib.sha256(download(link["url"])).hexdigest()
        if link["fiscal_year"] > meta.get("fiscal_year", 0):
            changes.append(f"New FY{link['fiscal_year']} {label}: {link['name']}")
        elif link["name"] != current.get("name"):
            changes.append(f"Renamed {label}: {current.get('name')} -> {link['name']}")
        elif link["sha256"] != current.get("sha256"):
            changes.append(f"Contents changed for {link['name']} (new SHA-256)")
    return changes


def compare_mileage(effective, per_mile, mileage):
    rates = mileage.get("rates") or []
    if not rates:
        return [f"mileage.json is empty; GSA lists ${per_mile} from {effective}"]
    last = rates[-1]
    if last["effective"] != effective.isoformat() or abs(last["per_mile"] - per_mile) > 1e-9:
        return [f"POV automobile rate: GSA lists ${per_mile:.3f} from {effective}; "
                f"mileage.json ends with ${last['per_mile']:.3f} from {last['effective']}"]
    return []


CHECKLIST = """\
### Maintainer checklist

- [ ] Download the new ZIP code XLSX and per diem rates XLSX above into `data/raw/`.
- [ ] Run `python -m updater.convert data/raw/<zip-file>.xlsx data/raw/<rates-file>.xlsx`.
- [ ] Confirm the script reports that the cross-check matched, and review its diff.
- [ ] For a mileage change, add an entry to `data/mileage.json` by hand.
- [ ] Run `pytest` and `node --test tests/`.
- [ ] Open a PR that closes this issue.

See CONTRIBUTING.md for details."""


def build_report(status, changes, newest=None, mileage=None, error=None):
    lines = ["## GSA data update check", "",
             f"Checked {dt.datetime.now(dt.timezone.utc):%Y-%m-%d %H:%M} UTC.", ""]
    if error:
        lines += ["**The check could not complete.** A GSA page may have changed "
                  "layout or refused the request.", "", f"```\n{error}\n```", ""]
    if changes:
        lines += ["### Changes", ""] + [f"- {c}" for c in changes] + [""]
    if newest:
        lines += ["### Newest files on GSA", "", "| File | FY | SHA-256 |", "|---|---|---|"]
        for link in newest.values():
            lines.append(f"| [{link['name']}]({link['url']}) | {link['fiscal_year']} "
                         f"| `{link.get('sha256', 'not downloaded')}` |")
        lines.append("")
    if mileage:
        lines += [f"POV automobile rate on GSA: ${mileage[1]:.3f} effective {mileage[0]} "
                  f"([source]({MILEAGE_URL}))", ""]
    if status != "unchanged":
        lines.append(CHECKLIST)
    return "\n".join(lines)


def run(data_dir=DATA, download=fetch):
    """Return (status, report)."""
    meta = json.loads((data_dir / "meta.json").read_text())
    mileage_data = json.loads((data_dir / "mileage.json").read_text())
    changes, newest, mileage = [], None, None
    try:
        newest = extract_file_links(download(FILES_URL).decode("utf-8", "replace"))
        changes += compare_files(newest, meta, download)
        mileage = extract_current_mileage(download(MILEAGE_URL).decode("utf-8", "replace"))
        changes += compare_mileage(*mileage, mileage_data)
    except CheckError as exc:
        return "error", build_report("error", changes, newest, mileage, error=str(exc))
    status = "changed" if changes else "unchanged"
    return status, build_report(status, changes, newest, mileage)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--report", type=Path, help="write the Markdown report here")
    parser.add_argument("--data-dir", type=Path, default=DATA)
    args = parser.parse_args(argv)

    status, report = run(args.data_dir)
    print(report)
    if args.report:
        args.report.write_text(report + "\n")
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a") as fh:
            fh.write(f"status={status}\n")
    print(f"\nstatus: {status}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
