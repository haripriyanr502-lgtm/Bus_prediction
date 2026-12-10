"""Input validation and normalization helpers."""

from datetime import datetime, date, time
import re
from typing import Optional, Tuple

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
BUS_NUMBER_REGEX = re.compile(r"^[A-Za-z0-9_-]{2,20}$")


def validate_non_empty(value: Optional[str], field_name: str, max_len: int = 120) -> str:
    """Ensure a string field is non-empty and within length limits."""
    cleaned = (value or "").strip()
    if not cleaned:
        raise ValueError(f"{field_name} is required.")
    if len(cleaned) > max_len:
        raise ValueError(f"{field_name} must be at most {max_len} characters.")
    return cleaned


def validate_email(email: Optional[str]) -> str:
    """Validate and normalize an email address."""
    cleaned = validate_non_empty(email, "Email", max_len=150).lower()
    if not EMAIL_REGEX.match(cleaned):
        raise ValueError("Please enter a valid email address.")
    return cleaned


def validate_password(password: Optional[str], min_length: int = 8) -> str:
    """Validate password strength."""
    if not password or len(password) < min_length:
        raise ValueError(f"Password must be at least {min_length} characters long.")
    if len(password) > 128:
        raise ValueError("Password must be at most 128 characters long.")
    return password


def validate_bus_number(bus_number: Optional[str]) -> str:
    """Validate and uppercase a bus number (e.g., BUS01)."""
    cleaned = validate_non_empty(bus_number, "Bus number", max_len=20).upper()
    if not BUS_NUMBER_REGEX.match(cleaned):
        raise ValueError("Bus number must be 2-20 alphanumeric characters, hyphens, or underscores.")
    return cleaned


def parse_date_str(value: Optional[str], field_name: str = "Date") -> str:
    """Parse DD-MM-YYYY, YYYY-MM-DD, or DD/MM/YYYY and return ISO YYYY-MM-DD."""
    cleaned = validate_non_empty(value, field_name, max_len=30)
    for fmt in ("%d-%m-%Y", "%Y-%m-%d", "%d/%m/%Y", "%Y/%m/%d"):
        try:
            parsed = datetime.strptime(cleaned, fmt).date()
            return parsed.strftime("%Y-%m-%d")
        except ValueError:
            continue
    raise ValueError(f"{field_name} '{cleaned}' must be in DD-MM-YYYY or YYYY-MM-DD format.")


def parse_time_str(value: Optional[str], field_name: str = "Time") -> str:
    """Parse 12-hour (08:00 AM) or 24-hour (08:00) time and return 24-hour HH:MM."""
    cleaned = validate_non_empty(value, field_name, max_len=20).upper()
    cleaned = re.sub(r"\s+", " ", cleaned)
    for fmt in ("%I:%M %p", "%I:%M%p", "%H:%M", "%H:%M:%S"):
        try:
            parsed = datetime.strptime(cleaned, fmt).time()
            return parsed.strftime("%H:%M")
        except ValueError:
            continue
    raise ValueError(f"{field_name} '{value}' must be a valid time (e.g., 08:00 AM or 08:00).")


def parse_positive_int(value, field_name: str, minimum: int = 1, maximum: int = 500) -> int:
    """Parse an integer within [minimum, maximum]."""
    try:
        num = int(str(value).strip())
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} must be a whole number.")
    if num < minimum or num > maximum:
        raise ValueError(f"{field_name} must be between {minimum} and {maximum}.")
    return num


def validate_crowd_record_fields(
    bus_number: str,
    route: str,
    travel_date: str,
    travel_time: str,
    passenger_count,
    capacity,
) -> Tuple[str, str, str, str, int, int]:
    """Validate and normalize all fields for a crowd history record."""
    clean_bus = validate_bus_number(bus_number)
    clean_route = validate_non_empty(route, "Route", max_len=100)
    clean_date = parse_date_str(travel_date, "Travel date")
    clean_time = parse_time_str(travel_time, "Travel time")
    clean_capacity = parse_positive_int(capacity, "Capacity", minimum=1, maximum=200)
    clean_passengers = parse_positive_int(
        passenger_count, "Passenger count", minimum=0, maximum=clean_capacity * 2
    )
    return clean_bus, clean_route, clean_date, clean_time, clean_passengers, clean_capacity


def validate_arrival_record_fields(
    bus_number: str,
    bus_stop: str,
    travel_date: str,
    scheduled_time: str,
    actual_arrival_time: str,
) -> Tuple[str, str, str, str, str]:
    """Validate and normalize all fields for an arrival history record."""
    clean_bus = validate_bus_number(bus_number)
    clean_stop = validate_non_empty(bus_stop, "Bus stop", max_len=100)
    clean_date = parse_date_str(travel_date, "Travel date")
    clean_scheduled = parse_time_str(scheduled_time, "Scheduled time")
    clean_actual = parse_time_str(actual_arrival_time, "Actual arrival time")
    return clean_bus, clean_stop, clean_date, clean_scheduled, clean_actual


def time_to_minutes(time_hhmm: str) -> int:
    """Convert HH:MM (24-hour) string to minutes since midnight."""
    parts = time_hhmm.split(":")
    return int(parts[0]) * 60 + int(parts[1])


def compute_delay_minutes(scheduled_hhmm: str, actual_hhmm: str) -> int:
    """Compute signed delay in minutes (actual - scheduled), handling minor midnight wrap."""
    diff = time_to_minutes(actual_hhmm) - time_to_minutes(scheduled_hhmm)
    if diff < -720:
        diff += 1440
    elif diff > 720:
        diff -= 1440
    return diff
