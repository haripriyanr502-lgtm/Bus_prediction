/** Machine learning regression and historical-average fallback for bus crowd prediction. */

import type { CrowdFeatureRow } from "../store.js";
import { timeToMinutes } from "../utils/validators.js";
import {
  crossValPredict,
  getIsoDayOfWeek,
  GradientBoostingRegressor,
  meanAbsoluteError,
  RandomForestRegressor,
  RidgeRegressor,
  rootMeanSquaredError,
  TabularPreprocessor,
  type Regressor,
  type TabularSample,
} from "./regressors.js";

export const MIN_ML_RECORDS = 8;
export const RECOMMENDED_RECORDS = 30;

export interface ModelMetric {
  name: string;
  mae: number;
  rmse: number;
  cv_folds: number;
}

export interface ModelEvaluationSummary {
  sufficient_data: boolean;
  record_count: number;
  min_required: number;
  best_model: string;
  models: ModelMetric[];
  note: string;
}

function toCrowdSample(row: {
  bus_number: string;
  route: string;
  travel_date: string;
  travel_time: string;
  capacity: number;
}): TabularSample {
  const dow = getIsoDayOfWeek(row.travel_date);
  return {
    categorical: [row.bus_number.toUpperCase(), row.route],
    numeric: [
      timeToMinutes(row.travel_time),
      dow,
      dow >= 5 ? 1 : 0,
      row.capacity,
    ],
  };
}

function candidateFactories(): Record<string, () => Regressor> {
  return {
    "Random Forest": () => new RandomForestRegressor(40, 6, 42),
    "Gradient Boosting": () => new GradientBoostingRegressor(40, 3, 0.08, 42),
    "Ridge Regression": () => new RidgeRegressor(1.0),
  };
}

export function evaluateCrowdModels(
  rows: CrowdFeatureRow[]
): ModelEvaluationSummary {
  const nRecords = rows.length;
  if (nRecords < MIN_ML_RECORDS) {
    return {
      sufficient_data: false,
      record_count: nRecords,
      min_required: MIN_ML_RECORDS,
      best_model: "Historical-Average Fallback",
      models: [],
      note:
        `Only ${nRecords} crowd record(s) available. At least ${MIN_ML_RECORDS} records ` +
        "are required for cross-validated ML evaluation; using historical-average fallback.",
    };
  }

  const samples = rows.map(toCrowdSample);
  const y = rows.map((r) => r.passenger_count);
  const nSplits = Math.min(5, nRecords);

  const results: ModelMetric[] = [];
  for (const [name, factory] of Object.entries(candidateFactories())) {
    const rawPreds = crossValPredict(samples, y, nSplits, factory, 42);
    const preds = rawPreds.map((v) => Math.max(0, v));
    const mae = meanAbsoluteError(y, preds);
    const rmse = rootMeanSquaredError(y, preds);
    results.push({
      name,
      mae: Math.round(mae * 100) / 100,
      rmse: Math.round(rmse * 100) / 100,
      cv_folds: nSplits,
    });
  }

  results.sort((a, b) => a.mae - b.mae || a.rmse - b.rmse);
  const bestModel = results[0].name;
  let note = `Evaluated on ${nRecords} historical crowd record(s) using ${nSplits}-fold cross-validation.`;
  if (nRecords < RECOMMENDED_RECORDS) {
    note +=
      ` Dataset is still small (< ${RECOMMENDED_RECORDS} records); treat predictions ` +
      "as preliminary estimates until more history is collected.";
  }

  return {
    sufficient_data: true,
    record_count: nRecords,
    min_required: MIN_ML_RECORDS,
    best_model: bestModel,
    models: results,
    note,
  };
}

function historicalAverageCrowd(
  rows: CrowdFeatureRow[],
  busNumber: string,
  route: string,
  capacity: number
): [number, string] {
  if (rows.length === 0) {
    return [
      Math.round(capacity * 0.5 * 10) / 10,
      "Default Capacity Baseline (No Historical Data)",
    ];
  }

  const upperBus = busNumber.toUpperCase();
  const lowerRoute = route.toLowerCase();

  const busRoute = rows.filter(
    (r) =>
      r.bus_number.toUpperCase() === upperBus &&
      r.route.toLowerCase() === lowerRoute
  );
  if (busRoute.length > 0) {
    const avg =
      busRoute.reduce((s, r) => s + r.passenger_count, 0) / busRoute.length;
    return [avg, "Historical Average (Bus + Route)"];
  }

  const busOnly = rows.filter((r) => r.bus_number.toUpperCase() === upperBus);
  if (busOnly.length > 0) {
    const avg =
      busOnly.reduce((s, r) => s + r.passenger_count, 0) / busOnly.length;
    return [avg, "Historical Average (Bus Only)"];
  }

  const routeOnly = rows.filter((r) => r.route.toLowerCase() === lowerRoute);
  if (routeOnly.length > 0) {
    const avg =
      routeOnly.reduce((s, r) => s + r.passenger_count, 0) / routeOnly.length;
    return [avg, "Historical Average (Route Only)"];
  }

  const overall = rows.reduce((s, r) => s + r.passenger_count, 0) / rows.length;
  return [overall, "Historical Average (Fleet Overall)"];
}

export function predictPassengerCount(
  rows: CrowdFeatureRow[],
  busNumber: string,
  route: string,
  travelDateIso: string,
  travelTimeHhmm: string,
  capacity: number
) {
  const evalSummary = evaluateCrowdModels(rows);
  const upperBus = busNumber.toUpperCase();
  const lowerRoute = route.toLowerCase();
  const matchingCount = rows.filter(
    (r) =>
      r.bus_number.toUpperCase() === upperBus &&
      r.route.toLowerCase() === lowerRoute
  ).length;

  if (!evalSummary.sufficient_data) {
    const [avgPax, methodLabel] = historicalAverageCrowd(
      rows,
      busNumber,
      route,
      capacity
    );
    const predicted = Math.round(Math.max(0, Math.min(avgPax, capacity)));
    return {
      expected_passengers: predicted,
      method_used: methodLabel,
      dataset_size: rows.length,
      matching_records: matchingCount,
      is_small_dataset: rows.length < RECOMMENDED_RECORDS,
      evaluation: evalSummary,
    };
  }

  const bestName = evalSummary.best_model;
  const model = candidateFactories()[bestName]();
  const preprocessor = new TabularPreprocessor();
  const XTrain = preprocessor.fitTransform(rows.map(toCrowdSample));
  const yTrain = rows.map((r) => r.passenger_count);
  model.fit(XTrain, yTrain);

  const XQuery = preprocessor.transform([
    toCrowdSample({
      bus_number: upperBus,
      route,
      travel_date: travelDateIso,
      travel_time: travelTimeHhmm,
      capacity,
    }),
  ]);
  let rawPred = model.predict(XQuery)[0];

  let methodLabel: string;
  if (matchingCount === 0) {
    const [fallbackAvg, fallbackNote] = historicalAverageCrowd(
      rows,
      busNumber,
      route,
      capacity
    );
    rawPred = (rawPred + fallbackAvg) / 2.0;
    methodLabel = `${bestName} + ${fallbackNote}`;
  } else {
    methodLabel = `ML Regression (${bestName})`;
  }

  const boundedPred = Math.round(Math.max(0, Math.min(rawPred, capacity)));
  return {
    expected_passengers: boundedPred,
    method_used: methodLabel,
    dataset_size: rows.length,
    matching_records: matchingCount,
    is_small_dataset: rows.length < RECOMMENDED_RECORDS,
    evaluation: evalSummary,
  };
}
