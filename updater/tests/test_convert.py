"""Converter tests on small synthetic XLSX files built with openpyxl."""

import io
import json

import pytest
from openpyxl import Workbook

from updater import convert as cv

FY_MONTHS = cv.FY_MONTHS

# Northampton: Oct..Sep lodging; Jun-Sep high season to prove month reordering.
NORTHAMPTON_FY = [150, 151, 152, 153, 154, 155, 156, 157, 200, 201, 202, 203]
SPRINGFIELD_FY = [131] * 12


def zip_rows():
    std = ["0", "Standard Rate", None, None]
    north = ["154", "Northampton", "Hampshire County, MA", "Hampshire"]
    spring = ["158", "Springfield", "Hampden County, MA", "Hampden"]
    return [
        [*north, "MA", "01002", "2027", *NORTHAMPTON_FY, "80"],
        [*north, "MA", "01011", "2027", *NORTHAMPTON_FY, "80"],
        [*spring, "MA", "01011", "2027", *SPRINGFIELD_FY, "74"],
        [*std, "MA", "01054", "2027", *[113] * 12, "68"],
        [*north, "MA", "01054", "2027", *NORTHAMPTON_FY, "80"],
        [*std, "VT", "05001", "2027", *[113] * 12, "68"],
    ]


def rates_rows():
    north = ["MA", "Northampton", "Hampshire"]
    return [
        [None, "Standard CONUS rate applies...", None, "October 1, 2026", "September 30, 2027", 113, 68],
        [*north, "October 1, 2026", "May 31, 2027", None, 80],  # filled per month below
        ["MA", "Springfield", "Hampden", "October 1, 2026", "September 30, 2027", 131, 74],
    ]


def write_zip_xlsx(path, rows=None, columns=None):
    wb = Workbook()
    ws = wb.active
    ws.append(columns or cv.ZIP_COLUMNS)
    for row in rows or zip_rows():
        ws.append(row)
    wb.save(path)


def write_rates_xlsx(path, rows=None):
    wb = Workbook()
    ws = wb.active
    ws.append(["FY2027 Per Diem Rates - Effective October 1, 2026"])
    ws.append([*cv.RATES_COLUMNS, "FY27 Lodging Rate", "FY27 M&IE"])
    if rows is None:
        rows = [rates_rows()[0]]
        # Northampton as one season per month, which the converter must merge.
        months = [("October", 2026, 31), ("November", 2026, 30), ("December", 2026, 31),
                  ("January", 2027, 31), ("February", 2027, 28), ("March", 2027, 31),
                  ("April", 2027, 30), ("May", 2027, 31), ("June", 2027, 30),
                  ("July", 2027, 31), ("August", 2027, 31), ("September", 2027, 30)]
        for (name, year, last), lodging in zip(months, NORTHAMPTON_FY):
            rows.append(["MA", "Northampton", "Hampshire", f"{name} 1, {year}",
                         f"{name} {last}, {year}", lodging, 80])
        rows.append(rates_rows()[2])
    for row in rows:
        ws.append(row)
    wb.save(path)


@pytest.fixture
def files(tmp_path):
    zip_path, rates_path = tmp_path / "zip.xlsx", tmp_path / "rates.xlsx"
    write_zip_xlsx(zip_path)
    write_rates_xlsx(rates_path)
    data = tmp_path / "data"
    data.mkdir()
    return zip_path, rates_path, data


@pytest.fixture(autouse=True)
def small_thresholds(monkeypatch):
    monkeypatch.setattr(cv, "MIN_ZIP_ROWS", 1)
    monkeypatch.setattr(cv, "MIN_LOCALITIES", 1)


def run(files, **kwargs):
    zip_path, rates_path, data = files
    return cv.convert(zip_path, rates_path, data, downloaded="2026-11-29",
                      out=io.StringIO(), **kwargs)


def test_month_reordering_to_calendar_order(files):
    rates, _, _ = run(files)
    north = rates["localities"]["154"]
    # Calendar order: Jan..Sep come from FY positions 3..11, then Oct..Dec.
    assert north["lodging"] == NORTHAMPTON_FY[3:] + NORTHAMPTON_FY[:3]
    assert north["lodging"][0] == 153    # January
    assert north["lodging"][5] == 200    # June
    assert north["lodging"][9] == 150    # October
    assert north["mie"] == 80


def test_standard_rate_and_state(files):
    rates, _, _ = run(files)
    std = rates["localities"]["0"]
    assert std == {"name": "Standard Rate", "state": None, "mie": 68, "lodging": [113] * 12}
    assert rates["fiscal_year"] == 2027
    assert rates["localities"]["154"]["state"] == "MA"


def test_zips_keep_every_locality(files):
    _, zips, _ = run(files)
    assert zips["01011"] == [[154, "Hampshire County, MA"], [158, "Hampden County, MA"]]
    assert zips["01054"] == [[0, None], [154, "Hampshire County, MA"]]
    assert zips["05001"] == [[0, None]]


def test_outputs_written(files):
    run(files)
    data = files[2]
    meta = json.loads((data / "meta.json").read_text())
    assert meta["fiscal_year"] == 2027
    assert meta["sources"]["zip_file"]["name"] == "zip.xlsx"
    assert len(meta["sources"]["zip_file"]["sha256"]) == 64
    assert meta["sources"]["rates_file"]["downloaded"] == "2026-11-29"
    rates = json.loads((data / "rates.json").read_text())
    assert set(rates["localities"]) == {"0", "154", "158"}
    assert json.loads((data / "zips.json").read_text())["01002"] == [[154, "Hampshire County, MA"]]


def test_zip_leading_zeros_kept_when_read_as_text(files):
    _, zips, _ = run(files)
    assert all(len(z) == 5 for z in zips)


def assert_nothing_written(data):
    assert not (data / "rates.json").exists()


def test_layout_change_fails(files, tmp_path):
    zip_path, rates_path, data = files
    columns = list(cv.ZIP_COLUMNS)
    columns[1] = "Destination"
    write_zip_xlsx(zip_path, columns=columns)
    with pytest.raises(cv.ConversionError, match="columns changed"):
        run(files)
    assert_nothing_written(data)


def test_non_integer_lodging_fails(files):
    zip_path, _, data = files
    rows = zip_rows()
    rows[0][8] = "n/a"
    write_zip_xlsx(zip_path, rows)
    with pytest.raises(cv.ConversionError, match="non-integer"):
        run(files)
    assert_nothing_written(data)


def test_bad_zip_fails(files):
    zip_path, _, data = files
    rows = zip_rows()
    rows[0][5] = "1002"
    write_zip_xlsx(zip_path, rows)
    with pytest.raises(cv.ConversionError, match="5 digits"):
        run(files)


def test_several_fiscal_years_fail(files):
    zip_path, _, _ = files
    rows = zip_rows()
    rows[0][6] = "2026"
    write_zip_xlsx(zip_path, rows)
    with pytest.raises(cv.ConversionError, match="several fiscal years"):
        run(files)


def test_cross_check_value_mismatch_fails(files):
    _, rates_path, data = files
    rows = rates_rows()
    rows = [rows[0],
            ["MA", "Northampton", "Hampshire", "October 1, 2026", "September 30, 2027", 150, 80],
            rows[2]]
    write_rates_xlsx(rates_path, rows)
    with pytest.raises(cv.ConversionError, match="lodging"):
        run(files)
    assert_nothing_written(data)


def test_cross_check_missing_locality_fails(files):
    _, rates_path, _ = files
    rows = rates_rows()
    write_rates_xlsx(rates_path, [rows[0], rows[2]])
    with pytest.raises(cv.ConversionError, match="not rates file"):
        run(files)


def test_cross_check_mie_mismatch_fails(files):
    _, rates_path, _ = files
    write_rates_xlsx(rates_path, [
        rates_rows()[0],
        ["MA", "Northampton", "Hampshire", "October 1, 2026", "September 30, 2027", 1, 80],
        ["MA", "Springfield", "Hampden", "October 1, 2026", "September 30, 2027", 131, 80],
    ])
    with pytest.raises(cv.ConversionError, match="M&IE 74 vs 80"):
        run(files)


def test_rates_file_mid_month_season_fails(files):
    _, rates_path, _ = files
    rows = [rates_rows()[0],
            ["MA", "Springfield", "Hampden", "October 15, 2026", "September 30, 2027", 131, 74]]
    write_rates_xlsx(rates_path, rows)
    with pytest.raises(cv.ConversionError, match="mid-month"):
        run(files)


def test_rates_file_layout_change_fails(files, tmp_path):
    _, rates_path, _ = files
    wb = Workbook()
    ws = wb.active
    ws.append(["title"])
    ws.append(["STATE", "CITY", "COUNTY", "BEGIN", "END", "Lodging", "M&IE"])
    wb.save(rates_path)
    with pytest.raises(cv.ConversionError, match="Rates file columns changed"):
        run(files)


def test_fiscal_year_must_be_newer(files):
    run(files)
    with pytest.raises(cv.ConversionError, match="not newer"):
        run(files)
    run(files, force=True)


def test_diff_reports_changes():
    old = {"fiscal_year": 2026, "localities": {
        "0": {"name": "Standard Rate", "state": None, "mie": 68, "lodging": [110] * 12},
        "9": {"name": "Gone", "state": "VT", "mie": 68, "lodging": [120] * 12}}}
    new = {"fiscal_year": 2027, "localities": {
        "0": {"name": "Standard Rate", "state": None, "mie": 68, "lodging": [113] * 12},
        "7": {"name": "Added", "state": "MA", "mie": 80, "lodging": [150] * 12}}}
    text = "\n".join(cv.diff_tables(old, new))
    assert "2026 -> 2027" in text
    assert "+ 7 Added, MA" in text
    assert "- 9 Gone, VT" in text
    assert "~ 0 Standard Rate, CONUS: lodging 110-110 -> 113-113" in text


def test_main_exits_nonzero_on_error(files, capsys):
    zip_path, rates_path, data = files
    write_rates_xlsx(rates_path, [rates_rows()[0]])
    code = cv.main([str(zip_path), str(rates_path), "--data-dir", str(data)])
    assert code == 1
    assert "ERROR" in capsys.readouterr().err
