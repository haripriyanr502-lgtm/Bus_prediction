"""Main Flask application for the College Bus Crowd Prediction System."""

from datetime import datetime
import getpass
import json
import os
import sys

import click
from flask import (
    Flask,
    flash,
    g,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
    url_for,
)

from auth import (
    admin_required,
    authenticate_user,
    create_admin_account,
    generate_csrf_token,
    load_logged_in_user,
    login_user_session,
    logout_user_session,
    register_student,
    student_required,
    validate_csrf_request,
)
from config import Config
from database import DB_INTEGRITY_ERRORS, get_db, init_app as init_db_app, standalone_db
from models import (
    create_arrival_record,
    create_bus,
    create_crowd_record,
    delete_arrival_record,
    delete_bus,
    delete_crowd_record,
    get_all_buses,
    get_all_students,
    get_arrival_record_by_id,
    get_arrival_records,
    get_bus_by_id,
    get_bus_by_number,
    get_crowd_record_by_id,
    get_crowd_records,
    get_distinct_bus_stops,
    get_distinct_routes,
    get_recent_uploads,
    get_system_statistics,
    update_arrival_record,
    update_bus,
    update_crowd_record,
)
from predictions import get_model_performance, run_arrival_prediction, run_crowd_prediction
from utils.csv_handler import process_csv_upload
from utils.helpers import format_date_display, format_time_12h
from utils.validators import (
    parse_date_str,
    parse_positive_int,
    parse_time_str,
    validate_arrival_record_fields,
    validate_bus_number,
    validate_crowd_record_fields,
    validate_email,
    validate_non_empty,
)


def create_app(config_class=Config) -> Flask:
    """Application factory creating and configuring the Flask app."""
    app = Flask(__name__)
    app.config.from_object(config_class)

    # Ensure required directories exist
    os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)
    if not app.config.get("DATABASE_URL") and app.config.get("DATABASE_PATH"):
        os.makedirs(os.path.dirname(app.config["DATABASE_PATH"]), exist_ok=True)

    init_db_app(app)

    # ------------------------------------------------------------------
    # REQUEST HOOKS & TEMPLATE GLOBALS
    # ------------------------------------------------------------------

    @app.before_request
    def _before_request():
        load_logged_in_user()
        validate_csrf_request()

    @app.after_request
    def _security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        return response

    @app.context_processor
    def _inject_globals():
        return {
            "app_name": app.config["APP_NAME"],
            "app_tagline": app.config["TAGLINE"],
            "csrf_token": generate_csrf_token,
            "current_user": getattr(g, "user", None),
            "current_year": datetime.now().year,
            "now_display": datetime.now().strftime("%d-%m-%Y %I:%M %p"),
            "today_iso": datetime.now().strftime("%Y-%m-%d"),
        }

    app.jinja_env.filters["format_date"] = format_date_display
    app.jinja_env.filters["format_time"] = format_time_12h

    # ------------------------------------------------------------------
    # CLI COMMAND FOR SECURE FIRST-ADMIN CREATION
    # ------------------------------------------------------------------

    @app.cli.command("create-admin")
    @click.option("--name", prompt="Administrator Name", help="Full name of the administrator.")
    @click.option("--email", prompt="Administrator Email", help="Email address for login.")
    @click.option(
        "--password",
        prompt=True,
        hide_input=True,
        confirmation_prompt=True,
        help="Strong password (minimum 8 characters).",
    )
    def create_admin_cli(name: str, email: str, password: str):
        """Create an administrator account securely via CLI."""
        with standalone_db(
            database_url=app.config.get("DATABASE_URL", ""),
            db_path=app.config.get("DATABASE_PATH", ""),
        ) as db:
            try:
                user_id = create_admin_account(db, name, email, password)
                click.echo(f"Administrator created successfully (ID: {user_id}, Email: {email.lower()}).")
            except ValueError as exc:
                raise click.ClickException(str(exc))

    # ------------------------------------------------------------------
    # PUBLIC ROUTES
    # ------------------------------------------------------------------

    @app.route("/")
    def index():
        db = get_db()
        stats = get_system_statistics(db)
        buses = get_all_buses(db)
        return render_template("index.html", stats=stats, buses=buses)

    @app.route("/about")
    def about():
        stats = get_system_statistics(get_db())
        return render_template("about.html", stats=stats)

    @app.route("/contact", methods=["GET", "POST"])
    def contact():
        submitted_message = None
        if request.method == "POST":
            try:
                sender_name = validate_non_empty(request.form.get("name"), "Your name", max_len=100)
                sender_email = validate_email(request.form.get("email"))
                subject = validate_non_empty(request.form.get("subject"), "Subject", max_len=150)
                message = validate_non_empty(request.form.get("message"), "Message", max_len=1500)
                submitted_message = {
                    "name": sender_name,
                    "email": sender_email,
                    "subject": subject,
                    "message": message,
                }
                flash(
                    "Thank you! Your inquiry has been recorded for the Campus Transport Office.",
                    "success",
                )
            except ValueError as exc:
                flash(str(exc), "danger")
        return render_template("contact.html", submitted_message=submitted_message)

    # ------------------------------------------------------------------
    # AUTHENTICATION ROUTES
    # ------------------------------------------------------------------

    @app.route("/student/register", methods=["GET", "POST"])
    def student_register():
        if g.user and g.user["role"] == "student":
            return redirect(url_for("student_dashboard"))
        if request.method == "POST":
            name = request.form.get("name", "")
            email = request.form.get("email", "")
            password = request.form.get("password", "")
            confirm_password = request.form.get("confirm_password", "")

            if password != confirm_password:
                flash("Password and confirmation password do not match.", "danger")
                return render_template("student_register.html", form_data={"name": name, "email": email})

            try:
                ok, msg = register_student(name, email, password)
                if ok:
                    flash(msg, "success")
                    return redirect(url_for("student_login"))
                flash(msg, "danger")
            except ValueError as exc:
                flash(str(exc), "danger")
            return render_template("student_register.html", form_data={"name": name, "email": email})

        return render_template("student_register.html", form_data={})

    @app.route("/student/login", methods=["GET", "POST"])
    def student_login():
        if g.user and g.user["role"] == "student":
            return redirect(url_for("student_dashboard"))
        if request.method == "POST":
            email = request.form.get("email", "")
            password = request.form.get("password", "")
            user = authenticate_user(email, password, expected_role="student")
            if user is None:
                flash("Invalid student email or password.", "danger")
                return render_template("student_login.html", email=email)
            login_user_session(user)
            flash(f"Welcome back, {user['name']}!", "success")
            return redirect(url_for("student_dashboard"))
        return render_template("student_login.html", email="")

    @app.route("/admin/login", methods=["GET", "POST"])
    def admin_login():
        if g.user and g.user["role"] == "admin":
            return redirect(url_for("admin_dashboard"))
        if request.method == "POST":
            email = request.form.get("email", "")
            password = request.form.get("password", "")
            user = authenticate_user(email, password, expected_role="admin")
            if user is None:
                flash("Invalid administrator credentials.", "danger")
                return render_template("admin_login.html", email=email)
            login_user_session(user)
            flash(f"Signed in to Administrator Console as {user['name']}.", "success")
            return redirect(url_for("admin_dashboard"))
        return render_template("admin_login.html", email="")

    @app.route("/logout", methods=["POST", "GET"])
    def logout():
        logout_user_session()
        flash("You have been logged out securely.", "info")
        return redirect(url_for("index"))

    # ------------------------------------------------------------------
    # STUDENT PORTAL ROUTES
    # ------------------------------------------------------------------

    @app.route("/student/dashboard")
    @student_required
    def student_dashboard():
        db = get_db()
        search = request.args.get("search", "").strip()
        route_filter = request.args.get("route", "").strip()

        stats = get_system_statistics(db)
        buses = get_all_buses(db, search=search)
        if route_filter:
            buses = [b for b in buses if b["route"] == route_filter]

        routes = get_distinct_routes(db)
        recent_crowd = get_crowd_records(db)[:5]
        recent_arrivals = get_arrival_records(db)[:6]
        recent_prediction = session.get("recent_crowd_prediction")
        recent_arrival_prediction = session.get("recent_arrival_prediction")

        # Build an estimated bus schedule summary per bus from historical data (no fake GPS)
        upcoming_buses = []
        all_buses = get_all_buses(db)
        for bus in all_buses:
            bus_crowd = get_crowd_records(db, bus_number=bus["bus_number"])
            bus_arrivals = get_arrival_records(db, bus_number=bus["bus_number"])
            latest_crowd = bus_crowd[0] if bus_crowd else None
            latest_arrival = bus_arrivals[0] if bus_arrivals else None
            upcoming_buses.append(
                {
                    "bus_number": bus["bus_number"],
                    "route": bus["route"],
                    "capacity": bus["capacity"],
                    "latest_crowd": latest_crowd,
                    "latest_arrival": latest_arrival,
                }
            )

        return render_template(
            "student_dashboard.html",
            stats=stats,
            buses=buses,
            routes=routes,
            search=search,
            route_filter=route_filter,
            recent_crowd=recent_crowd,
            recent_arrivals=recent_arrivals,
            upcoming_buses=upcoming_buses,
            recent_prediction=recent_prediction,
            recent_arrival_prediction=recent_arrival_prediction,
            charts_json=json.dumps(stats["charts"]),
        )

    @app.route("/student/predict-crowd", methods=["GET", "POST"])
    @student_required
    def crowd_prediction():
        db = get_db()
        buses = get_all_buses(db)
        routes = get_distinct_routes(db)
        prediction = None
        form_values = {
            "bus_number": buses[0]["bus_number"] if buses else "",
            "route": routes[0] if routes else "",
            "travel_date": datetime.now().strftime("%Y-%m-%d"),
            "travel_time": "08:00",
        }

        if request.method == "POST":
            form_values = {
                "bus_number": request.form.get("bus_number", ""),
                "route": request.form.get("route", ""),
                "travel_date": request.form.get("travel_date", ""),
                "travel_time": request.form.get("travel_time", ""),
            }
            try:
                bus_number = validate_bus_number(form_values["bus_number"])
                route = validate_non_empty(form_values["route"], "Route", max_len=100)
                travel_date_iso = parse_date_str(form_values["travel_date"], "Travel date")
                travel_time_hhmm = parse_time_str(form_values["travel_time"], "Travel time")

                prediction = run_crowd_prediction(
                    db=db,
                    bus_number=bus_number,
                    route=route,
                    travel_date_iso=travel_date_iso,
                    travel_time_hhmm=travel_time_hhmm,
                )
                session["recent_crowd_prediction"] = prediction
            except ValueError as exc:
                flash(str(exc), "danger")

        return render_template(
            "crowd_prediction.html",
            buses=buses,
            routes=routes,
            prediction=prediction,
            form_values=form_values,
        )

    @app.route("/student/predict-arrival", methods=["GET", "POST"])
    @student_required
    def arrival_prediction():
        db = get_db()
        buses = get_all_buses(db)
        bus_stops = get_distinct_bus_stops(db)
        prediction = None
        form_values = {
            "bus_number": buses[0]["bus_number"] if buses else "",
            "bus_stop": bus_stops[0] if bus_stops else "",
            "travel_date": datetime.now().strftime("%Y-%m-%d"),
            "scheduled_time": "08:00",
        }

        if request.method == "POST":
            form_values = {
                "bus_number": request.form.get("bus_number", ""),
                "bus_stop": request.form.get("bus_stop", ""),
                "travel_date": request.form.get("travel_date", ""),
                "scheduled_time": request.form.get("scheduled_time", ""),
            }
            try:
                bus_number = validate_bus_number(form_values["bus_number"])
                bus_stop = validate_non_empty(form_values["bus_stop"], "Bus stop", max_len=100)
                travel_date_iso = parse_date_str(form_values["travel_date"], "Travel date")
                scheduled_hhmm = parse_time_str(form_values["scheduled_time"], "Scheduled arrival time")

                prediction = run_arrival_prediction(
                    db=db,
                    bus_number=bus_number,
                    bus_stop=bus_stop,
                    travel_date_iso=travel_date_iso,
                    scheduled_time_hhmm=scheduled_hhmm,
                )
                session["recent_arrival_prediction"] = prediction
            except ValueError as exc:
                flash(str(exc), "danger")

        return render_template(
            "arrival_prediction.html",
            buses=buses,
            bus_stops=bus_stops,
            prediction=prediction,
            form_values=form_values,
        )

    @app.route("/student/crowd-history")
    @student_required
    def crowd_history():
        db = get_db()
        search = request.args.get("search", "").strip()
        bus_filter = request.args.get("bus_number", "").strip()
        route_filter = request.args.get("route", "").strip()
        date_filter = request.args.get("travel_date", "").strip()

        normalized_date = ""
        if date_filter:
            try:
                normalized_date = parse_date_str(date_filter, "Filter date")
            except ValueError:
                flash("Invalid filter date format; showing all dates.", "warning")

        records = get_crowd_records(
            db,
            search=search,
            bus_number=bus_filter,
            route=route_filter,
            travel_date=normalized_date,
        )
        stats = get_system_statistics(db)
        return render_template(
            "crowd_history.html",
            records=records,
            buses=get_all_buses(db),
            routes=get_distinct_routes(db),
            filters={
                "search": search,
                "bus_number": bus_filter,
                "route": route_filter,
                "travel_date": date_filter,
            },
            charts_json=json.dumps(stats["charts"]),
        )

    @app.route("/student/arrival-history")
    @student_required
    def arrival_history():
        db = get_db()
        search = request.args.get("search", "").strip()
        bus_filter = request.args.get("bus_number", "").strip()
        stop_filter = request.args.get("bus_stop", "").strip()
        date_filter = request.args.get("travel_date", "").strip()

        normalized_date = ""
        if date_filter:
            try:
                normalized_date = parse_date_str(date_filter, "Filter date")
            except ValueError:
                flash("Invalid filter date format; showing all dates.", "warning")

        records = get_arrival_records(
            db,
            search=search,
            bus_number=bus_filter,
            bus_stop=stop_filter,
            travel_date=normalized_date,
        )
        stats = get_system_statistics(db)
        return render_template(
            "arrival_history.html",
            records=records,
            buses=get_all_buses(db),
            bus_stops=get_distinct_bus_stops(db),
            filters={
                "search": search,
                "bus_number": bus_filter,
                "bus_stop": stop_filter,
                "travel_date": date_filter,
            },
            charts_json=json.dumps(stats["charts"]),
        )

    # ------------------------------------------------------------------
    # ADMINISTRATOR PORTAL ROUTES
    # ------------------------------------------------------------------

    @app.route("/admin/dashboard")
    @admin_required
    def admin_dashboard():
        db = get_db()
        stats = get_system_statistics(db)
        recent_uploads = get_recent_uploads(db, limit=6)
        latest_crowd = get_crowd_records(db)[:5]
        latest_arrivals = get_arrival_records(db)[:5]
        model_eval = get_model_performance(db)

        return render_template(
            "admin_dashboard.html",
            stats=stats,
            recent_uploads=recent_uploads,
            latest_crowd=latest_crowd,
            latest_arrivals=latest_arrivals,
            model_eval=model_eval,
            charts_json=json.dumps(stats["charts"]),
        )

    # --- Bus Management ---

    @app.route("/admin/buses", methods=["GET", "POST"])
    @admin_required
    def manage_buses():
        db = get_db()
        if request.method == "POST":
            try:
                bus_number = validate_bus_number(request.form.get("bus_number"))
                route = validate_non_empty(request.form.get("route"), "Route", max_len=100)
                capacity = parse_positive_int(request.form.get("capacity"), "Capacity", minimum=1, maximum=200)
                if get_bus_by_number(db, bus_number):
                    flash(f"Bus {bus_number} already exists.", "danger")
                else:
                    create_bus(db, bus_number, route, capacity)
                    flash(f"Bus {bus_number} ({route}) added successfully.", "success")
                    return redirect(url_for("manage_buses"))
            except ValueError as exc:
                flash(str(exc), "danger")

        search = request.args.get("search", "").strip()
        buses = get_all_buses(db, search=search)
        return render_template("manage_buses.html", buses=buses, search=search)

    @app.route("/admin/buses/edit/<int:bus_id>", methods=["POST"])
    @admin_required
    def edit_bus(bus_id: int):
        db = get_db()
        bus = get_bus_by_id(db, bus_id)
        if not bus:
            flash("Bus record not found.", "danger")
            return redirect(url_for("manage_buses"))
        try:
            bus_number = validate_bus_number(request.form.get("bus_number"))
            route = validate_non_empty(request.form.get("route"), "Route", max_len=100)
            capacity = parse_positive_int(request.form.get("capacity"), "Capacity", minimum=1, maximum=200)

            existing = get_bus_by_number(db, bus_number)
            if existing and int(existing["id"]) != bus_id:
                raise ValueError(f"Another bus already uses number {bus_number}.")

            update_bus(db, bus_id, bus_number, route, capacity)
            flash(f"Bus {bus_number} updated successfully.", "success")
        except ValueError as exc:
            flash(str(exc), "danger")
        return redirect(url_for("manage_buses"))

    @app.route("/admin/buses/delete/<int:bus_id>", methods=["POST"])
    @admin_required
    def remove_bus(bus_id: int):
        db = get_db()
        bus = get_bus_by_id(db, bus_id)
        if not bus:
            flash("Bus record not found.", "danger")
            return redirect(url_for("manage_buses"))
        try:
            delete_bus(db, bus_id)
            flash(f"Bus {bus['bus_number']} deleted.", "success")
        except (ValueError, *DB_INTEGRITY_ERRORS) as exc:
            flash(str(exc), "danger")
        return redirect(url_for("manage_buses"))

    # --- Crowd Management ---

    @app.route("/admin/crowd", methods=["GET", "POST"])
    @admin_required
    def manage_crowd():
        db = get_db()
        if request.method == "POST":
            try:
                bus_id = int(request.form.get("bus_id", 0))
                bus = get_bus_by_id(db, bus_id)
                if not bus:
                    raise ValueError("Please select a valid bus.")
                _, _, travel_date, travel_time, pax, cap = validate_crowd_record_fields(
                    bus["bus_number"],
                    bus["route"],
                    request.form.get("travel_date", ""),
                    request.form.get("travel_time", ""),
                    request.form.get("passenger_count", ""),
                    request.form.get("capacity") or bus["capacity"],
                )
                create_crowd_record(db, bus_id, travel_date, travel_time, pax, cap)
                flash("Crowd history record added.", "success")
                return redirect(url_for("manage_crowd"))
            except (ValueError, *DB_INTEGRITY_ERRORS) as exc:
                flash(str(exc), "danger")

        search = request.args.get("search", "").strip()
        bus_filter = request.args.get("bus_number", "").strip()
        route_filter = request.args.get("route", "").strip()
        date_filter = request.args.get("travel_date", "").strip()
        norm_date = ""
        if date_filter:
            try:
                norm_date = parse_date_str(date_filter, "Filter date")
            except ValueError:
                flash("Invalid filter date ignored.", "warning")

        records = get_crowd_records(
            db, search=search, bus_number=bus_filter, route=route_filter, travel_date=norm_date
        )
        return render_template(
            "manage_crowd.html",
            records=records,
            buses=get_all_buses(db),
            routes=get_distinct_routes(db),
            filters={
                "search": search,
                "bus_number": bus_filter,
                "route": route_filter,
                "travel_date": date_filter,
            },
        )

    @app.route("/admin/crowd/edit/<int:record_id>", methods=["POST"])
    @admin_required
    def edit_crowd(record_id: int):
        db = get_db()
        existing = get_crowd_record_by_id(db, record_id)
        if not existing:
            flash("Crowd record not found.", "danger")
            return redirect(url_for("manage_crowd"))
        try:
            bus_id = int(request.form.get("bus_id", existing["bus_id"]))
            bus = get_bus_by_id(db, bus_id)
            if not bus:
                raise ValueError("Selected bus does not exist.")
            _, _, travel_date, travel_time, pax, cap = validate_crowd_record_fields(
                bus["bus_number"],
                bus["route"],
                request.form.get("travel_date", ""),
                request.form.get("travel_time", ""),
                request.form.get("passenger_count", ""),
                request.form.get("capacity") or bus["capacity"],
            )
            update_crowd_record(db, record_id, bus_id, travel_date, travel_time, pax, cap)
            flash("Crowd history record updated.", "success")
        except (ValueError, *DB_INTEGRITY_ERRORS) as exc:
            flash(str(exc), "danger")
        return redirect(url_for("manage_crowd"))

    @app.route("/admin/crowd/delete/<int:record_id>", methods=["POST"])
    @admin_required
    def remove_crowd(record_id: int):
        db = get_db()
        if not get_crowd_record_by_id(db, record_id):
            flash("Crowd record not found.", "danger")
        else:
            delete_crowd_record(db, record_id)
            flash("Crowd history record deleted.", "success")
        return redirect(url_for("manage_crowd"))

    # --- Arrival Management ---

    @app.route("/admin/arrivals", methods=["GET", "POST"])
    @admin_required
    def manage_arrival():
        db = get_db()
        if request.method == "POST":
            try:
                bus_id = int(request.form.get("bus_id", 0))
                bus = get_bus_by_id(db, bus_id)
                if not bus:
                    raise ValueError("Please select a valid bus.")
                _, bus_stop, travel_date, sched_time, actual_time = validate_arrival_record_fields(
                    bus["bus_number"],
                    request.form.get("bus_stop", ""),
                    request.form.get("travel_date", ""),
                    request.form.get("scheduled_time", ""),
                    request.form.get("actual_arrival_time", ""),
                )
                create_arrival_record(db, bus_id, travel_date, bus_stop, sched_time, actual_time)
                flash("Arrival history record added.", "success")
                return redirect(url_for("manage_arrival"))
            except (ValueError, *DB_INTEGRITY_ERRORS) as exc:
                flash(str(exc), "danger")

        search = request.args.get("search", "").strip()
        bus_filter = request.args.get("bus_number", "").strip()
        stop_filter = request.args.get("bus_stop", "").strip()
        date_filter = request.args.get("travel_date", "").strip()
        norm_date = ""
        if date_filter:
            try:
                norm_date = parse_date_str(date_filter, "Filter date")
            except ValueError:
                flash("Invalid filter date ignored.", "warning")

        records = get_arrival_records(
            db, search=search, bus_number=bus_filter, bus_stop=stop_filter, travel_date=norm_date
        )
        return render_template(
            "manage_arrival.html",
            records=records,
            buses=get_all_buses(db),
            bus_stops=get_distinct_bus_stops(db),
            filters={
                "search": search,
                "bus_number": bus_filter,
                "bus_stop": stop_filter,
                "travel_date": date_filter,
            },
        )

    @app.route("/admin/arrivals/edit/<int:record_id>", methods=["POST"])
    @admin_required
    def edit_arrival(record_id: int):
        db = get_db()
        existing = get_arrival_record_by_id(db, record_id)
        if not existing:
            flash("Arrival record not found.", "danger")
            return redirect(url_for("manage_arrival"))
        try:
            bus_id = int(request.form.get("bus_id", existing["bus_id"]))
            bus = get_bus_by_id(db, bus_id)
            if not bus:
                raise ValueError("Selected bus does not exist.")
            _, bus_stop, travel_date, sched_time, actual_time = validate_arrival_record_fields(
                bus["bus_number"],
                request.form.get("bus_stop", ""),
                request.form.get("travel_date", ""),
                request.form.get("scheduled_time", ""),
                request.form.get("actual_arrival_time", ""),
            )
            update_arrival_record(db, record_id, bus_id, travel_date, bus_stop, sched_time, actual_time)
            flash("Arrival history record updated.", "success")
        except (ValueError, *DB_INTEGRITY_ERRORS) as exc:
            flash(str(exc), "danger")
        return redirect(url_for("manage_arrival"))

    @app.route("/admin/arrivals/delete/<int:record_id>", methods=["POST"])
    @admin_required
    def remove_arrival(record_id: int):
        db = get_db()
        if not get_arrival_record_by_id(db, record_id):
            flash("Arrival record not found.", "danger")
        else:
            delete_arrival_record(db, record_id)
            flash("Arrival history record deleted.", "success")
        return redirect(url_for("manage_arrival"))

    # --- CSV Upload & Templates ---

    @app.route("/admin/upload", methods=["GET", "POST"])
    @admin_required
    def upload_csv():
        db = get_db()
        upload_report = None
        if request.method == "POST":
            upload_type = request.form.get("upload_type", "").strip()
            csv_file = request.files.get("csv_file")
            upload_report = process_csv_upload(
                db=db,
                file_storage=csv_file,
                upload_type=upload_type,
                upload_folder=app.config["UPLOAD_FOLDER"],
                admin_id=int(g.user["id"]),
            )
            flash(
                upload_report["message"],
                "success" if upload_report["imported"] > 0 and upload_report["rejected"] == 0
                else ("warning" if upload_report["imported"] > 0 else "danger"),
            )

        recent_uploads = get_recent_uploads(db, limit=15)
        return render_template(
            "upload.html",
            upload_report=upload_report,
            recent_uploads=recent_uploads,
        )

    @app.route("/admin/download-template/<template_type>")
    @admin_required
    def download_template(template_type: str):
        if template_type == "crowd":
            filename = "crowd_history.csv"
        elif template_type == "arrival":
            filename = "arrival_history.csv"
        else:
            flash("Unknown CSV template requested.", "danger")
            return redirect(url_for("upload_csv"))
        return send_from_directory(
            app.config["SAMPLE_DATA_FOLDER"], filename, as_attachment=True
        )

    # --- Students & Admin User Management ---

    @app.route("/admin/students")
    @admin_required
    def view_students():
        db = get_db()
        search = request.args.get("search", "").strip()
        students = get_all_students(db, search=search)
        return render_template("students.html", students=students, search=search)

    @app.route("/admin/create-admin", methods=["POST"])
    @admin_required
    def admin_create_admin():
        db = get_db()
        name = request.form.get("name", "")
        email = request.form.get("email", "")
        password = request.form.get("password", "")
        confirm = request.form.get("confirm_password", "")
        if password != confirm:
            flash("Administrator password and confirmation do not match.", "danger")
            return redirect(url_for("view_students"))
        try:
            create_admin_account(db, name, email, password)
            flash(f"New administrator account '{email.lower()}' created.", "success")
        except ValueError as exc:
            flash(str(exc), "danger")
        return redirect(url_for("view_students"))

    # --- Model Performance ---

    @app.route("/admin/model-performance")
    @admin_required
    def model_performance():
        db = get_db()
        evaluation = get_model_performance(db)
        return render_template(
            "model_performance.html",
            evaluation=evaluation,
            evaluation_json=json.dumps(evaluation),
        )

    # ------------------------------------------------------------------
    # ERROR HANDLERS
    # ------------------------------------------------------------------

    @app.errorhandler(403)
    def forbidden_error(error):
        return render_template("errors/403.html"), 403

    @app.errorhandler(404)
    def not_found_error(error):
        return render_template("errors/404.html"), 404

    @app.errorhandler(500)
    def internal_error(error):
        return render_template("errors/500.html"), 500

    return app


app = create_app()


def _interactive_create_admin():
    """Fallback CLI helper when invoked via `python app.py create-admin`."""
    print("=== Create Administrator Account ===")
    name = input("Administrator Name: ").strip()
    email = input("Administrator Email: ").strip()
    password = getpass.getpass("Password (min 8 chars): ")
    confirm = getpass.getpass("Confirm Password: ")
    if password != confirm:
        print("Error: Passwords do not match.")
        sys.exit(1)
    with standalone_db(
        database_url=app.config.get("DATABASE_URL", ""),
        db_path=app.config.get("DATABASE_PATH", ""),
    ) as db:
        try:
            user_id = create_admin_account(db, name, email, password)
            print(f"Administrator created successfully (ID: {user_id}, Email: {email.lower()}).")
        except ValueError as exc:
            print(f"Error: {exc}")
            sys.exit(1)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "create-admin":
        _interactive_create_admin()
    else:
        app.run(
            host=app.config["HOST"],
            port=app.config["PORT"],
            debug=app.config["DEBUG"],
        )
