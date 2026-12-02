import csv, io
from app.services.report_csv_service import COLUMNS, generate_report_csv, safe_cell
from app.services.report_pdf_service import generate_report_pdf
from app.services.report_contract import empty_management_report


def sample():
    report=empty_management_report();report["metadata"].update({"selected_date":"2026-08-11","start_date":"2026-08-12","end_date":"2026-08-12","generated_at":"2026-08-11T12:00:00Z","restaurant_name":"Rosmarino","restaurant_city":"London"})
    report["daily_breakdown"]=[{"date":"2026-08-12","day_of_week":"Wednesday","status":"Open","holiday_name":"=unsafe","predicted_covers":20,"staffing":{"total_staff_assignments":1,"roles":[{"role":"Chef","required_staff":1}]},"estimated_labour_cost":96.0,"estimated_revenue":600.0,"warnings":[]}]
    return report


def test_csv_bom_crlf_columns_and_injection():
    content=generate_report_csv(sample());assert content.startswith(b"\xef\xbb\xbf") and b"\r\n" in content
    rows=list(csv.DictReader(io.StringIO(content.decode("utf-8-sig"))))
    assert list(rows[0])==COLUMNS and rows[0]["holiday"]=="'=unsafe" and safe_cell("+1")=="'+1"


def test_pdf_has_magic_bytes_and_content():
    content=generate_report_pdf(sample());assert content.startswith(b"%PDF-") and len(content)>1000


def test_legacy_snapshot_with_weather_and_events_still_exports():
    report=sample()
    report["daily_breakdown"][0].update({"weather":{"available":True,"condition":"Rain"},"events":{"available":True,"event_count":2}})
    report["data_sources"].update({"weather":{"available":True,"message":None},"events":{"available":False,"message":"x"}})
    csv_rows=list(csv.DictReader(io.StringIO(generate_report_csv(report).decode("utf-8-sig"))))
    assert list(csv_rows[0])==COLUMNS and "weather_condition" not in COLUMNS
    assert generate_report_pdf(report).startswith(b"%PDF-")
