"""Side-effect-free staffing and labour calculation."""

ROLE_MAP = {
    "kitchen_staff": ("Kitchen", "Chef"),
    "floor_staff": ("Floor", "Waiter"),
    "bar_staff": ("Bar", "Bartender"),
    "supervisor_staff": ("Management", "Supervisor"),
}


# Fixed-salary (Management) roles are costed per hour as annual_salary divided
# by 52 weeks x 40 hours = 2,080 paid hours, rounded to pence. Assumption for
# staffing forecasts only (no employer on-costs or overtime); the PM may change it.
FIXED_SALARY_HOURS_PER_YEAR = 52 * 40


def effective_hourly_rate(role):
    """Hourly cost of a staff_roles row, or ``None`` when it cannot be costed."""
    if str(role.get("pay_type") or "hourly").lower() == "fixed":
        salary = role.get("annual_salary")
        if salary is None or float(salary) <= 0:
            return None
        return round(float(salary) / FIXED_SALARY_HOURS_PER_YEAR, 2)
    rate = role.get("hourly_rate")
    return None if rate is None else float(rate)


def find_costing_role(role_lookup, costing_key):
    """Find the role that prices a staffing-rule column.

    Looks up ``costing_key`` first (#81, unaffected by role renames). For one
    release it falls back to the legacy name and department, so a database
    whose rows have no costing_key yet is still costed; remove the fallback
    once every environment carries the P1 migration.
    """
    for role in role_lookup.values():
        if role.get("costing_key") == costing_key:
            return role
    department, role_name = ROLE_MAP[costing_key]
    return role_lookup.get((role_name, department))


def calculate_staffing(forecast_rows, staffing_rules, staff_roles):
    role_lookup = staff_roles if isinstance(staff_roles, dict) else {
        (row["role_name"], row["department"]): row for row in staff_roles
    }
    results = []
    for day in forecast_rows:
        covers = int(day.get("predicted_total_covers", 0) or 0)
        result = {"date": day["date"], "predicted_covers": covers,
                  "roles": [], "total_staff_assignments": 0,
                  "estimated_labour_cost": 0.0, "warnings": []}
        if day.get("closed"):
            results.append(result); continue
        rule = next((r for r in staffing_rules
                     if int(r.get("min_covers", 0) or 0) <= covers <= int(r.get("max_covers", 0) or 0)), None)
        if not rule:
            result["warnings"].append({"code": "STAFFING_RULE_MISSING", "message": "No staffing rule is available for this demand level."})
            results.append(result); continue
        for key, (department, role_name) in ROLE_MAP.items():
            required = int(rule.get(key, 0) or 0)
            if required <= 0:
                continue
            role = find_costing_role(role_lookup, key)
            rate = effective_hourly_rate(role) if role else None
            if not role or rate is None or role.get("standard_shift_hours") is None:
                result["warnings"].append({"code": "STAFF_ROLE_COST_MISSING", "message": f"Cost details are unavailable for {role_name}."})
                continue
            hours = float(role["standard_shift_hours"])
            cost = round(required * rate * hours, 2)
            result["roles"].append({"role": role.get("role_name", role_name), "department": role.get("department", department),
                "required_staff": required, "hourly_cost": rate,
                "estimated_hours": hours, "estimated_cost": cost})
            result["total_staff_assignments"] += required
            result["estimated_labour_cost"] += cost
        result["estimated_labour_cost"] = round(result["estimated_labour_cost"], 2)
        results.append(result)
    return results
