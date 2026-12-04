"""Authoritative application roles and permissions."""

ROLE_MANAGER="manager"; ROLE_SUPERVISOR="supervisor"; ROLE_STAFF="staff"
APPLICATION_ROLES=(ROLE_MANAGER,ROLE_SUPERVISOR,ROLE_STAFF)
STATUS_INVITED="invited"; STATUS_ACTIVE="active"; STATUS_SUSPENDED="suspended"; STATUS_INACTIVE="inactive"
ACCOUNT_STATUSES=(STATUS_INVITED,STATUS_ACTIVE,STATUS_SUSPENDED,STATUS_INACTIVE)
VIEW_DASHBOARD="view_dashboard"; MANAGE_BOOKINGS="manage_bookings"; VIEW_FORECASTS="view_forecasts"; VIEW_REPORTS="view_reports"
MANAGE_STAFFING_RULES="manage_staffing_rules"; MANAGE_STAFF_ACCOUNTS="manage_staff_accounts"; VIEW_OWN_PROFILE="view_own_profile"
MANAGE_DEMAND="manage_demand"
# #81: personal/employment data and staff documents are Management-only.
VIEW_STAFF_SENSITIVE_DATA="view_staff_sensitive_data"; MANAGE_STAFF_DOCUMENTS="manage_staff_documents"
# #84: every role sees its own documents and payslips; other people's pay and the all-staff shift overview are Management-only.
VIEW_OWN_DOCUMENTS="view_own_documents"; VIEW_OWN_PAYSLIPS="view_own_payslips"
VIEW_STAFF_PAYSLIPS="view_staff_payslips"; VIEW_STAFF_SHIFTS="view_staff_shifts"
# #85: every role reads its own shifts and hours (own-data chatbot intent).
VIEW_OWN_SHIFTS="view_own_shifts"
# #88: every role requests its own holiday; only Management decides requests.
REQUEST_HOLIDAY="request_holiday"; DECIDE_HOLIDAY_REQUESTS="decide_holiday_requests"
ROLE_PERMISSIONS={
    ROLE_MANAGER:{VIEW_DASHBOARD,MANAGE_BOOKINGS,VIEW_FORECASTS,VIEW_REPORTS,MANAGE_STAFFING_RULES,MANAGE_STAFF_ACCOUNTS,VIEW_OWN_PROFILE,MANAGE_DEMAND,
                  VIEW_STAFF_SENSITIVE_DATA,MANAGE_STAFF_DOCUMENTS,VIEW_OWN_DOCUMENTS,VIEW_OWN_PAYSLIPS,VIEW_STAFF_PAYSLIPS,VIEW_STAFF_SHIFTS,VIEW_OWN_SHIFTS,REQUEST_HOLIDAY,DECIDE_HOLIDAY_REQUESTS},
    ROLE_SUPERVISOR:{VIEW_DASHBOARD,MANAGE_BOOKINGS,VIEW_FORECASTS,VIEW_REPORTS,VIEW_OWN_PROFILE,VIEW_OWN_DOCUMENTS,VIEW_OWN_PAYSLIPS,VIEW_OWN_SHIFTS,REQUEST_HOLIDAY},
    ROLE_STAFF:{VIEW_OWN_PROFILE,VIEW_OWN_DOCUMENTS,VIEW_OWN_PAYSLIPS,VIEW_OWN_SHIFTS,REQUEST_HOLIDAY},
}
def normalize_role(value):
    value=str(value or "").strip().lower()
    if value not in APPLICATION_ROLES: raise ValueError("Unsupported application role.")
    return value
def normalize_status(value):
    value=str(value or "").strip().lower()
    if value not in ACCOUNT_STATUSES: raise ValueError("Unsupported account status.")
    return value
def permissions_for_role(role): return sorted(ROLE_PERMISSIONS.get(str(role or "").lower(),set()))
def has_role(user,*roles): return bool(user) and user.get("role") in roles
def has_permission(user,permission): return permission in ROLE_PERMISSIONS.get((user or {}).get("role"),set())


# ---------------------------------------------------------------------------
# #81 staff organisation: system access is derived from the job role.
# The database (staff_roles.access_level, P1) is the runtime source; this
# catalogue mirrors it so services can fail closed on drift.
# ---------------------------------------------------------------------------
BRANCH_FRONT_OF_HOUSE="Front of house"; BRANCH_KITCHEN="Kitchen"; BRANCH_MANAGEMENT="Management"
AREA_BAR="Bar"; AREA_RESTAURANT="Restaurant"

# (role_name, branch, area, access_level) for the 15 #81 job roles.
JOB_ROLE_CATALOGUE=(
    ("Bartender",BRANCH_FRONT_OF_HOUSE,AREA_BAR,ROLE_STAFF),
    ("Bar Commis",BRANCH_FRONT_OF_HOUSE,AREA_BAR,ROLE_STAFF),
    ("Supervisor",BRANCH_FRONT_OF_HOUSE,AREA_RESTAURANT,ROLE_SUPERVISOR),
    ("Waiter",BRANCH_FRONT_OF_HOUSE,AREA_RESTAURANT,ROLE_STAFF),
    ("Commis",BRANCH_FRONT_OF_HOUSE,AREA_RESTAURANT,ROLE_STAFF),
    ("Starters",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Pizza",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Dessert",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Kitchen Porter",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Pasta",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Mains/Pass",BRANCH_KITCHEN,None,ROLE_STAFF),
    ("Owner",BRANCH_MANAGEMENT,None,ROLE_MANAGER),
    ("Restaurant Manager",BRANCH_MANAGEMENT,None,ROLE_MANAGER),
    ("Bar Manager",BRANCH_MANAGEMENT,None,ROLE_MANAGER),
    ("Head Chef",BRANCH_MANAGEMENT,None,ROLE_MANAGER),
)
JOB_ROLE_ACCESS={name:access for name,_branch,_area,access in JOB_ROLE_CATALOGUE}
JOB_ROLE_BRANCH={name:branch for name,branch,_area,_access in JOB_ROLE_CATALOGUE}
# Legacy row names kept until the P6 contract rename ("Chef" becomes Mains/Pass).
LEGACY_JOB_ROLE_ALIASES={"Chef":"Mains/Pass"}


class RoleAssignmentError(RuntimeError):
    """A role assignment would break an access rule. Messages are fixed and safe."""


class RoleAssignmentForbidden(RoleAssignmentError):
    """The actor may not assign or remove job roles."""


def _canonical_job_role(role_name):
    name=str(role_name or "").strip()
    return LEGACY_JOB_ROLE_ALIASES.get(name,name)


def access_level_for_job_role(job_role):
    """Return the system access level for a job role, failing closed.

    ``job_role`` is a role name or a staff_roles mapping with ``role_name``,
    ``branch`` and ``access_level``. A database row must agree with the
    catalogue, and the Management branch is the only one holding manager
    access, so a mislabelled row can never grant Management permissions.
    """
    if isinstance(job_role,dict):
        name=_canonical_job_role(job_role.get("role_name"))
        expected=JOB_ROLE_ACCESS.get(name)
        stored=str(job_role.get("access_level") or "").strip().lower()
        branch=job_role.get("branch")
        if expected is None or stored!=expected:
            raise ValueError("Unsupported or inconsistent job role.")
        if branch is not None and branch!=JOB_ROLE_BRANCH[name]:
            raise ValueError("Unsupported or inconsistent job role.")
        return expected
    expected=JOB_ROLE_ACCESS.get(_canonical_job_role(job_role))
    if expected is None: raise ValueError("Unsupported or inconsistent job role.")
    return expected


def permissions_for_job_role(job_role):
    """Permissions granted by a job role (derived through its access level)."""
    return permissions_for_role(access_level_for_job_role(job_role))


def authorize_role_assignment(actor,*,target_current_access,target_status,new_job_role,active_manager_count):
    """Check a job-role change before it is written; returns the new access level.

    PM Q2 (30 November 2026): any Management user may grant or remove any role,
    Owner included. Non-Management actors cannot assign roles at all, so no one
    can raise their own or anyone else's access. The last-active-manager guard
    still applies when the change would remove manager access.

    The target's access level and status are compared case-insensitively.
    An unknown access level or status, or a manager count that is not a whole
    number, fails closed instead of skipping the guard. A missing count is
    treated as zero, so the guard applies.
    """
    if not has_permission(actor,MANAGE_STAFF_ACCOUNTS):
        raise RoleAssignmentForbidden("You do not have permission to change job roles.")
    new_access=access_level_for_job_role(new_job_role)
    unchecked="The account's current access could not be checked."
    try:
        current_access=normalize_role(target_current_access)
        status=normalize_status(target_status)
    except ValueError:
        raise RoleAssignmentError(unchecked) from None
    if active_manager_count is None:
        manager_count=0
    elif isinstance(active_manager_count,int) and not isinstance(active_manager_count,bool):
        manager_count=active_manager_count
    elif isinstance(active_manager_count,str) and active_manager_count.strip().isdecimal():
        manager_count=int(active_manager_count.strip())
    else:
        raise RoleAssignmentError(unchecked)
    if (current_access==ROLE_MANAGER and status==STATUS_ACTIVE
            and new_access!=ROLE_MANAGER and manager_count<=1):
        raise RoleAssignmentError("The last active manager cannot be demoted.")
    return new_access
