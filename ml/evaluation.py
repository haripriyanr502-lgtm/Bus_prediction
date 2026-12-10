"""Unified model evaluation helper for the administrator dashboard and performance page."""

import sqlite3
from typing import Any, Dict

from ml.arrival_model import evaluate_arrival_models
from ml.crowd_model import evaluate_crowd_models
from models import get_arrival_dataframe, get_crowd_dataframe


def compute_all_model_evaluations(db: sqlite3.Connection) -> Dict[str, Any]:
    """Run real cross-validated model evaluation on current SQLite datasets."""
    crowd_df = get_crowd_dataframe(db)
    arrival_df = get_arrival_dataframe(db)

    crowd_eval = evaluate_crowd_models(crowd_df)
    arrival_eval = evaluate_arrival_models(arrival_df)

    return {
        "crowd": crowd_eval,
        "arrival": arrival_eval,
    }
