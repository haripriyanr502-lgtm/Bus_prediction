"""Transactional CSV upload validator and importer for crowd and arrival histories."""

import csv
import io
import os
from pathlib import Path
from typing import Any, Dict, List

from werkzeug.utils import secure_filename

from database import DB_INTEGRITY_ERRORS, DBConnection

from models import (
    create_arrival_record,
    create_crowd_record,
    get_or_create_bus_in_tx,
    log_upload,
)
from utils.validators import (
    validate_arrival_record_fields,
    validate_crowd_record_fields,
)

CROWD_REQUIRED_COLUMNS = [
    "bus_number",
    "route",
    "travel_date",
    "travel_time",
    "passenger_count",
    "capacity",
]

ARRIVAL_REQUIRED_COLUMNS = [
    "bus_number",
    "bus_stop",
    "travel_date",
    "scheduled_time",
    "actual_arrival_time",
]


def is_allowed_csv(filename: str) -> bool:
    """Check if filename has a .csv extension."""
    return bool(filename) and "." in filename and filename.rsplit(".", 1)[1].lower() == "csv"


def process_csv_upload(
    db: DBConnection,
    file_storage,
    upload_type: str,
    upload_folder: str,
    admin_id: int,
) -> Dict[str, Any]:
    """
    Validate, parse, and transactionally append a CSV upload without overwriting existing data.
    Returns summary dict with status, counts, and row-level error messages.
    """
    if upload_type not in ("crowd", "arrival"):
        return {
            "success": False,
            "message": "Invalid upload type specified.",
            "imported": 0,
            "rejected": 0,
            "errors": ["Upload type must be 'crowd' or 'arrival'."],
        }

    if file_storage is None or not file_storage.filename:
        return {
            "success": False,
            "message": "Please select a CSV file to upload.",
            "imported": 0,
            "rejected": 0,
            "errors": ["No file selected."],
        }

    safe_name = secure_filename(file_storage.filename)
    if not is_allowed_csv(safe_name):
        return {
            "success": False,
            "message": "Invalid file extension. Only .csv files are accepted.",
            "imported": 0,
            "rejected": 0,
            "errors": [f"Rejected file '{safe_name}': expected .csv extension."],
        }

    raw_bytes = file_storage.read()
    if not raw_bytes:
        return {
            "success": False,
            "message": "The uploaded CSV file is empty.",
            "imported": 0,
            "rejected": 0,
            "errors": ["Uploaded file has 0 bytes."],
        }

    try:
        text_content = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        return {
            "success": False,
            "message": "CSV file must be UTF-8 encoded.",
            "imported": 0,
            "rejected": 0,
            "errors": ["Unable to decode file as UTF-8 text."],
        }

    reader = csv.DictReader(io.StringIO(text_content))
    if not reader.fieldnames:
        return {
            "success": False,
            "message": "CSV header row is missing.",
            "imported": 0,
            "rejected": 0,
            "errors": ["Could not read CSV headers."],
        }

    normalized_headers = [h.strip() for h in reader.fieldnames if h is not None]
    required = CROWD_REQUIRED_COLUMNS if upload_type == "crowd" else ARRIVAL_REQUIRED_COLUMNS
    missing_cols = [col for col in required if col not in normalized_headers]
    if missing_cols:
        return {
            "success": False,
            "message": f"Missing required CSV column(s): {', '.join(missing_cols)}.",
            "imported": 0,
            "rejected": 0,
            "errors": [f"Expected columns: {', '.join(required)}"],
        }

    rows = list(reader)
    if not rows:
        return {
            "success": False,
            "message": "CSV file contains headers but no data rows.",
            "imported": 0,
            "rejected": 0,
            "errors": ["No records found in CSV file."],
        }

    # Save uploaded CSV audit copy
    Path(upload_folder).mkdir(parents=True, exist_ok=True)
    saved_path = os.path.join(upload_folder, safe_name)
    with open(saved_path, "wb") as out_file:
        out_file.write(raw_bytes)

    imported_count = 0
    rejected_count = 0
    errors: List[str] = []

    # Use SAVEPOINT so partial valid rows can still commit cleanly or full rollback on unexpected DB errors
    try:
        db.execute("SAVEPOINT csv_batch")
        for idx, raw_row in enumerate(rows, start=2):
            row = {(k.strip() if k else ""): (v.strip() if isinstance(v, str) else "") for k, v in raw_row.items()}
            db.execute("SAVEPOINT csv_row")
            try:
                if upload_type == "crowd":
                    bus_no, route, t_date, t_time, pax, cap = validate_crowd_record_fields(
                        row.get("bus_number", ""),
                        row.get("route", ""),
                        row.get("travel_date", ""),
                        row.get("travel_time", ""),
                        row.get("passenger_count", ""),
                        row.get("capacity", ""),
                    )
                    bus_id = get_or_create_bus_in_tx(db, bus_no, route, cap)
                    create_crowd_record(db, bus_id, t_date, t_time, pax, cap, commit=False)
                else:
                    bus_no, stop, t_date, sched, actual = validate_arrival_record_fields(
                        row.get("bus_number", ""),
                        row.get("bus_stop", ""),
                        row.get("travel_date", ""),
                        row.get("scheduled_time", ""),
                        row.get("actual_arrival_time", ""),
                    )
                    # Default capacity 50 if bus does not exist yet
                    bus_id = get_or_create_bus_in_tx(db, bus_no, stop, 50)
                    create_arrival_record(db, bus_id, t_date, stop, sched, actual, commit=False)
                db.execute("RELEASE SAVEPOINT csv_row")
                imported_count += 1
            except (ValueError, *DB_INTEGRITY_ERRORS) as row_err:
                db.execute("ROLLBACK TO SAVEPOINT csv_row")
                db.execute("RELEASE SAVEPOINT csv_row")
                rejected_count += 1
                errors.append(f"Row {idx}: {row_err}")

        db.execute("RELEASE SAVEPOINT csv_batch")
        db.commit()
    except Exception as exc:
        db.execute("ROLLBACK TO SAVEPOINT csv_batch")
        db.execute("RELEASE SAVEPOINT csv_batch")
        db.rollback()
        return {
            "success": False,
            "message": f"Transaction failed; existing data preserved. ({exc})",
            "imported": 0,
            "rejected": len(rows),
            "errors": [str(exc)],
        }

    log_upload(
        db=db,
        filename=safe_name,
        upload_type=upload_type,
        successful_records=imported_count,
        rejected_records=rejected_count,
        admin_id=admin_id,
    )

    return {
        "success": imported_count > 0,
        "message": f"Processed {len(rows)} row(s): {imported_count} imported, {rejected_count} rejected.",
        "imported": imported_count,
        "rejected": rejected_count,
        "errors": errors,
    }
