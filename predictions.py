"""High-level prediction service coordinating database queries and ML models."""

from typing import Any, Dict

from database import DBConnection

from ml.arrival_model import predict_arrival_delay
from ml.crowd_model import predict_passenger_count
from ml.evaluation import compute_all_model_evaluations
from models import get_arrival_dataframe, get_bus_by_number, get_crowd_dataframe
from utils.helpers import (
    add_minutes_to_time,
    classify_arrival_estimate,
    classify_crowd,
    format_date_display,
    format_time_12h,
)


def run_crowd_prediction(
    db: DBConnection,
    bus_number: str,
    route: str,
    travel_date_iso: str,
    travel_time_hhmm: str,
) -> Dict[str, Any]:
    """Generate a complete crowd prediction result for the UI and API."""
    bus = get_bus_by_number(db, bus_number)
    capacity = int(bus["capacity"]) if bus else 50

    df = get_crowd_dataframe(db)
    ml_result = predict_passenger_count(
        df=df,
        bus_number=bus_number,
        route=route,
        travel_date_iso=travel_date_iso,
        travel_time_hhmm=travel_time_hhmm,
        capacity=capacity,
    )

    crowd_info = classify_crowd(ml_result["expected_passengers"], capacity)
    return {
        "bus_number": bus_number.upper(),
        "route": route,
        "travel_date_iso": travel_date_iso,
        "travel_date_display": format_date_display(travel_date_iso),
        "travel_time_hhmm": travel_time_hhmm,
        "travel_time_display": format_time_12h(travel_time_hhmm),
        "expected_passengers": ml_result["expected_passengers"],
        "bus_capacity": capacity,
        "crowd_percentage": crowd_info["percentage"],
        "crowd_percentage_clamped": crowd_info["percentage_clamped"],
        "crowd_category": crowd_info["category"],
        "badge_class": crowd_info["badge_class"],
        "bootstrap_color": crowd_info["bootstrap_color"],
        "description": crowd_info["description"],
        "method_used": ml_result["method_used"],
        "dataset_size": ml_result["dataset_size"],
        "matching_records": ml_result["matching_records"],
        "is_small_dataset": ml_result["is_small_dataset"],
        "disclaimer": "Prediction based on historical transportation data. Actual occupancy may vary.",
    }


def run_arrival_prediction(
    db: DBConnection,
    bus_number: str,
    bus_stop: str,
    travel_date_iso: str,
    scheduled_time_hhmm: str,
) -> Dict[str, Any]:
    """Generate a complete bus arrival time & delay prediction result."""
    bus = get_bus_by_number(db, bus_number)
    route = bus["route"] if bus else bus_stop

    df = get_arrival_dataframe(db)
    ml_result = predict_arrival_delay(
        df=df,
        bus_number=bus_number,
        bus_stop=bus_stop,
        route=route,
        travel_date_iso=travel_date_iso,
        scheduled_time_hhmm=scheduled_time_hhmm,
    )

    delay_min = ml_result["predicted_delay_minutes"]
    predicted_hhmm = add_minutes_to_time(scheduled_time_hhmm, delay_min)
    status_label, status_class = classify_arrival_estimate(
        scheduled_hhmm=scheduled_time_hhmm,
        predicted_hhmm=predicted_hhmm,
        delay_minutes=delay_min,
        travel_date_iso=travel_date_iso,
    )

    return {
        "bus_number": bus_number.upper(),
        "bus_stop": bus_stop,
        "route": route,
        "travel_date_iso": travel_date_iso,
        "travel_date_display": format_date_display(travel_date_iso),
        "scheduled_time_hhmm": scheduled_time_hhmm,
        "scheduled_time_display": format_time_12h(scheduled_time_hhmm),
        "predicted_arrival_hhmm": predicted_hhmm,
        "predicted_arrival_display": format_time_12h(predicted_hhmm),
        "estimated_delay_minutes": delay_min,
        "arrival_status": status_label,
        "status_class": status_class,
        "method_used": ml_result["method_used"],
        "dataset_size": ml_result["dataset_size"],
        "matching_records": ml_result["matching_records"],
        "is_small_dataset": ml_result["is_small_dataset"],
        "gps_notice": (
            "Estimated arrival calculated from historical schedule and delay records. "
            "No live GPS hardware feed is connected."
        ),
    }


def get_model_performance(db: DBConnection) -> Dict[str, Any]:
    """Return evaluation report for all prediction models."""
    return compute_all_model_evaluations(db)
