"""Formatting and crowd-category classification helpers."""

from datetime import datetime, timedelta
from typing import Dict, Tuple


def format_date_display(iso_date: str) -> str:
    """Convert YYYY-MM-DD into DD-MM-YYYY for display."""
    if not iso_date:
        return ""
    try:
        return datetime.strptime(iso_date, "%Y-%m-%d").strftime("%d-%m-%Y")
    except ValueError:
        return iso_date


def format_time_12h(time_hhmm: str) -> str:
    """Convert HH:MM (24-hour) into hh:MM AM/PM for display."""
    if not time_hhmm:
        return ""
    try:
        return datetime.strptime(time_hhmm, "%H:%M").strftime("%I:%M %p")
    except ValueError:
        return time_hhmm


def add_minutes_to_time(time_hhmm: str, minutes_delta: float) -> str:
    """Add signed minutes to an HH:MM time and return HH:MM (24-hour)."""
    base = datetime.strptime(time_hhmm, "%H:%M")
    updated = base + timedelta(minutes=round(minutes_delta))
    return updated.strftime("%H:%M")


def classify_crowd(passenger_count: float, capacity: int) -> Dict[str, object]:
    """
    Calculate crowd percentage and category according to specification:
      - LOW: < 30%
      - MODERATE: 30% to 60% (inclusive)
      - HIGH: > 60% to 85% (inclusive)
      - VERY HIGH: > 85%
    """
    safe_cap = max(int(capacity), 1)
    pct = round((float(passenger_count) / safe_cap) * 100.0, 1)
    pct_clamped = max(0.0, min(pct, 100.0))

    if pct < 30.0:
        category = "LOW"
        badge_class = "crowd-low"
        bootstrap_color = "success"
        description = "Plenty of seats available."
    elif pct <= 60.0:
        category = "MODERATE"
        badge_class = "crowd-moderate"
        bootstrap_color = "info"
        description = "Comfortable seating expected with moderate standing."
    elif pct <= 85.0:
        category = "HIGH"
        badge_class = "crowd-high"
        bootstrap_color = "warning"
        description = "Busy bus expected; limited seating."
    else:
        category = "VERY HIGH"
        badge_class = "crowd-very-high"
        bootstrap_color = "danger"
        description = "Near or at full capacity; consider an earlier/alternate bus."

    return {
        "percentage": pct,
        "percentage_clamped": pct_clamped,
        "category": category,
        "badge_class": badge_class,
        "bootstrap_color": bootstrap_color,
        "description": description,
    }


def classify_arrival_estimate(
    scheduled_hhmm: str,
    predicted_hhmm: str,
    delay_minutes: float,
    travel_date_iso: str,
) -> Tuple[str, str]:
    """
    Determine an honest, non-simulated arrival status label and CSS badge class
    based on predicted delay and whether the scheduled time is in the past/near-now/future.
    Note: Does NOT fabricate live GPS tracking.
    """
    now = datetime.now()
    try:
        predicted_dt = datetime.strptime(f"{travel_date_iso} {predicted_hhmm}", "%Y-%m-%d %H:%M")
        minutes_until_arrival = (predicted_dt - now).total_seconds() / 60.0
    except ValueError:
        minutes_until_arrival = 999.0

    # If the selected travel date/time is today and within the arrival window
    if travel_date_iso == now.strftime("%Y-%m-%d"):
        if minutes_until_arrival <= 0 and minutes_until_arrival >= -30:
            return "ARRIVED", "status-arrived"
        if 0 < minutes_until_arrival <= 10:
            return "APPROACHING", "status-approaching"

    if delay_minutes > 2:
        return "DELAYED", "status-delayed"
    return "ON TIME", "status-ontime"
