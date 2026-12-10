"""Automated end-to-end test suite for the College Bus Crowd Prediction System."""

import io
import os
import re
import secrets
import sqlite3

import pytest

from app import create_app
from auth import create_admin_account
from config import Config, TestConfig
from database import init_db, standalone_db


def _extract_csrf(html_bytes: bytes) -> str:
    match = re.search(
        rb'name="csrf_token"\s+value="([a-f0-9]+)"', html_bytes
    )
    assert match is not None, "CSRF token not found in HTML response"
    return match.group(1).decode("utf-8")


@pytest.fixture()
def app_and_client(tmp_path):
    """Create an isolated Flask app + test client backed by a temporary SQLite DB."""
    db_file = tmp_path / "test_bus.db"
    upload_dir = tmp_path / "uploads"

    class LocalTestConfig(TestConfig):
        DATABASE_PATH = str(db_file)
        UPLOAD_FOLDER = str(upload_dir)

    app = create_app(LocalTestConfig)

    # Create a test administrator account via the sanctioned admin creation function
    with standalone_db(db_path=str(db_file)) as db:
        create_admin_account(db, "Test Admin", "admin@college.edu", "AdminPass123!")

    with app.test_client() as client:
        yield app, client, str(db_file)


def _register_and_login_student(client, name="Test Student", email="student@college.edu", password="Password123!"):
    reg_page = client.get("/student/register")
    assert reg_page.status_code == 200
    csrf = _extract_csrf(reg_page.data)
    res = client.post(
        "/student/register",
        data={
            "csrf_token": csrf,
            "name": name,
            "email": email,
            "password": password,
            "confirm_password": password,
        },
        follow_redirects=True,
    )
    assert res.status_code == 200

    login_page = client.get("/student/login")
    csrf = _extract_csrf(login_page.data)
    res = client.post(
        "/student/login",
        data={"csrf_token": csrf, "email": email, "password": password},
        follow_redirects=True,
    )
    assert res.status_code == 200
    return res


def _login_admin(client, email="admin@college.edu", password="AdminPass123!"):
    login_page = client.get("/admin/login")
    assert login_page.status_code == 200
    csrf = _extract_csrf(login_page.data)
    res = client.post(
        "/admin/login",
        data={"csrf_token": csrf, "email": email, "password": password},
        follow_redirects=True,
    )
    assert res.status_code == 200
    return res


def test_db_initialization_and_no_duplicate_seeding(app_and_client):
    app, client, db_path = app_and_client
    # Re-run init_db to ensure sample data is not duplicated on restarts
    init_db(db_path=db_path)
    init_db(db_path=db_path)

    with standalone_db(db_path=db_path) as db:
        bus_count = db.execute("SELECT COUNT(*) AS cnt FROM buses").fetchone()["cnt"]
        crowd_count = db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"]
        arrival_count = db.execute("SELECT COUNT(*) AS cnt FROM arrival_history").fetchone()["cnt"]

    assert bus_count == 3
    assert crowd_count == 10
    assert arrival_count == 10


def test_public_pages_render(app_and_client):
    _, client, _ = app_and_client
    for path in ["/", "/about", "/contact", "/student/register", "/student/login", "/admin/login"]:
        resp = client.get(path)
        assert resp.status_code == 200, f"Failed rendering {path}"


def test_student_registration_login_and_invalid_login(app_and_client):
    _, client, _ = app_and_client
    res = _register_and_login_student(client)
    assert b"Student Dashboard" in res.data or b"Welcome, Test Student" in res.data

    # Logout
    dash = client.get("/student/dashboard")
    csrf = _extract_csrf(dash.data)
    client.post("/logout", data={"csrf_token": csrf}, follow_redirects=True)

    # Incorrect login
    login_page = client.get("/student/login")
    csrf = _extract_csrf(login_page.data)
    bad = client.post(
        "/student/login",
        data={"csrf_token": csrf, "email": "student@college.edu", "password": "WrongPassword"},
        follow_redirects=True,
    )
    assert b"Invalid student email or password" in bad.data


def test_rbac_and_csrf_protection(app_and_client):
    _, client, _ = app_and_client

    # Unauthenticated admin access redirects to admin login
    unauth = client.get("/admin/dashboard")
    assert unauth.status_code == 302
    assert "/admin/login" in unauth.location

    # Missing CSRF on POST returns 403
    bad_post = client.post("/student/login", data={"email": "x@y.com", "password": "123"})
    assert bad_post.status_code == 403

    # Student attempting to access admin routes receives 403 Forbidden
    _register_and_login_student(client)
    for admin_path in ["/admin/dashboard", "/admin/buses", "/admin/crowd", "/admin/arrivals", "/admin/upload", "/admin/students", "/admin/model-performance"]:
        resp = client.get(admin_path)
        assert resp.status_code == 403, f"Student should receive 403 on {admin_path}"


def test_student_predictions_and_history_pages(app_and_client):
    _, client, _ = app_and_client
    _register_and_login_student(client)

    # Crowd prediction
    page = client.get("/student/predict-crowd")
    assert page.status_code == 200
    csrf = _extract_csrf(page.data)
    pred = client.post(
        "/student/predict-crowd",
        data={
            "csrf_token": csrf,
            "bus_number": "BUS01",
            "route": "City Center",
            "travel_date": "2026-12-12",
            "travel_time": "08:00",
        },
    )
    assert pred.status_code == 200
    assert b"Prediction based on historical transportation data. Actual occupancy may vary." in pred.data
    assert b"BUS01" in pred.data

    # Arrival prediction
    arr_page = client.get("/student/predict-arrival")
    assert arr_page.status_code == 200
    csrf = _extract_csrf(arr_page.data)
    arr_pred = client.post(
        "/student/predict-arrival",
        data={
            "csrf_token": csrf,
            "bus_number": "BUS01",
            "bus_stop": "Main Gate",
            "travel_date": "2026-12-12",
            "scheduled_time": "08:00",
        },
    )
    assert arr_pred.status_code == 200
    assert b"No live GPS hardware feed is connected" in arr_pred.data

    # History pages
    assert client.get("/student/crowd-history").status_code == 200
    assert client.get("/student/arrival-history").status_code == 200


def test_admin_crud_and_safe_bus_deletion(app_and_client):
    _, client, db_path = app_and_client
    _login_admin(client)

    # All admin pages render
    for path in [
        "/admin/dashboard",
        "/admin/buses",
        "/admin/crowd",
        "/admin/arrivals",
        "/admin/upload",
        "/admin/students",
        "/admin/model-performance",
    ]:
        assert client.get(path).status_code == 200

    # Add a new unused bus BUS04
    buses_page = client.get("/admin/buses")
    csrf = _extract_csrf(buses_page.data)
    res = client.post(
        "/admin/buses",
        data={"csrf_token": csrf, "bus_number": "BUS04", "route": "North Campus", "capacity": "45"},
        follow_redirects=True,
    )
    assert b"BUS04" in res.data

    # Cannot delete BUS01 because it has historical records
    with standalone_db(db_path=db_path) as db:
        bus1_id = db.execute("SELECT id FROM buses WHERE bus_number='BUS01'").fetchone()["id"]
        bus4_id = db.execute("SELECT id FROM buses WHERE bus_number='BUS04'").fetchone()["id"]

    csrf = _extract_csrf(client.get("/admin/buses").data)
    fail_del = client.post(
        f"/admin/buses/delete/{bus1_id}",
        data={"csrf_token": csrf},
        follow_redirects=True,
    )
    assert b"Cannot delete bus" in fail_del.data

    # Can delete unused BUS04
    csrf = _extract_csrf(client.get("/admin/buses").data)
    ok_del = client.post(
        f"/admin/buses/delete/{bus4_id}",
        data={"csrf_token": csrf},
        follow_redirects=True,
    )
    assert b"BUS04 deleted" in ok_del.data

    # Add, edit, and delete a crowd record
    csrf = _extract_csrf(client.get("/admin/crowd").data)
    client.post(
        "/admin/crowd",
        data={
            "csrf_token": csrf,
            "bus_id": str(bus1_id),
            "travel_date": "2026-12-20",
            "travel_time": "09:00",
            "passenger_count": "25",
            "capacity": "50",
        },
        follow_redirects=True,
    )
    with standalone_db(db_path=db_path) as db:
        rec_id = db.execute(
            "SELECT id FROM crowd_history WHERE travel_date='2026-12-20'"
        ).fetchone()["id"]

    csrf = _extract_csrf(client.get("/admin/crowd").data)
    client.post(
        f"/admin/crowd/edit/{rec_id}",
        data={
            "csrf_token": csrf,
            "bus_id": str(bus1_id),
            "travel_date": "2026-12-20",
            "travel_time": "09:00",
            "passenger_count": "40",
            "capacity": "50",
        },
        follow_redirects=True,
    )
    with standalone_db(db_path=db_path) as db:
        pax = db.execute("SELECT passenger_count FROM crowd_history WHERE id=%s", (rec_id,)).fetchone()["passenger_count"]
        assert pax == 40

    csrf = _extract_csrf(client.get("/admin/crowd").data)
    client.post(f"/admin/crowd/delete/{rec_id}", data={"csrf_token": csrf}, follow_redirects=True)
    with standalone_db(db_path=db_path) as db:
        gone = db.execute("SELECT id FROM crowd_history WHERE id=%s", (rec_id,)).fetchone()
        assert gone is None

    # Admin cannot access student-only pages
    for student_path in ["/student/dashboard", "/student/predict-crowd", "/student/predict-arrival"]:
        assert client.get(student_path).status_code == 403

    # Case-insensitive search filtering works
    search_res = client.get("/admin/buses?search=city")
    assert search_res.status_code == 200
    assert b"BUS01" in search_res.data


def test_csv_upload_retention_and_validation(app_and_client):
    _, client, db_path = app_and_client
    _login_admin(client)

    # 1. Valid Crowd CSV appends records without deleting old ones
    crowd_csv = (
        "bus_number,route,travel_date,travel_time,passenger_count,capacity\n"
        "BUS01,City Center,08-12-2026,08:00 AM,39,50\n"
        "BUS01,City Center,01-12-2026,08:00 AM,35,50\n"  # duplicate of sample row -> rejected
    ).encode("utf-8")

    csrf = _extract_csrf(client.get("/admin/upload").data)
    res = client.post(
        "/admin/upload",
        data={
            "csrf_token": csrf,
            "upload_type": "crowd",
            "csv_file": (io.BytesIO(crowd_csv), "new_crowd.csv"),
        },
        content_type="multipart/form-data",
    )
    assert res.status_code == 200
    assert b"1 Imported" in res.data
    assert b"1 Rejected" in res.data

    with standalone_db(db_path=db_path) as db:
        crowd_count = db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"]
        assert crowd_count == 11  # 10 initial + 1 appended

    # 2. Invalid CSV header rejected and existing 11 records preserved
    bad_csv = b"wrong_col1,wrong_col2\na,b\n"
    csrf = _extract_csrf(client.get("/admin/upload").data)
    bad_res = client.post(
        "/admin/upload",
        data={
            "csrf_token": csrf,
            "upload_type": "arrival",
            "csv_file": (io.BytesIO(bad_csv), "bad.csv"),
        },
        content_type="multipart/form-data",
    )
    assert b"Missing required CSV column" in bad_res.data
    with standalone_db(db_path=db_path) as db:
        assert db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"] == 11
        assert db.execute("SELECT COUNT(*) AS cnt FROM arrival_history").fetchone()["cnt"] == 10


def test_small_dataset_fallback_and_persistence_on_restart(tmp_path):
    """Verify historical-average fallback works with < 8 rows and DB persists across app restarts."""
    db_file = tmp_path / "persist.db"

    class PersistConfig(TestConfig):
        DATABASE_PATH = str(db_file)
        UPLOAD_FOLDER = str(tmp_path / "uploads")

    app1 = create_app(PersistConfig)
    with standalone_db(db_path=str(db_file)) as db:
        # Trim crowd records down to 3 rows to trigger historical-average fallback
        db.execute("DELETE FROM crowd_history WHERE id > 3")
        create_admin_account(db, "Admin One", "admin1@college.edu", "AdminPass123!")

    from predictions import run_crowd_prediction

    with standalone_db(db_path=str(db_file)) as db:
        fallback_pred = run_crowd_prediction(db, "BUS01", "City Center", "2026-12-15", "08:00")
        assert "Historical Average" in fallback_pred["method_used"]

    # Restart app pointing to the exact same SQLite DB
    app2 = create_app(PersistConfig)
    with standalone_db(db_path=str(db_file)) as db:
        # Must NOT re-seed deleted sample rows
        count = db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"]
        assert count == 3
        admin = db.execute("SELECT email FROM users WHERE email='admin1@college.edu'").fetchone()
        assert admin is not None


def test_cli_create_admin_templates_and_error_pages(app_and_client):
    """Verify CLI admin creation, template downloads, contact form, and 404 handling."""
    app, client, _ = app_and_client

    runner = app.test_cli_runner()
    cli_res = runner.invoke(
        args=["create-admin", "--name", "CLI Admin", "--email", "cliadmin@college.edu", "--password", "CliPass123!"]
    )
    assert cli_res.exit_code == 0
    assert "Administrator created successfully" in cli_res.output

    # Login as CLI Admin and test template downloads + creating subsequent admin
    _login_admin(client, email="cliadmin@college.edu", password="CliPass123!")
    crowd_tpl = client.get("/admin/download-template/crowd")
    assert crowd_tpl.status_code == 200
    assert b"bus_number,route,travel_date,travel_time,passenger_count,capacity" in crowd_tpl.data

    arr_tpl = client.get("/admin/download-template/arrival")
    assert arr_tpl.status_code == 200
    assert b"bus_number,bus_stop,travel_date,scheduled_time,actual_arrival_time" in arr_tpl.data

    # Create subsequent admin from authenticated admin panel
    students_page = client.get("/admin/students")
    csrf = _extract_csrf(students_page.data)
    sub_res = client.post(
        "/admin/create-admin",
        data={
            "csrf_token": csrf,
            "name": "Second Admin",
            "email": "admin2@college.edu",
            "password": "SecondPass123!",
            "confirm_password": "SecondPass123!",
        },
        follow_redirects=True,
    )
    assert sub_res.status_code == 200
    assert b"New administrator account" in sub_res.data

    # 404 error page
    missing = client.get("/nonexistent-route-xyz")
    assert missing.status_code == 404
    assert b"Page Not Found" in missing.data


@pytest.mark.skipif(not Config.DATABASE_URL, reason="DATABASE_URL not configured in .env")
def test_postgres_live_integration():
    """Verify live Supabase PostgreSQL connectivity, schema, sequences, and Flask routes."""
    pg_app = create_app(Config)
    with standalone_db(database_url=Config.DATABASE_URL) as db:
        assert db.is_postgres is True
        bus_cnt = db.execute("SELECT COUNT(*) AS cnt FROM buses").fetchone()["cnt"]
        crowd_cnt = db.execute("SELECT COUNT(*) AS cnt FROM crowd_history").fetchone()["cnt"]
        arrival_cnt = db.execute("SELECT COUNT(*) AS cnt FROM arrival_history").fetchone()["cnt"]
        user_cnt = db.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"]
        assert bus_cnt >= 3
        assert crowd_cnt >= 10
        assert arrival_cnt >= 10
        assert user_cnt >= 4

    with pg_app.test_client() as client:
        assert client.get("/").status_code == 200
        assert client.get("/about").status_code == 200
        assert client.get("/student/login").status_code == 200
        assert client.get("/admin/login").status_code == 200


@pytest.mark.skipif(not Config.DATABASE_URL, reason="DATABASE_URL not configured in .env")
def test_postgres_end_to_end_flows():
    """Run non-destructive live Supabase PostgreSQL flows with full cleanup."""
    suffix = secrets.token_hex(4)
    temp_student_email = f"pg_student_{suffix}@example.com"
    temp_admin_email = f"pg_admin_{suffix}@example.com"
    temp_bus_no = f"PG{suffix[:4].upper()}"
    temp_date = "2099-01-15"
    temp_csv_name = f"pg_test_{suffix}.csv"
    temp_password = f"PgTest!{suffix}9"

    pg_app = create_app(Config)
    with standalone_db(database_url=Config.DATABASE_URL) as db:
        create_admin_account(db, "PG Temp Admin", temp_admin_email, temp_password)

    try:
        # 1. Student registration, login, RBAC, dashboard, predictions, search/filter
        with pg_app.test_client() as student_client:
            csrf = _extract_csrf(student_client.get("/student/register").data)
            reg = student_client.post(
                "/student/register",
                data={
                    "csrf_token": csrf,
                    "name": "PG Temp Student",
                    "email": temp_student_email,
                    "password": temp_password,
                    "confirm_password": temp_password,
                },
                follow_redirects=True,
            )
            assert reg.status_code == 200

            csrf = _extract_csrf(student_client.get("/student/login").data)
            login_res = student_client.post(
                "/student/login",
                data={"csrf_token": csrf, "email": temp_student_email, "password": temp_password},
                follow_redirects=True,
            )
            assert login_res.status_code == 200
            assert b"Student Portal" in login_res.data

            # Student cannot access admin pages
            assert student_client.get("/admin/dashboard").status_code == 403

            # Dashboard, search, history, and predictions
            assert student_client.get("/student/dashboard?search=city").status_code == 200
            assert student_client.get("/student/crowd-history?bus_number=BUS01").status_code == 200
            assert student_client.get("/student/arrival-history?bus_stop=Main+Gate").status_code == 200

            csrf = _extract_csrf(student_client.get("/student/predict-crowd").data)
            cp = student_client.post(
                "/student/predict-crowd",
                data={
                    "csrf_token": csrf,
                    "bus_number": "BUS01",
                    "route": "City Center",
                    "travel_date": "2026-12-20",
                    "travel_time": "08:00",
                },
            )
            assert cp.status_code == 200 and b"BUS01" in cp.data

            csrf = _extract_csrf(student_client.get("/student/predict-arrival").data)
            ap = student_client.post(
                "/student/predict-arrival",
                data={
                    "csrf_token": csrf,
                    "bus_number": "BUS01",
                    "bus_stop": "Main Gate",
                    "travel_date": "2026-12-20",
                    "scheduled_time": "08:00",
                },
            )
            assert ap.status_code == 200 and b"No live GPS hardware feed is connected" in ap.data

        # 2. Admin login, RBAC, Bus CRUD + identity sequence, FK restriction, CSV savepoint upload
        with pg_app.test_client() as admin_client:
            csrf = _extract_csrf(admin_client.get("/admin/login").data)
            a_login = admin_client.post(
                "/admin/login",
                data={"csrf_token": csrf, "email": temp_admin_email, "password": temp_password},
                follow_redirects=True,
            )
            assert a_login.status_code == 200 and b"Administrator Console" in a_login.data

            # Admin cannot access student-only pages
            assert admin_client.get("/student/dashboard").status_code == 403

            # Admin student view & case-insensitive ILIKE search
            st_view = admin_client.get(f"/admin/students?search={temp_student_email.upper()}")
            assert st_view.status_code == 200 and temp_student_email.encode("utf-8") in st_view.data

            # Create temporary bus -> verifies PostgreSQL identity sequence > 3
            csrf = _extract_csrf(admin_client.get("/admin/buses").data)
            admin_client.post(
                "/admin/buses",
                data={"csrf_token": csrf, "bus_number": temp_bus_no, "route": "PG Test Route", "capacity": "48"},
                follow_redirects=True,
            )
            with standalone_db(database_url=Config.DATABASE_URL) as db:
                temp_bus = db.execute("SELECT id FROM buses WHERE bus_number = %s", (temp_bus_no,)).fetchone()
                bus1 = db.execute("SELECT id FROM buses WHERE bus_number = %s", ("BUS01",)).fetchone()
                assert temp_bus is not None and temp_bus["id"] > 3

            # Foreign-key restriction prevents deleting BUS01
            csrf = _extract_csrf(admin_client.get("/admin/buses").data)
            fk_res = admin_client.post(
                f"/admin/buses/delete/{bus1['id']}",
                data={"csrf_token": csrf},
                follow_redirects=True,
            )
            assert b"Cannot delete bus" in fk_res.data

            # CSV upload with 1 valid row + 1 duplicate row (tests savepoint rollback per invalid row)
            csv_bytes = (
                "bus_number,route,travel_date,travel_time,passenger_count,capacity\n"
                f"{temp_bus_no},PG Test Route,15-01-2099,09:30 AM,24,48\n"
                "BUS01,City Center,01-12-2026,08:00 AM,35,50\n"
            ).encode("utf-8")
            csrf = _extract_csrf(admin_client.get("/admin/upload").data)
            up_res = admin_client.post(
                "/admin/upload",
                data={
                    "csrf_token": csrf,
                    "upload_type": "crowd",
                    "csv_file": (io.BytesIO(csv_bytes), temp_csv_name),
                },
                content_type="multipart/form-data",
            )
            assert up_res.status_code == 200
            assert b"1 Imported" in up_res.data
            assert b"1 Rejected" in up_res.data

        # 3. Verify persistence across simulated app restart
        pg_app_restarted = create_app(Config)
        with standalone_db(database_url=Config.DATABASE_URL) as db:
            persisted = db.execute(
                "SELECT id FROM crowd_history WHERE travel_date = %s", (temp_date,)
            ).fetchone()
            assert persisted is not None
        with pg_app_restarted.test_client() as client2:
            assert client2.get("/").status_code == 200
    finally:
        # Clean up only temporary test records so migrated Supabase data stays pristine
        with standalone_db(database_url=Config.DATABASE_URL) as db:
            db.execute("DELETE FROM crowd_history WHERE travel_date = %s", (temp_date,))
            db.execute("DELETE FROM upload_history WHERE filename = %s", (temp_csv_name,))
            db.execute("DELETE FROM buses WHERE bus_number = %s", (temp_bus_no,))
            db.execute("DELETE FROM users WHERE email IN (%s, %s)", (temp_student_email, temp_admin_email))
        uploaded_copy = os.path.join(Config.UPLOAD_FOLDER, temp_csv_name)
        if os.path.exists(uploaded_copy):
            os.remove(uploaded_copy)

