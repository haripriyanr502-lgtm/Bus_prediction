"""Safe, repeatable SQLite-to-Supabase PostgreSQL data migration script.

Transfers existing records from local SQLite (database/database.db) into
Supabase PostgreSQL (DATABASE_URL from .env) in foreign-key dependency order:
  1. users
  2. buses
  3. crowd_history
  4. arrival_history
  5. upload_history
  6. app_metadata

Does not delete or modify the local SQLite database and never drops tables.
"""

import os
import sqlite3
import sys
from typing import Dict, Tuple

from config import Config
from database import ensure_schema, standalone_db

IDENTITY_TABLES = [
    "users",
    "buses",
    "crowd_history",
    "arrival_history",
    "upload_history",
]


def _read_sqlite_rows(sqlite_conn: sqlite3.Connection, table: str):
    return sqlite_conn.execute(f"SELECT * FROM {table} ORDER BY 1 ASC").fetchall()


def migrate_sqlite_to_postgres(sqlite_path: str, database_url: str) -> Dict[str, Tuple[int, int, int]]:
    """
    Copy all tables from SQLite to PostgreSQL inside one rollback-safe transaction.
    Returns {table_name: (source_count, inserted_count, target_count)}.
    """
    if not database_url:
        raise ValueError("DATABASE_URL is not configured. Set it in .env before migrating.")
    if not os.path.exists(sqlite_path):
        raise FileNotFoundError(f"Source SQLite database not found: {sqlite_path}")

    sqlite_conn = sqlite3.connect(sqlite_path)
    sqlite_conn.row_factory = sqlite3.Row
    results: Dict[str, Tuple[int, int, int]] = {}

    try:
        with standalone_db(database_url=database_url) as pg_conn:
            # Ensure target schema exists without dropping existing tables
            ensure_schema(pg_conn)

            # 1. users
            users = _read_sqlite_rows(sqlite_conn, "users")
            inserted_users = 0
            for r in users:
                cur = pg_conn.execute(
                    """
                    INSERT INTO users (id, name, email, password_hash, role, created_at)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING
                    """,
                    (r["id"], r["name"], r["email"], r["password_hash"], r["role"], r["created_at"]),
                )
                inserted_users += cur.rowcount or 0

            # 2. buses
            buses = _read_sqlite_rows(sqlite_conn, "buses")
            inserted_buses = 0
            for r in buses:
                cur = pg_conn.execute(
                    """
                    INSERT INTO buses (id, bus_number, route, capacity, created_at)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING
                    """,
                    (r["id"], r["bus_number"], r["route"], r["capacity"], r["created_at"]),
                )
                inserted_buses += cur.rowcount or 0

            # 3. crowd_history
            crowds = _read_sqlite_rows(sqlite_conn, "crowd_history")
            inserted_crowds = 0
            for r in crowds:
                cur = pg_conn.execute(
                    """
                    INSERT INTO crowd_history
                        (id, bus_id, travel_date, travel_time, passenger_count, capacity, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING
                    """,
                    (
                        r["id"], r["bus_id"], r["travel_date"], r["travel_time"],
                        r["passenger_count"], r["capacity"], r["created_at"], r["updated_at"],
                    ),
                )
                inserted_crowds += cur.rowcount or 0

            # 4. arrival_history
            arrivals = _read_sqlite_rows(sqlite_conn, "arrival_history")
            inserted_arrivals = 0
            for r in arrivals:
                cur = pg_conn.execute(
                    """
                    INSERT INTO arrival_history
                        (id, bus_id, travel_date, bus_stop, scheduled_time, actual_arrival_time, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING
                    """,
                    (
                        r["id"], r["bus_id"], r["travel_date"], r["bus_stop"],
                        r["scheduled_time"], r["actual_arrival_time"], r["created_at"], r["updated_at"],
                    ),
                )
                inserted_arrivals += cur.rowcount or 0

            # 5. upload_history
            uploads = _read_sqlite_rows(sqlite_conn, "upload_history")
            inserted_uploads = 0
            for r in uploads:
                cur = pg_conn.execute(
                    """
                    INSERT INTO upload_history
                        (id, filename, upload_type, successful_records, rejected_records, uploaded_at, admin_id)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT DO NOTHING
                    """,
                    (
                        r["id"], r["filename"], r["upload_type"],
                        r["successful_records"], r["rejected_records"],
                        r["uploaded_at"], r["admin_id"],
                    ),
                )
                inserted_uploads += cur.rowcount or 0

            # 6. app_metadata
            metadata = _read_sqlite_rows(sqlite_conn, "app_metadata")
            inserted_meta = 0
            for r in metadata:
                cur = pg_conn.execute(
                    """
                    INSERT INTO app_metadata (key, value)
                    VALUES (%s, %s)
                    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
                    """,
                    (r["key"], r["value"]),
                )
                inserted_meta += cur.rowcount or 0

            # Reset PostgreSQL identity sequences after importing explicit IDs
            for table in IDENTITY_TABLES:
                pg_conn.execute(
                    f"""
                    SELECT setval(
                        pg_get_serial_sequence('{table}', 'id'),
                        COALESCE((SELECT MAX(id) FROM {table}), 1),
                        (SELECT COUNT(*) > 0 FROM {table})
                    )
                    """
                )

            source_and_inserted = {
                "users": (len(users), inserted_users),
                "buses": (len(buses), inserted_buses),
                "crowd_history": (len(crowds), inserted_crowds),
                "arrival_history": (len(arrivals), inserted_arrivals),
                "upload_history": (len(uploads), inserted_uploads),
                "app_metadata": (len(metadata), inserted_meta),
            }
            for table, (src_cnt, ins_cnt) in source_and_inserted.items():
                tgt_cnt = int(
                    pg_conn.execute(f"SELECT COUNT(*) AS cnt FROM {table}").fetchone()["cnt"]
                )
                results[table] = (src_cnt, ins_cnt, tgt_cnt)
    finally:
        sqlite_conn.close()

    return results


def main() -> int:
    print("=== SQLite to Supabase PostgreSQL Data Migration ===")
    print(f"Source SQLite : {Config.DATABASE_PATH}")
    if not Config.DATABASE_URL:
        print("ERROR: DATABASE_URL is not set in .env or environment variables.")
        return 1

    try:
        summary = migrate_sqlite_to_postgres(Config.DATABASE_PATH, Config.DATABASE_URL)
    except Exception as exc:
        print(f"MIGRATION FAILED (rolled back safely; SQLite untouched): {exc}")
        return 1

    print("\nTransfer Summary:")
    print(f"{'Table':<18} {'SQLite Source':<15} {'Newly Inserted':<16} {'Postgres Total':<15}")
    print("-" * 66)
    for table, (src_cnt, ins_cnt, tgt_cnt) in summary.items():
        print(f"{table:<18} {src_cnt:<15} {ins_cnt:<16} {tgt_cnt:<15}")
    print("\nMigration completed successfully.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
