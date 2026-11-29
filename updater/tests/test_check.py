"""Tests for updater.check using saved GSA pages (no network)."""

import datetime as dt
import hashlib
import json
from pathlib import Path

import pytest

from updater import check

FIXTURES = Path(__file__).parent / "fixtures"
FILES_HTML = (FIXTURES / "per_diem_files.html").read_text()
POV_HTML = (FIXTURES / "pov_mileage.html").read_text()


def test_extract_newest_file_links():
    links = check.extract_file_links(FILES_HTML)
    assert links["zip_file"]["fiscal_year"] == 2027
    assert links["zip_file"]["name"] == "FY2027PerDiemZipCode_Validated090126.xlsx"
    assert links["rates_file"]["fiscal_year"] == 2027
    assert links["rates_file"]["url"] == (
        "https://www.gsa.gov/system/files/FY2027_PerDiemRates_Validated090126.xlsx")


def test_links_matched_by_label_not_fixed_name():
    page = """
      <a href="/system/files/FY2028_Something_New.xlsx">FY 28 per diem ZIP code [XLSX]</a>
      <a href="/system/files/odd-name.xlsx">FY 28 per diem rates [XLSX]</a>
      <a href="/system/files/FY2027_ZipCodeFile.xlsx">FY 27 per diem ZIP code</a>
      <a href="/system/files/notes.pdf">FY 28 highlights</a>"""
    links = check.extract_file_links(page)
    assert links["zip_file"]["url"] == "https://www.gsa.gov/system/files/FY2028_Something_New.xlsx"
    assert links["rates_file"]["name"] == "odd-name.xlsx"
    assert links["rates_file"]["fiscal_year"] == 2028


def test_missing_links_raise():
    with pytest.raises(check.CheckError, match="No XLSX link"):
        check.extract_file_links("<p>maintenance</p>")


def test_extract_current_mileage():
    effective, rate = check.extract_current_mileage(POV_HTML)
    assert effective == dt.date(2026, 7, 1)
    assert rate == 0.76


def test_mileage_layout_change_raises():
    with pytest.raises(check.CheckError):
        check.extract_current_mileage("<h2>Mileage</h2>")


@pytest.mark.parametrize("text, expected", [
    ("July 1, 2026", dt.date(2026, 7, 1)),
    ("Jan. 1, 2026", dt.date(2026, 1, 1)),
    ("Sept. 1, 2025", dt.date(2025, 9, 1)),
])
def test_parse_gsa_date(text, expected):
    assert check.parse_gsa_date(text) == expected


def test_compare_mileage():
    mileage = {"rates": [{"effective": "2026-07-01", "per_mile": 0.76}]}
    assert check.compare_mileage(dt.date(2026, 7, 1), 0.76, mileage) == []
    assert check.compare_mileage(dt.date(2027, 1, 1), 0.78, mileage)
    assert check.compare_mileage(dt.date(2026, 7, 1), 0.76, {"rates": []})


def make_data(tmp_path, zip_hash, rates_hash, fiscal_year=2027):
    meta = {"fiscal_year": fiscal_year, "sources": {
        "zip_file": {"name": "FY2027PerDiemZipCode_Validated090126.xlsx", "sha256": zip_hash},
        "rates_file": {"name": "FY2027_PerDiemRates_Validated090126.xlsx", "sha256": rates_hash}}}
    (tmp_path / "meta.json").write_text(json.dumps(meta))
    (tmp_path / "mileage.json").write_text(json.dumps(
        {"rates": [{"effective": "2026-07-01", "per_mile": 0.76}]}))
    return tmp_path


def fake_download(url):
    if url == check.FILES_URL:
        return FILES_HTML.encode()
    if url == check.MILEAGE_URL:
        return POV_HTML.encode()
    return url.encode()  # file contents stand-in


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def test_run_unchanged(tmp_path):
    base = "https://www.gsa.gov/system/files/"
    data = make_data(tmp_path, sha(base + "FY2027PerDiemZipCode_Validated090126.xlsx"),
                     sha(base + "FY2027_PerDiemRates_Validated090126.xlsx"))
    status, report = check.run(data, fake_download)
    assert status == "unchanged"
    assert "checklist" not in report


def test_run_detects_hash_change(tmp_path):
    data = make_data(tmp_path, "0" * 64, "0" * 64)
    status, report = check.run(data, fake_download)
    assert status == "changed"
    assert "Contents changed" in report
    assert "Maintainer checklist" in report


def test_run_detects_new_fiscal_year(tmp_path):
    data = make_data(tmp_path, "0" * 64, "0" * 64, fiscal_year=2026)
    status, report = check.run(data, fake_download)
    assert status == "changed"
    assert "New FY2027 zip file" in report


def test_run_reports_parse_error(tmp_path):
    data = make_data(tmp_path, "0" * 64, "0" * 64)
    status, report = check.run(data, lambda url: b"<html>blocked</html>")
    assert status == "error"
    assert "could not complete" in report
