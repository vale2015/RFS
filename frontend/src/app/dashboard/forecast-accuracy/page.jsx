"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import SummaryCard from "@/components/dashboard/summaryCard";
import useSession from "@/hooks/useSession";
import { API_BASE } from "@/lib/api";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";

function dateLabel(value) {
  return value ? value.split("-").reverse().join("/") : "—";
}

function metric(value, suffix = "") {
  return value == null ? "Not enough data" : `${value}${suffix}`;
}

export default function ForecastAccuracyPage() {
  const { user } = useSession();
  const canRecord = hasPermission(user, PERMISSIONS.MANAGE_BOOKINGS);
  const [windowDays, setWindowDays] = useState(90);
  const [dataset, setDataset] = useState("real");
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [covers, setCovers] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_BASE}/staff-cost/accuracy?days=${windowDays}&dataset=${dataset}`, {
        cache: "no-store",
        signal,
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error || "Unable to load forecast accuracy.");
      setReport(body);
      return true;
    } catch (caught) {
      if (caught.name !== "AbortError") {
        setReport(null);
        setError(caught.message);
      }
      return false;
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [windowDays, dataset]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const selected = report?.days.find((day) => day.service_date === selectedDate);
  const correcting = selected?.actual_covers != null;
  const recent = useMemo(() => (report?.days || [])
    .filter((day) => day.actual_covers != null).slice(0, 14).reverse(), [report]);
  const largestError = Math.max(1, ...recent.map((day) => Math.abs(day.error_covers)));

  function chooseDate(value) {
    setSelectedDate(value);
    setCovers("");
    setReason("");
    setNotice("");
  }

  async function saveActual(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    const url = correcting
      ? `${API_BASE}/staff-cost/actuals/${selectedDate}`
      : `${API_BASE}/staff-cost/actuals`;
    const body = correcting
      ? { actual_covers: Number(covers), reason }
      : { service_date: selectedDate, actual_covers: Number(covers) };
    try {
      const response = await fetch(url, {
        method: correcting ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error || "Actual covers could not be saved.");
      const refreshed = await load();
      if (refreshed) {
        setCovers("");
        setReason("");
        setNotice(correcting ? "Correction saved with its reason." : "Actual covers recorded.");
      }
    } catch (caught) {
      setError(caught.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rfs-forecast-page">
      <header className="rfs-forecast-header"><div>
        <p className="rfs-forecast-kicker">Planning / Forecast quality</p>
        <h1>Forecast accuracy</h1>
        <p>
          {dataset === "demo"
            ? "Explore an illustrative forecast-versus-served comparison. All values on this tab are invented for testing."
            : "Compare the first forecast saved before each open service with the covers actually served. Booking totals are shown for context, not counted as actuals."}
        </p>
      </div></header>
      <div className="rfs-forecast-controls rfs-staff-controls">
        <label className="accuracy-window">
          Data <select value={dataset} onChange={(event) => {
            chooseDate("");
            setDataset(event.target.value);
          }}>
            <option value="real">Real records</option>
            <option value="demo">Demo sample</option>
          </select>
        </label>
        <label className="accuracy-window">
          Show the last <select value={windowDays} onChange={(event) => {
            chooseDate("");
            setWindowDays(Number(event.target.value));
          }}>
            <option value={30}>30 days</option>
            <option value={90}>90 days</option>
            <option value={180}>180 days</option>
          </select>
        </label>
      </div>

      {error && <section className="dashboard-panel rfs-forecast-state" role="alert"><h2>Forecast accuracy unavailable</h2><p>{error}</p></section>}
      {notice && <p className="rfs-forecast-note" role="status">{notice}</p>}
      {loading && <section className="dashboard-panel rfs-forecast-state" role="status">Loading forecast accuracy…</section>}

      {report && !loading && <>
        {report.dataset === "demo" && <p className="rfs-forecast-note" role="status">
          Demo sample: forecasts and served-cover figures on this tab are invented for testing.
          They are excluded from real accuracy figures. Changes you make here update the demo sample only.
        </p>}
        <section className="dashboard-summary-grid rfs-forecast-stats" aria-label="Accuracy summary">
          <SummaryCard title="Days with actuals" value={`${report.summary.evaluated_days} of ${report.eligible_days}`} description="Eligible completed services." />
          <SummaryCard title="Mean absolute error" value={metric(report.summary.mean_absolute_error, " covers")} description="Average size of the miss." />
          <SummaryCard title="Mean absolute percentage error" value={metric(report.summary.mean_absolute_percentage_error, "%")} description="Average miss relative to actuals." />
          <SummaryCard title="Mean bias" value={metric(report.summary.mean_bias, " covers")} description="Positive means forecast too high." />
        </section>
        <p className="rfs-forecast-basis">
          Positive bias means the forecast was too high. Days with zero actual covers count toward absolute
          error but not percentage error ({report.summary.zero_actual_days_excluded_from_mape} excluded).
          Future and closed days are excluded. Real records also exclude predictions saved after service began.
        </p>

        {canRecord && report.days.length > 0 && <section className="dashboard-panel rfs-forecast-details accuracy-entry" aria-labelledby="rfs-accuracy-entry-title">
          <div className="rfs-forecast-details-heading"><div>
            <h2 id="rfs-accuracy-entry-title">Record completed-service covers</h2>
            <p>Enter the number actually served. Corrections require a reason and retain the previous value.</p>
          </div></div>
          <form className="rfs-support-form" onSubmit={saveActual}>
            <label>Service date
              <select required value={selectedDate} onChange={(event) => chooseDate(event.target.value)}>
                <option value="">Select a completed service</option>
                {report.days.map((day) => <option key={day.service_date} value={day.service_date}>
                  {dateLabel(day.service_date)} · forecast {day.predicted_covers} · {day.actual_covers == null ? "awaiting actual" : `actual ${day.actual_covers}`}
                </option>)}
              </select>
            </label>
            <label>Actual covers
              <input type="number" min="0" max="100000" step="1" required value={covers} onChange={(event) => setCovers(event.target.value)} />
            </label>
            {correcting && <label>Reason for correction
              <input type="text" minLength="5" maxLength="500" required value={reason} onChange={(event) => setReason(event.target.value)} />
            </label>}
            <button type="submit" disabled={saving || !selectedDate || covers === ""}>
              {saving ? "Saving…" : correcting ? "Save correction" : "Record actual"}
            </button>
          </form>
        </section>}

        {report.days.length === 0 ? <section className="dashboard-panel rfs-forecast-state"><h2>No comparisons yet</h2><p>
          {dataset === "demo"
            ? "No demo sample is available yet."
            : "No eligible completed services yet. Generate a forecast before a future service; once that day has passed, it will appear here. Select Demo sample to explore an illustrative comparison now."}
        </p></section> : <>
          {recent.length > 0 && <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-accuracy-trend-title">
            <div className="rfs-forecast-details-heading"><div><h2 id="rfs-accuracy-trend-title">Recent daily error</h2></div></div>
            <div className="rfs-support-body">
              <div className="accuracy-trend" role="list" aria-label="Absolute forecast error by service date">
                {recent.map((day) => <div className="accuracy-trend-item" role="listitem" key={day.service_date}
                  aria-label={`${dateLabel(day.service_date)}: forecast ${day.predicted_covers}, actual ${day.actual_covers}, error ${day.error_covers}`}>
                  <span className="accuracy-trend-bar" style={{ height: `${Math.max(8, Math.abs(day.error_covers) / largestError * 100)}%` }} />
                  <small>{dateLabel(day.service_date)}</small>
                </div>)}
              </div>
            </div>
          </section>}
          <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-accuracy-daily-title">
            <div className="rfs-forecast-details-heading"><div><h2 id="rfs-accuracy-daily-title">Daily comparisons</h2></div></div>
            <div className="booking-table-wrapper"><table className="booking-table rfs-forecast-table"><caption className="sr-only">Forecast and served covers by service date</caption><thead><tr>
              <th scope="col">Service date</th><th scope="col">Original run</th><th scope="col">Lead</th>
              <th scope="col">Forecast</th><th scope="col">Booked</th><th scope="col">Served actual</th><th scope="col">Error</th>
            </tr></thead><tbody>{report.days.map((day) => <tr key={day.service_date}>
              <td>{dateLabel(day.service_date)} · {day.weekday}</td><td>#{day.run_id}</td>
              <td>{day.lead_days} days</td><td>{day.predicted_covers}</td>
              <td>{day.booked_covers ?? "—"}</td><td>{day.actual_covers ?? "Awaiting entry"}</td>
              <td>{day.error_covers ?? "—"}</td>
            </tr>)}</tbody></table></div>
          </section>
          <div className="accuracy-segments">
            <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-accuracy-weekday-title">
              <div className="rfs-forecast-details-heading"><div><h2 id="rfs-accuracy-weekday-title">By weekday</h2></div></div>
              <div className="booking-table-wrapper"><table className="booking-table rfs-forecast-table rfs-support-table"><caption className="sr-only">Accuracy by weekday</caption><thead><tr><th scope="col">Day</th><th scope="col">Samples</th><th scope="col">MAE</th><th scope="col">MAPE</th></tr></thead>
                <tbody>{report.by_weekday.map((group) => <tr key={group.weekday}><td>{group.weekday}</td>
                  <td>{group.evaluated_days}</td><td>{metric(group.mean_absolute_error)}</td>
                  <td>{metric(group.mean_absolute_percentage_error, "%")}</td></tr>)}</tbody></table></div>
            </section>
            <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-accuracy-lead-title">
              <div className="rfs-forecast-details-heading"><div><h2 id="rfs-accuracy-lead-title">By forecast lead</h2></div></div>
              <div className="booking-table-wrapper"><table className="booking-table rfs-forecast-table rfs-support-table"><caption className="sr-only">Accuracy by forecast lead time</caption><thead><tr><th scope="col">Days ahead</th><th scope="col">Samples</th><th scope="col">MAE</th><th scope="col">MAPE</th></tr></thead>
                <tbody>{report.by_lead_days.map((group) => <tr key={group.lead_days}><td>{group.lead_days}</td>
                  <td>{group.evaluated_days}</td><td>{metric(group.mean_absolute_error)}</td>
                  <td>{metric(group.mean_absolute_percentage_error, "%")}</td></tr>)}</tbody></table></div>
            </section>
          </div>
        </>}
      </>}
    </div>
  );
}
