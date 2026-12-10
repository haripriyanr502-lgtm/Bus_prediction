"""Authentication, session management, CSRF protection, and RBAC decorators."""

from functools import wraps
import hmac
import secrets
from typing import Callable, Optional, Tuple

from flask import abort, current_app, flash, g, redirect, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

from database import get_db
from models import create_user, get_user_by_email, get_user_by_id
from utils.validators import validate_email, validate_non_empty, validate_password


def generate_csrf_token() -> str:
    """Return or create a per-session CSRF token."""
    token = session.get("_csrf_token")
    if not token:
        token = secrets.token_hex(32)
        session["_csrf_token"] = token
    return token


def validate_csrf_request() -> None:
    """Validate CSRF token on state-changing HTTP methods."""
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        session_token = session.get("_csrf_token")
        submitted_token = (
            request.form.get("csrf_token")
            or request.headers.get("X-CSRFToken")
            or ""
        )
        if not session_token or not submitted_token or not hmac.compare_digest(
            str(session_token), str(submitted_token)
        ):
            abort(403)


def load_logged_in_user() -> None:
    """Load the authenticated user object into flask.g for the current request."""
    user_id = session.get("user_id")
    if user_id is None:
        g.user = None
        return
    user = get_user_by_id(get_db(), int(user_id))
    if user is None:
        session.clear()
        g.user = None
    else:
        g.user = dict(user)


def login_user_session(user_row) -> None:
    """Establish a clean authenticated session while preserving CSRF token rotation."""
    session.clear()
    session["user_id"] = int(user_row["id"])
    session["user_role"] = user_row["role"]
    session["user_name"] = user_row["name"]
    session["_csrf_token"] = secrets.token_hex(32)


def logout_user_session() -> None:
    """Clear the active user session."""
    session.clear()


def register_student(name: str, email: str, password: str) -> Tuple[bool, str]:
    """Validate inputs and register a new student account."""
    clean_name = validate_non_empty(name, "Full name", max_len=100)
    clean_email = validate_email(email)
    clean_password = validate_password(password, min_length=8)

    db = get_db()
    if get_user_by_email(db, clean_email):
        return False, "An account with this email address already exists."

    pw_hash = generate_password_hash(clean_password, method="pbkdf2:sha256")
    create_user(db, clean_name, clean_email, pw_hash, role="student")
    return True, "Student account created successfully. You may now log in."


def create_admin_account(db, name: str, email: str, password: str) -> int:
    """Validate and create an administrator account (used by CLI or authenticated admin)."""
    clean_name = validate_non_empty(name, "Administrator name", max_len=100)
    clean_email = validate_email(email)
    clean_password = validate_password(password, min_length=8)

    if get_user_by_email(db, clean_email):
        raise ValueError("An account with this email address already exists.")

    pw_hash = generate_password_hash(clean_password, method="pbkdf2:sha256")
    return create_user(db, clean_name, clean_email, pw_hash, role="admin")


def authenticate_user(email: str, password: str, expected_role: Optional[str] = None):
    """Verify credentials and optional expected role; return user row or None."""
    try:
        clean_email = validate_email(email)
    except ValueError:
        return None
    if not password:
        return None

    user = get_user_by_email(get_db(), clean_email)
    if user is None:
        return None
    if not check_password_hash(user["password_hash"], password):
        return None
    if expected_role and user["role"] != expected_role:
        return None
    return user


def student_required(view: Callable) -> Callable:
    """Decorator allowing only authenticated students."""
    @wraps(view)
    def wrapped_view(*args, **kwargs):
        if g.user is None:
            flash("Please log in as a student to access that page.", "warning")
            return redirect(url_for("student_login"))
        if g.user["role"] != "student":
            abort(403)
        return view(*args, **kwargs)
    return wrapped_view


def admin_required(view: Callable) -> Callable:
    """Decorator allowing only authenticated administrators."""
    @wraps(view)
    def wrapped_view(*args, **kwargs):
        if g.user is None:
            flash("Administrator authentication is required.", "warning")
            return redirect(url_for("admin_login"))
        if g.user["role"] != "admin":
            abort(403)
        return view(*args, **kwargs)
    return wrapped_view
