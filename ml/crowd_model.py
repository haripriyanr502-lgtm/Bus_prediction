"""Machine learning regression and historical-average fallback for bus crowd prediction."""

from datetime import datetime
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from sklearn.model_selection import KFold, cross_val_predict
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from utils.validators import time_to_minutes

MIN_ML_RECORDS = 8
RECOMMENDED_RECORDS = 30


def _prepare_crowd_features(df: pd.DataFrame) -> pd.DataFrame:
    """Extract numeric and categorical features from crowd history records."""
    features = pd.DataFrame()
    features["bus_number"] = df["bus_number"].astype(str).str.upper()
    features["route"] = df["route"].astype(str)
    features["time_minutes"] = df["travel_time"].apply(time_to_minutes)

    dates = pd.to_datetime(df["travel_date"], format="%Y-%m-%d", errors="coerce")
    features["day_of_week"] = dates.dt.day_of_week.fillna(0).astype(int)
    features["is_weekend"] = (features["day_of_week"] >= 5).astype(int)
    features["capacity"] = df["capacity"].astype(int)
    return features


def _build_pipeline(estimator) -> Pipeline:
    """Create preprocessing + regression pipeline."""
    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), ["bus_number", "route"]),
            ("num", StandardScaler(), ["time_minutes", "day_of_week", "is_weekend", "capacity"]),
        ]
    )
    return Pipeline([("preprocessor", preprocessor), ("regressor", estimator)])


def _candidate_estimators() -> Dict[str, Any]:
    return {
        "Random Forest": RandomForestRegressor(
            n_estimators=80, max_depth=6, random_state=42
        ),
        "Gradient Boosting": GradientBoostingRegressor(
            n_estimators=80, max_depth=3, learning_rate=0.08, random_state=42
        ),
        "Ridge Regression": Ridge(alpha=1.0),
    }


def evaluate_crowd_models(df: pd.DataFrame) -> Dict[str, Any]:
    """Compare regression models via K-Fold cross-validation when enough records exist."""
    n_records = len(df)
    if n_records < MIN_ML_RECORDS:
        return {
            "sufficient_data": False,
            "record_count": n_records,
            "min_required": MIN_ML_RECORDS,
            "best_model": "Historical-Average Fallback",
            "models": [],
            "note": (
                f"Only {n_records} crowd record(s) available. At least {MIN_ML_RECORDS} records "
                "are required for cross-validated ML evaluation; using historical-average fallback."
            ),
        }

    X = _prepare_crowd_features(df)
    y = df["passenger_count"].astype(float).values
    n_splits = min(5, n_records)
    cv = KFold(n_splits=n_splits, shuffle=True, random_state=42)

    results: List[Dict[str, Any]] = []
    for name, estimator in _candidate_estimators().items():
        pipe = _build_pipeline(estimator)
        preds = cross_val_predict(pipe, X, y, cv=cv)
        preds = np.clip(preds, 0, None)
        mae = float(mean_absolute_error(y, preds))
        rmse = float(root_mean_squared_error(y, preds))
        results.append(
            {
                "name": name,
                "mae": round(mae, 2),
                "rmse": round(rmse, 2),
                "cv_folds": n_splits,
            }
        )

    results.sort(key=lambda item: (item["mae"], item["rmse"]))
    best_model = results[0]["name"]
    note = (
        f"Evaluated on {n_records} historical crowd record(s) using {n_splits}-fold cross-validation."
    )
    if n_records < RECOMMENDED_RECORDS:
        note += (
            f" Dataset is still small (< {RECOMMENDED_RECORDS} records); treat predictions "
            "as preliminary estimates until more history is collected."
        )

    return {
        "sufficient_data": True,
        "record_count": n_records,
        "min_required": MIN_ML_RECORDS,
        "best_model": best_model,
        "models": results,
        "note": note,
    }


def _historical_average_crowd(
    df: pd.DataFrame, bus_number: str, route: str, capacity: int
) -> Tuple[float, str]:
    """Documented hierarchical historical-average fallback for small datasets."""
    if df.empty:
        return round(capacity * 0.5, 1), "Default Capacity Baseline (No Historical Data)"

    bus_route_df = df[
        (df["bus_number"].str.upper() == bus_number.upper())
        & (df["route"].str.lower() == route.lower())
    ]
    if not bus_route_df.empty:
        return float(bus_route_df["passenger_count"].mean()), "Historical Average (Bus + Route)"

    bus_df = df[df["bus_number"].str.upper() == bus_number.upper()]
    if not bus_df.empty:
        return float(bus_df["passenger_count"].mean()), "Historical Average (Bus Only)"

    route_df = df[df["route"].str.lower() == route.lower()]
    if not route_df.empty:
        return float(route_df["passenger_count"].mean()), "Historical Average (Route Only)"

    return float(df["passenger_count"].mean()), "Historical Average (Fleet Overall)"


def predict_passenger_count(
    df: pd.DataFrame,
    bus_number: str,
    route: str,
    travel_date_iso: str,
    travel_time_hhmm: str,
    capacity: int,
) -> Dict[str, Any]:
    """Predict expected passenger count using the best evaluated Scikit-learn regressor or fallback."""
    eval_summary = evaluate_crowd_models(df)
    matching_count = 0
    if not df.empty:
        matching_count = int(
            ((df["bus_number"].str.upper() == bus_number.upper()) & (df["route"].str.lower() == route.lower())).sum()
        )

    if not eval_summary["sufficient_data"] or matching_count == 0 and len(df) < MIN_ML_RECORDS:
        avg_pax, method_label = _historical_average_crowd(df, bus_number, route, capacity)
        predicted = int(round(max(0.0, min(avg_pax, float(capacity)))))
        return {
            "expected_passengers": predicted,
            "method_used": method_label,
            "dataset_size": len(df),
            "matching_records": matching_count,
            "is_small_dataset": len(df) < RECOMMENDED_RECORDS,
            "evaluation": eval_summary,
        }

    # Train best-evaluated Scikit-learn regression model on all available crowd history
    best_name = eval_summary["best_model"]
    estimator = _candidate_estimators()[best_name]
    pipeline = _build_pipeline(estimator)

    X_train = _prepare_crowd_features(df)
    y_train = df["passenger_count"].astype(float).values
    pipeline.fit(X_train, y_train)

    query_df = pd.DataFrame(
        [
            {
                "bus_number": bus_number.upper(),
                "route": route,
                "travel_date": travel_date_iso,
                "travel_time": travel_time_hhmm,
                "capacity": int(capacity),
            }
        ]
    )
    X_query = _prepare_crowd_features(query_df)
    raw_pred = float(pipeline.predict(X_query)[0])

    # Blend slightly with matching bus+route mean if unseen route/bus or keep model output bounded
    if matching_count == 0:
        fallback_avg, fallback_note = _historical_average_crowd(df, bus_number, route, capacity)
        raw_pred = (raw_pred + fallback_avg) / 2.0
        method_label = f"{best_name} + {fallback_note}"
    else:
        method_label = f"Scikit-learn {best_name}"

    bounded_pred = int(round(max(0.0, min(raw_pred, float(capacity)))))
    return {
        "expected_passengers": bounded_pred,
        "method_used": method_label,
        "dataset_size": len(df),
        "matching_records": matching_count,
        "is_small_dataset": len(df) < RECOMMENDED_RECORDS,
        "evaluation": eval_summary,
    }
