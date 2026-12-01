"use client";

import { useEffect, useState } from "react";
import { API_BASE } from "@/lib/api";
import { formatRolePay } from "@/lib/staff-profile.mjs";


// Display staffing rules and operational role data.
export default function StaffingRulesPage({ embedded = false }) {
  const [staffingRules, setStaffingRules] = useState([]);
  const [staffRoles, setStaffRoles] = useState([]);

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");


  // Load staffing rules and role data from the Flask backend.
  useEffect(() => {
    let ignore = false;

    async function fetchStaffingRules() {
      setLoading(true);
      setErrorMessage("");

      try {
        const response = await fetch(
          `${API_BASE}/staffing-rules/`,
          {
            method: "GET",
            cache: "no-store",
          }
        );

        const result = await response.json().catch(() => null);

        if (!response.ok) {
          throw new Error(
            result?.message || "Failed to fetch staffing rules."
          );
        }

        if (!result?.success) {
          throw new Error(
            result?.message || "Failed to fetch staffing rules."
          );
        }

        if (ignore) return;

        setStaffingRules(result?.data?.staffing_rules || []);
        setStaffRoles(result?.data?.staff_roles || []);
      } catch (error) {
        console.error("Failed to fetch staffing rules:", error);

        if (!ignore) {
          setErrorMessage(
            error.message || "Failed to fetch staffing rules."
          );
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }

    fetchStaffingRules();

    return () => {
      ignore = true;
    };
  }, []);


  const Heading = embedded ? "h2" : "h1";
  const header = (
    <header className="rfs-forecast-header">
      <div>
        {!embedded && <p className="rfs-forecast-kicker">Planning / Staffing rules</p>}
        <Heading>Staffing Rules by Department</Heading>
        <p>
          Staff requirements are based on the restaurant&apos;s minimum and
          maximum seating capacity and the expected reservation-demand level.
        </p>
      </div>
    </header>
  );

  if (loading) {
    return (
      <div className="rfs-forecast-page">
        {header}
        <section className="dashboard-panel rfs-forecast-state" role="status">Loading staffing rules...</section>
      </div>
    );
  }

  return (
    <div className="rfs-forecast-page">
      {header}

      {errorMessage ? (
        <section className="dashboard-panel rfs-forecast-state" role="alert">
          <h2>Staffing rules unavailable</h2>
          <p>{errorMessage}</p>
        </section>
      ) : (
        <>
          <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-rules-title">
            <div className="rfs-forecast-details-heading"><div><h2 id="rfs-rules-title">Demand-level rules</h2></div></div>
            <div className="booking-table-wrapper">
              <table className="booking-table rfs-forecast-table">
                <caption className="sr-only">Staffing rules by demand level</caption>
                <thead>
                  <tr>
                    <th scope="col">Demand Level</th>
                    <th scope="col">Min Covers</th>
                    <th scope="col">Max Covers</th>
                    <th scope="col">Total Staff</th>
                    <th scope="col">Front of House</th>
                    <th scope="col">Kitchen</th>
                    <th scope="col">Bar</th>
                    <th scope="col">Supervisor</th>
                  </tr>
                </thead>

                <tbody>
                  {staffingRules.length > 0 ? (
                    staffingRules.map((rule) => (
                      <tr key={rule.id}>
                        <td>{rule.demand_level}</td>
                        <td>{rule.min_covers}</td>
                        <td>{rule.max_covers}</td>
                        <td>{rule.total_staff}</td>
                        <td>{rule.front_of_house}</td>
                        <td>{rule.kitchen}</td>
                        <td>{rule.bar}</td>
                        <td>{rule.supervisor}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="8">No staffing-rule data found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="dashboard-panel rfs-forecast-details" aria-labelledby="rfs-roles-title">
            <div className="rfs-forecast-details-heading"><div><h2 id="rfs-roles-title">Operational Role Data</h2></div></div>
            <div className="booking-table-wrapper">
              <table className="booking-table rfs-forecast-table">
                <caption className="sr-only">Operational roles, rates and shift hours</caption>
                <thead>
                  <tr>
                    <th scope="col">Role Name</th>
                    <th scope="col">Department</th>
                    <th scope="col">Pay</th>
                    <th scope="col">Standard Shift Hours</th>
                  </tr>
                </thead>

                <tbody>
                  {staffRoles.length > 0 ? (
                    staffRoles.map((role) => (
                      <tr key={role.id}>
                        <td>{role.role_name}</td>
                        <td>{role.department}</td>
                        <td>{formatRolePay(role)}</td>
                        <td>{Number(role.standard_shift_hours).toFixed(2)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="4">No staff-role data found.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
