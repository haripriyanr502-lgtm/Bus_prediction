"""Database query and CRUD operations for users, buses, crowd/arrival history, and uploads."""

from datetime import datetime
from typing import Any, Dict, List, Optional

import pandas as pd

from database import DBConnection
from utils.helpers import classify_crowd, format_date_display, format_time_12h
from utils.validators import compute_delay_minutes


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


# ---------------------------------------------------------------------------
# USERS
# ---------------------------------------------------------------------------

def create_user(db: DBConnection, name: str, email: str, password_hash: str, role: str) -> int:
    """Insert a new user and return its primary key."""
    cur = db.execute(
        """
        INSERT INTO users (name, email, password_hash, role, created_at)
        VALUES (%s, %s, %s, %s, %s)
        RETURNING id
        """,
        (name, email.lower(), password_hash, role, _now_str()),
    )
    row = cur.fetchone()
    db.commit()
    return int(row["id"])


def get_user_by_email(db: DBConnection, email: str) -> Optional[Dict[str, Any]]:
    """Fetch a user row by email."""
    return db.execute("SELECT * FROM users WHERE email = %s", (email.lower(),)).fetchone()


def get_user_by_id(db: DBConnection, user_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a user row by ID."""
    return db.execute("SELECT * FROM users WHERE id = %s", (user_id,)).fetchone()


def get_all_students(db: DBConnection, search: str = "") -> List[Dict[str, Any]]:
    """Return registered students without exposing password hashes."""
    query = "SELECT id, name, email, role, created_at FROM users WHERE role = 'student'"
    params: List[Any] = []
    if search.strip():
        like = f"%{search.strip()}%"
        query += " AND (name ILIKE %s OR email ILIKE %s)"
        params.extend([like, like])
    query += " ORDER BY created_at DESC, id DESC"
    rows = db.execute(query, params).fetchall()
    return [dict(row) for row in rows]


def count_users_by_role(db: DBConnection, role: str) -> int:
    """Count total users for a given role."""
    row = db.execute("SELECT COUNT(*) AS cnt FROM users WHERE role = %s", (role,)).fetchone()
    return int(row["cnt"])


def admin_exists(db: DBConnection) -> bool:
    """Return True if at least one administrator account exists."""
    return count_users_by_role(db, "admin") > 0


# ---------------------------------------------------------------------------
# BUSES
# ---------------------------------------------------------------------------

def get_all_buses(db: DBConnection, search: str = "") -> List[Dict[str, Any]]:
    """Fetch all buses ordered by bus_number, optionally filtered by search term."""
    query = """
        SELECT b.id, b.bus_number, b.route, b.capacity, b.created_at,
               (SELECT COUNT(*) FROM crowd_history c WHERE c.bus_id = b.id) AS crowd_count,
               (SELECT COUNT(*) FROM arrival_history a WHERE a.bus_id = b.id) AS arrival_count
        FROM buses b
    """
    params: List[Any] = []
    if search.strip():
        like = f"%{search.strip()}%"
        query += " WHERE b.bus_number ILIKE %s OR b.route ILIKE %s"
        params.extend([like, like])
    query += " ORDER BY b.bus_number ASC"
    return [dict(r) for r in db.execute(query, params).fetchall()]


def get_bus_by_id(db: DBConnection, bus_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a bus by ID."""
    return db.execute("SELECT * FROM buses WHERE id = %s", (bus_id,)).fetchone()


def get_bus_by_number(db: DBConnection, bus_number: str) -> Optional[Dict[str, Any]]:
    """Fetch a bus by bus_number."""
    return db.execute(
        "SELECT * FROM buses WHERE bus_number = %s", (bus_number.upper(),)
    ).fetchone()


def create_bus(db: DBConnection, bus_number: str, route: str, capacity: int) -> int:
    """Create a new bus."""
    cur = db.execute(
        """
        INSERT INTO buses (bus_number, route, capacity, created_at)
        VALUES (%s, %s, %s, %s)
        RETURNING id
        """,
        (bus_number.upper(), route, capacity, _now_str()),
    )
    row = cur.fetchone()
    db.commit()
    return int(row["id"])


def update_bus(db: DBConnection, bus_id: int, bus_number: str, route: str, capacity: int) -> None:
    """Update an existing bus."""
    db.execute(
        """
        UPDATE buses
        SET bus_number = %s, route = %s, capacity = %s
        WHERE id = %s
        """,
        (bus_number.upper(), route, capacity, bus_id),
    )
    db.commit()


def delete_bus(db: DBConnection, bus_id: int) -> None:
    """Delete a bus only if no crowd or arrival records reference it."""
    crowd_cnt = db.execute(
        "SELECT COUNT(*) AS cnt FROM crowd_history WHERE bus_id = %s", (bus_id,)
    ).fetchone()["cnt"]
    arrival_cnt = db.execute(
        "SELECT COUNT(*) AS cnt FROM arrival_history WHERE bus_id = %s", (bus_id,)
    ).fetchone()["cnt"]
    if crowd_cnt > 0 or arrival_cnt > 0:
        raise ValueError(
            f"Cannot delete bus because it has {crowd_cnt} crowd record(s) and "
            f"{arrival_cnt} arrival record(s) in historical storage."
        )
    db.execute("DELETE FROM buses WHERE id = %s", (bus_id,))
    db.commit()


def get_or_create_bus_in_tx(
    db: DBConnection, bus_number: str, route: str, capacity: int
) -> int:
    """Get existing bus ID or create a new bus within the active transaction (no auto-commit)."""
    row = get_bus_by_number(db, bus_number)
    if row:
        return int(row["id"])
    cur = db.execute(
        """
        INSERT INTO buses (bus_number, route, capacity, created_at)
        VALUES (%s, %s, %s, %s)
        RETURNING id
        """,
        (bus_number.upper(), route, capacity, _now_str()),
    )
    return int(cur.fetchone()["id"])


def get_distinct_routes(db: DBConnection) -> List[str]:
    """Return sorted distinct bus routes."""
    rows = db.execute("SELECT DISTINCT route FROM buses ORDER BY route ASC").fetchall()
    return [r["route"] for r in rows]


def get_distinct_bus_stops(db: DBConnection) -> List[str]:
    """Return sorted distinct bus stops from arrival history and bus routes."""
    rows = db.execute(
        """
        SELECT DISTINCT bus_stop FROM arrival_history
        UNION
        SELECT DISTINCT route AS bus_stop FROM buses
        ORDER BY bus_stop ASC
        """
    ).fetchall()
    return [r["bus_stop"] for r in rows]


# ---------------------------------------------------------------------------
# CROWD HISTORY
# ---------------------------------------------------------------------------

def _enrich_crowd_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Attach computed percentage, category, and display strings to a crowd row."""
    item = dict(row)
    crowd_info = classify_crowd(item["passenger_count"], item["capacity"])
    item.update(
        {
            "travel_date_display": format_date_display(item["travel_date"]),
            "travel_time_display": format_time_12h(item["travel_time"]),
            "crowd_percentage": crowd_info["percentage"],
            "crowd_category": crowd_info["category"],
            "badge_class": crowd_info["badge_class"],
            "bootstrap_color": crowd_info["bootstrap_color"],
        }
    )
    return item


def get_crowd_records(
    db: DBConnection,
    search: str = "",
    bus_number: str = "",
    route: str = "",
    travel_date: str = "",
) -> List[Dict[str, Any]]:
    """Fetch filtered crowd history records joined with buses."""
    query = """
        SELECT c.id, c.bus_id, b.bus_number, b.route, c.travel_date, c.travel_time,
               c.passenger_count, c.capacity, c.created_at, c.updated_at
        FROM crowd_history c
        JOIN buses b ON c.bus_id = b.id
        WHERE 1 = 1
    """
    params: List[Any] = []
    if search.strip():
        like = f"%{search.strip()}%"
        query += " AND (b.bus_number ILIKE %s OR b.route ILIKE %s OR c.travel_date ILIKE %s)"
        params.extend([like, like, like])
    if bus_number.strip():
        query += " AND b.bus_number = %s"
        params.append(bus_number.strip().upper())
    if route.strip():
        query += " AND b.route = %s"
        params.append(route.strip())
    if travel_date.strip():
        query += " AND c.travel_date = %s"
        params.append(travel_date.strip())

    query += " ORDER BY c.travel_date DESC, c.travel_time DESC, c.id DESC"
    rows = db.execute(query, params).fetchall()
    return [_enrich_crowd_row(r) for r in rows]


def get_crowd_record_by_id(db: DBConnection, record_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a single crowd history record by ID."""
    row = db.execute(
        """
        SELECT c.id, c.bus_id, b.bus_number, b.route, c.travel_date, c.travel_time,
               c.passenger_count, c.capacity, c.created_at, c.updated_at
        FROM crowd_history c
        JOIN buses b ON c.bus_id = b.id
        WHERE c.id = %s
        """,
        (record_id,),
    ).fetchone()
    return _enrich_crowd_row(row) if row else None


def create_crowd_record(
    db: DBConnection,
    bus_id: int,
    travel_date: str,
    travel_time: str,
    passenger_count: int,
    capacity: int,
    commit: bool = True,
) -> int:
    """Insert a crowd history record after checking for duplicates."""
    existing = db.execute(
        """
        SELECT id FROM crowd_history
        WHERE bus_id = %s AND travel_date = %s AND travel_time = %s
        """,
        (bus_id, travel_date, travel_time),
    ).fetchone()
    if existing:
        raise ValueError("Duplicate crowd record already exists for this bus, date, and time.")

    now = _now_str()
    cur = db.execute(
        """
        INSERT INTO crowd_history
            (bus_id, travel_date, travel_time, passenger_count, capacity, created_at, updated_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        RETURNING id
        """,
        (bus_id, travel_date, travel_time, passenger_count, capacity, now, now),
    )
    row = cur.fetchone()
    if commit:
        db.commit()
    return int(row["id"])


def update_crowd_record(
    db: DBConnection,
    record_id: int,
    bus_id: int,
    travel_date: str,
    travel_time: str,
    passenger_count: int,
    capacity: int,
) -> None:
    """Update an existing crowd record while preventing duplicate collisions."""
    duplicate = db.execute(
        """
        SELECT id FROM crowd_history
        WHERE bus_id = %s AND travel_date = %s AND travel_time = %s AND id != %s
        """,
        (bus_id, travel_date, travel_time, record_id),
    ).fetchone()
    if duplicate:
        raise ValueError("Another crowd record already exists for this bus, date, and time.")

    db.execute(
        """
        UPDATE crowd_history
        SET bus_id = %s, travel_date = %s, travel_time = %s,
            passenger_count = %s, capacity = %s, updated_at = %s
        WHERE id = %s
        """,
        (bus_id, travel_date, travel_time, passenger_count, capacity, _now_str(), record_id),
    )
    db.commit()


def delete_crowd_record(db: DBConnection, record_id: int) -> None:
    """Delete an individual crowd history record."""
    db.execute("DELETE FROM crowd_history WHERE id = %s", (record_id,))
    db.commit()


def get_crowd_dataframe(db: DBConnection) -> pd.DataFrame:
    """Load all crowd history rows into a Pandas DataFrame for ML and charts."""
    rows = db.execute(
        """
        SELECT c.id, c.bus_id, b.bus_number, b.route, c.travel_date, c.travel_time,
               c.passenger_count, c.capacity
        FROM crowd_history c
        JOIN buses b ON c.bus_id = b.id
        ORDER BY c.travel_date ASC, c.travel_time ASC
        """
    ).fetchall()
    if not rows:
        return pd.DataFrame(
            columns=[
                "id", "bus_id", "bus_number", "route",
                "travel_date", "travel_time", "passenger_count", "capacity",
            ]
        )
    return pd.DataFrame([dict(r) for r in rows])


# ---------------------------------------------------------------------------
# ARRIVAL HISTORY
# ---------------------------------------------------------------------------

def _enrich_arrival_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Attach computed delay in minutes, status, and display strings to an arrival row."""
    item = dict(row)
    delay_min = compute_delay_minutes(item["scheduled_time"], item["actual_arrival_time"])
    if delay_min > 2:
        status = "DELAYED"
        status_class = "status-delayed"
    elif delay_min < 0:
        status = "EARLY"
        status_class = "status-ontime"
    else:
        status = "ON TIME"
        status_class = "status-ontime"

    item.update(
        {
            "travel_date_display": format_date_display(item["travel_date"]),
            "scheduled_time_display": format_time_12h(item["scheduled_time"]),
            "actual_arrival_display": format_time_12h(item["actual_arrival_time"]),
            "delay_minutes": delay_min,
            "punctuality_status": status,
            "status_class": status_class,
        }
    )
    return item


def get_arrival_records(
    db: DBConnection,
    search: str = "",
    bus_number: str = "",
    bus_stop: str = "",
    travel_date: str = "",
) -> List[Dict[str, Any]]:
    """Fetch filtered arrival history records joined with buses."""
    query = """
        SELECT a.id, a.bus_id, b.bus_number, b.route, a.travel_date, a.bus_stop,
               a.scheduled_time, a.actual_arrival_time, a.created_at, a.updated_at
        FROM arrival_history a
        JOIN buses b ON a.bus_id = b.id
        WHERE 1 = 1
    """
    params: List[Any] = []
    if search.strip():
        like = f"%{search.strip()}%"
        query += " AND (b.bus_number ILIKE %s OR b.route ILIKE %s OR a.bus_stop ILIKE %s OR a.travel_date ILIKE %s)"
        params.extend([like, like, like, like])
    if bus_number.strip():
        query += " AND b.bus_number = %s"
        params.append(bus_number.strip().upper())
    if bus_stop.strip():
        query += " AND a.bus_stop = %s"
        params.append(bus_stop.strip())
    if travel_date.strip():
        query += " AND a.travel_date = %s"
        params.append(travel_date.strip())

    query += " ORDER BY a.travel_date DESC, a.scheduled_time DESC, a.id DESC"
    rows = db.execute(query, params).fetchall()
    return [_enrich_arrival_row(r) for r in rows]


def get_arrival_record_by_id(db: DBConnection, record_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a single arrival history record by ID."""
    row = db.execute(
        """
        SELECT a.id, a.bus_id, b.bus_number, b.route, a.travel_date, a.bus_stop,
               a.scheduled_time, a.actual_arrival_time, a.created_at, a.updated_at
        FROM arrival_history a
        JOIN buses b ON a.bus_id = b.id
        WHERE a.id = %s
        """,
        (record_id,),
    ).fetchone()
    return _enrich_arrival_row(row) if row else None


def create_arrival_record(
    db: DBConnection,
    bus_id: int,
    travel_date: str,
    bus_stop: str,
    scheduled_time: str,
    actual_arrival_time: str,
    commit: bool = True,
) -> int:
    """Insert an arrival history record after checking for duplicates."""
    existing = db.execute(
        """
        SELECT id FROM arrival_history
        WHERE bus_id = %s AND travel_date = %s AND bus_stop = %s AND scheduled_time = %s
        """,
        (bus_id, travel_date, bus_stop, scheduled_time),
    ).fetchone()
    if existing:
        raise ValueError("Duplicate arrival record already exists for this bus, date, stop, and scheduled time.")

    now = _now_str()
    cur = db.execute(
        """
        INSERT INTO arrival_history
            (bus_id, travel_date, bus_stop, scheduled_time, actual_arrival_time, created_at, updated_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        RETURNING id
        """,
        (bus_id, travel_date, bus_stop, scheduled_time, actual_arrival_time, now, now),
    )
    row = cur.fetchone()
    if commit:
        db.commit()
    return int(row["id"])


def update_arrival_record(
    db: DBConnection,
    record_id: int,
    bus_id: int,
    travel_date: str,
    bus_stop: str,
    scheduled_time: str,
    actual_arrival_time: str,
) -> None:
    """Update an existing arrival record while preventing duplicate collisions."""
    duplicate = db.execute(
        """
        SELECT id FROM arrival_history
        WHERE bus_id = %s AND travel_date = %s AND bus_stop = %s AND scheduled_time = %s AND id != %s
        """,
        (bus_id, travel_date, bus_stop, scheduled_time, record_id),
    ).fetchone()
    if duplicate:
        raise ValueError("Another arrival record already exists for this bus, date, stop, and scheduled time.")

    db.execute(
        """
        UPDATE arrival_history
        SET bus_id = %s, travel_date = %s, bus_stop = %s,
            scheduled_time = %s, actual_arrival_time = %s, updated_at = %s
        WHERE id = %s
        """,
        (bus_id, travel_date, bus_stop, scheduled_time, actual_arrival_time, _now_str(), record_id),
    )
    db.commit()


def delete_arrival_record(db: DBConnection, record_id: int) -> None:
    """Delete an individual arrival history record."""
    db.execute("DELETE FROM arrival_history WHERE id = %s", (record_id,))
    db.commit()


def get_arrival_dataframe(db: DBConnection) -> pd.DataFrame:
    """Load all arrival history rows into a Pandas DataFrame for ML and charts."""
    rows = db.execute(
        """
        SELECT a.id, a.bus_id, b.bus_number, b.route, a.travel_date, a.bus_stop,
               a.scheduled_time, a.actual_arrival_time
        FROM arrival_history a
        JOIN buses b ON a.bus_id = b.id
        ORDER BY a.travel_date ASC, a.scheduled_time ASC
        """
    ).fetchall()
    if not rows:
        return pd.DataFrame(
            columns=[
                "id", "bus_id", "bus_number", "route",
                "travel_date", "bus_stop", "scheduled_time", "actual_arrival_time",
            ]
        )
    df = pd.DataFrame([dict(r) for r in rows])
    df["delay_minutes"] = [
        compute_delay_minutes(s, a)
        for s, a in zip(df["scheduled_time"], df["actual_arrival_time"])
    ]
    return df


# ---------------------------------------------------------------------------
# UPLOAD HISTORY & ANALYTICS
# ---------------------------------------------------------------------------

def log_upload(
    db: DBConnection,
    filename: str,
    upload_type: str,
    successful_records: int,
    rejected_records: int,
    admin_id: Optional[int],
) -> int:
    """Record a CSV upload audit entry."""
    cur = db.execute(
        """
        INSERT INTO upload_history
            (filename, upload_type, successful_records, rejected_records, uploaded_at, admin_id)
        VALUES (%s, %s, %s, %s, %s, %s)
        RETURNING id
        """,
        (filename, upload_type, successful_records, rejected_records, _now_str(), admin_id),
    )
    row = cur.fetchone()
    db.commit()
    return int(row["id"])


def get_recent_uploads(db: DBConnection, limit: int = 10) -> List[Dict[str, Any]]:
    """Fetch recent CSV upload audit entries with administrator name."""
    rows = db.execute(
        """
        SELECT u.id, u.filename, u.upload_type, u.successful_records, u.rejected_records,
               u.uploaded_at, COALESCE(usr.name, 'System') AS admin_name
        FROM upload_history u
        LEFT JOIN users usr ON u.admin_id = usr.id
        ORDER BY u.uploaded_at DESC, u.id DESC
        LIMIT %s
        """,
        (limit,),
    ).fetchall()
    return [dict(r) for r in rows]


def get_system_statistics(db: DBConnection) -> Dict[str, Any]:
    """Compute real-time database summary statistics and Chart.js datasets."""
    total_buses = db.execute("SELECT COUNT(*) AS cnt FROM buses").fetchone()["cnt"]
    total_routes = db.execute("SELECT COUNT(DISTINCT route) AS cnt FROM buses").fetchone()["cnt"]
    total_students = count_users_by_role(db, "student")
    total_crowd_records = db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"]
    total_arrival_records = db.execute("SELECT COUNT(*) AS cnt FROM arrival_history").fetchone()["cnt"]
    total_uploads = db.execute("SELECT COUNT(*) AS cnt FROM upload_history").fetchone()["cnt"]

    crowd_records = get_crowd_records(db)
    arrival_records = get_arrival_records(db)

    # Crowd category counts
    category_counts = {"LOW": 0, "MODERATE": 0, "HIGH": 0, "VERY HIGH": 0}
    avg_crowd_pct = 0.0
    if crowd_records:
        for rec in crowd_records:
            category_counts[rec["crowd_category"]] += 1
        avg_crowd_pct = round(
            sum(r["crowd_percentage"] for r in crowd_records) / len(crowd_records), 1
        )

    # Daily crowd trend (chronological)
    daily_map: Dict[str, List[float]] = {}
    for rec in reversed(crowd_records):
        daily_map.setdefault(rec["travel_date_display"], []).append(rec["crowd_percentage"])
    daily_labels = list(daily_map.keys())
    daily_avg_pct = [round(sum(vals) / len(vals), 1) for vals in daily_map.values()]

    # Bus-wise passenger comparison
    bus_map: Dict[str, List[int]] = {}
    for rec in crowd_records:
        bus_map.setdefault(rec["bus_number"], []).append(rec["passenger_count"])
    bus_labels = sorted(bus_map.keys())
    bus_avg_passengers = [round(sum(bus_map[b]) / len(bus_map[b]), 1) for b in bus_labels]

    # Monthly trend
    monthly_map: Dict[str, List[float]] = {}
    for rec in reversed(crowd_records):
        month_key = rec["travel_date"][:7]  # YYYY-MM
        monthly_map.setdefault(month_key, []).append(rec["crowd_percentage"])
    monthly_labels = list(monthly_map.keys())
    monthly_avg_pct = [round(sum(vals) / len(vals), 1) for vals in monthly_map.values()]

    # Arrival delay trend & punctuality
    delay_labels: List[str] = []
    delay_values: List[int] = []
    punctuality_counts = {"ON TIME": 0, "DELAYED": 0, "EARLY": 0}
    avg_delay = 0.0
    if arrival_records:
        for rec in reversed(arrival_records):
            delay_labels.append(f"{rec['bus_number']} ({rec['travel_date_display']})")
            delay_values.append(rec["delay_minutes"])
            punctuality_counts[rec["punctuality_status"]] += 1
        avg_delay = round(
            sum(r["delay_minutes"] for r in arrival_records) / len(arrival_records), 1
        )

    return {
        "total_buses": total_buses,
        "total_routes": total_routes,
        "total_students": total_students,
        "total_crowd_records": total_crowd_records,
        "total_arrival_records": total_arrival_records,
        "total_uploads": total_uploads,
        "avg_crowd_pct": avg_crowd_pct,
        "avg_delay_minutes": avg_delay,
        "charts": {
            "category_labels": list(category_counts.keys()),
            "category_values": list(category_counts.values()),
            "daily_labels": daily_labels,
            "daily_avg_pct": daily_avg_pct,
            "bus_labels": bus_labels,
            "bus_avg_passengers": bus_avg_passengers,
            "monthly_labels": monthly_labels,
            "monthly_avg_pct": monthly_avg_pct,
            "delay_labels": delay_labels,
            "delay_values": delay_values,
            "punctuality_labels": list(punctuality_counts.keys()),
            "punctuality_values": list(punctuality_counts.values()),
        },
    }
