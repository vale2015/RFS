import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import pytest
from app.services.report_service import generate_management_report


def forecast(days=7):
    return {"forecast":[{"date":f"2026-08-{12+i:02d}","day_of_week":"Wednesday","closed":i==1,
        "holiday_name":None,"closure_reason":"Weekly closure" if i==1 else None,"predicted_total_covers":0 if i==1 else 20+i,
        "input_features":{"same_day_avg_7":3,"walk_in_avg_7":4,"advance_avg_7":5,"duration_avg_7":90}} for i in range(days)]}


def internal():
    return ([{"min_covers":0,"max_covers":100,"kitchen_staff":1,"floor_staff":2,"bar_staff":1,"supervisor_staff":1}],
        # #81 PM pay rates (30 Nov 2026): Mains/Pass 16.00 (renamed from Chef), Waiter 13.25, Bartender 13.50, Supervisor 15.00.
        {("Mains/Pass","Kitchen"):{"role_name":"Mains/Pass","department":"Kitchen","hourly_rate":16,"standard_shift_hours":8,"costing_key":"kitchen_staff"},
         ("Waiter","Floor"):{"role_name":"Waiter","department":"Floor","hourly_rate":13.25,"standard_shift_hours":8,"costing_key":"floor_staff"},
         ("Bartender","Bar"):{"role_name":"Bartender","department":"Bar","hourly_rate":13.5,"standard_shift_hours":8,"costing_key":"bar_staff"},
         ("Supervisor","Management"):{"role_name":"Supervisor","department":"Management","hourly_rate":15,"standard_shift_hours":8,"costing_key":"supervisor_staff"}},
        {"average_spend_per_cover":30,"food_cost_percentage":30})


@pytest.mark.parametrize("days",[7,10])
def test_report_is_canonical_serializable_and_calls_prediction_once(days):
    calls=[]
    report=generate_management_report("2026-08-11",days,predictor=lambda **kw:(calls.append(kw) or forecast(days)),
        internal_loader=internal)
    assert len(calls)==1 and len(report["daily_breakdown"])==days
    assert report["summary"]["closed_days"]==1
    assert report["daily_breakdown"][1]["estimated_labour_cost"]==0
    # Per open day: 1 x 16.00 + 2 x 13.25 + 1 x 13.50 + 1 x 15.00 = 71.00 per hour x 8 hours = 568.00.
    assert report["daily_breakdown"][0]["estimated_labour_cost"]==568.0
    assert report["financials"]["estimated_labour_cost"]==(days-1)*568.0
    assert report["daily_breakdown"][0]["staffing"]["roles"][0]["role"]=="Mains/Pass"
    assert report["financials"]["estimated_revenue"]==report["summary"]["forecasted_covers"]*30
    assert "customer_name" not in json.dumps(report)


def test_report_has_no_weather_or_events_content():
    report=generate_management_report("2026-08-11",7,predictor=lambda **kw:forecast(),internal_loader=internal)
    text=json.dumps(report).lower()
    assert "weather" not in text and "event" not in text
    assert set(report["data_sources"])=={"demand","staffing","business_settings"}
