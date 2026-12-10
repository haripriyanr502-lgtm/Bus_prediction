"""SQLite database initialization, connection management, and sample data seeding."""

from contextlib import contextmanager
from datetime import datetime
import os
from pathlib import Path
import sqlite3
from typing import Iterator

from flask import current_app, g


# Exact sample data specified for first-time initialization
INITIAL_BUSES = [
    ("BUS01", "City Center", 50),
    ("BUS02", "Railway Station", 50),
    ("BUS03", "Market Road", 50),
]

INITIAL_CROWD_HISTORY = [
    # (travel_date YYYY-MM-DD, bus_number, travel_time HH:MM, passenger_count, capacity)
    ("2026-12-01", "BUS01", "08:00", 35, 50),
    ("2026-12-01", "BUS02", "08:15", 22, 50),
    ("2026-12-02", "BUS01", "08:00", 45, 50),
    ("2026-12-02", "BUS02", "08:15", 28, 50),
    ("2026-12-03", "BUS01", "08:00", 18, 50),
    ("2026-12-03", "BUS03", "08:30", 42, 50),
    ("2026-12-04", "BUS01", "08:00", 48, 50),
    ("2026-12-04", "BUS02", "08:15", 15, 50),
    ("2026-12-05", "BUS03", "08:30", 30, 50),
    ("2026-12-05", "BUS01", "08:00", 38, 50),
]

INITIAL_ARRIVAL_HISTORY = [
    # (travel_date YYYY-MM-DD, bus_number, bus_stop, scheduled_time HH:MM, actual_arrival_time HH:MM)
    ("2026-12-01", "BUS01", "Main Gate", "08:00", "08:05"),
    ("2026-12-01", "BUS02", "Railway Station", "08:15", "08:12"),
    ("2026-12-02", "BUS01", "Main Gate", "08:00", "08:10"),
    ("2026-12-02", "BUS02", "Railway Station", "08:15", "08:20"),
    ("2026-12-03", "BUS03", "Market Road", "08:30", "08:32"),
    ("2026-12-03", "BUS01", "Main Gate", "08:00", "08:00"),
    ("2026-12-04", "BUS02", "Railway Station", "08:15", "08:18"),
    ("2026-12-04", "BUS03", "Market Road", "08:30", "08:40"),
    ("2026-12-05", "BUS01", "Main Gate", "08:00", "08:03"),
    ("2026-12-05", "BUS02", "Railway Station", "08:15", "08:15"),
]

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS app_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('student', 'admin')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS buses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bus_number TEXT NOT NULL UNIQUE,
    route TEXT NOT NULL,
    capacity INTEGER NOT NULL CHECK(capacity > 0),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crowd_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bus_id INTEGER NOT NULL,
    travel_date TEXT NOT NULL,
    travel_time TEXT NOT NULL,
    passenger_count INTEGER NOT NULL CHECK(passenger_count >= 0),
    capacity INTEGER NOT NULL CHECK(capacity > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE RESTRICT,
    UNIQUE(bus_id, travel_date, travel_time)
);

CREATE TABLE IF NOT EXISTS arrival_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bus_id INTEGER NOT NULL,
    travel_date TEXT NOT NULL,
    bus_stop TEXT NOT NULL,
    scheduled_time TEXT NOT NULL,
    actual_arrival_time TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (bus_id) REFERENCES buses(id) ON DELETE RESTRICT,
    UNIQUE(bus_id, travel_date, bus_stop, scheduled_time)
);

CREATE TABLE IF NOT EXISTS upload_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    upload_type TEXT NOT NULL CHECK(upload_type IN ('crowd', 'arrival')),
    successful_records INTEGER NOT NULL DEFAULT 0,
    rejected_records INTEGER NOT NULL DEFAULT 0,
    uploaded_at TEXT NOT NULL,
    admin_id INTEGER,
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_crowd_bus_date ON crowd_history(bus_id, travel_date);
CREATE INDEX IF NOT EXISTS idx_crowd_date ON crowd_history(travel_date);
CREATE INDEX IF NOT EXISTS idx_arrival_bus_date ON arrival_history(bus_id, travel_date);
CREATE INDEX IF NOT EXISTS idx_arrival_stop ON arrival_history(bus_stop);
CREATE INDEX IF NOT EXISTS idx_upload_time ON upload_history(uploaded_at);
"""


def _connect(db_path: str) -> sqlite3.Connection:
    """Create a configured SQLite connection with foreign keys enabled."""
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, detect_types=sqlite3.PARSE_DECLTYPES)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def get_db() -> sqlite3.Connection:
    """Return the request-scoped database connection inside Flask context."""
    if "db" not in g:
        g.db = _connect(current_app.config["DATABASE_PATH"])
    return g.db


def close_db(e=None) -> None:
    """Close the request-scoped database connection if open."""
    db = g.pop("db", None)
    if db is not None:
        db.close()


@contextmanager
def standalone_db(db_path: str) -> Iterator[sqlite3.Connection]:
    """Context manager for CLI commands or background scripts outside Flask requests."""
    conn = _connect(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: str) -> None:
    """Initialize schema and seed sample transportation data once."""
    now_iso = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with standalone_db(db_path) as conn:
        conn.executescript(SCHEMA_SQL)

        seeded = conn.execute(
            "SELECT value FROM app_metadata WHERE key = 'sample_data_seeded'"
        ).fetchone()
        if seeded and seeded["value"] == "1":
            return

        # Seed buses safely
        bus_id_map = {}
        for bus_number, route, capacity in INITIAL_BUSES:
            conn.execute(
                """
                INSERT OR IGNORE INTO buses (bus_number, route, capacity, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (bus_number, route, capacity, now_iso),
            )
            row = conn.execute(
                "SELECT id FROM buses WHERE bus_number = ?", (bus_number,)
            ).fetchone()
            bus_id_map[bus_number] = row["id"]

        # Seed sample crowd history
        for travel_date, bus_number, travel_time, passenger_count, capacity in INITIAL_CROWD_HISTORY:
            conn.execute(
                """
                INSERT OR IGNORE INTO crowd_history
                    (bus_id, travel_date, travel_time, passenger_count, capacity, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (bus_id_map[bus_number], travel_date, travel_time, passenger_count, capacity, now_iso, now_iso),
            )

        # Seed sample arrival history
        for travel_date, bus_number, bus_stop, scheduled_time, actual_time in INITIAL_ARRIVAL_HISTORY:
            conn.execute(
                """
                INSERT OR IGNORE INTO arrival_history
                    (bus_id, travel_date, bus_stop, scheduled_time, actual_arrival_time, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (bus_id_map[bus_number], travel_date, bus_stop, scheduled_time, actual_time, now_iso, now_iso),
            )

        conn.execute(
            "INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('sample_data_seeded', '1')"
        )


def init_app(app) -> None:
    """Register database teardown and initialize database on app startup."""
    app.teardown_appcontext(close_db)
    init_db(app.config["DATABASE_PATH"])
