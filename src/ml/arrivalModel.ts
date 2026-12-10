/** Machine learning regression and historical-average fallback for bus arrival delay prediction. */

import type { ArrivalFeatureRow } from "../store.js";
import { timeToMinutes } from "../utils/validators.js";
import {
  MIN_ML_RECORDS,
  RECOMMENDED_RECORDS,
  type ModelEvaluationSummary,
  type ModelMetric,
} from "./crowdModel.js";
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

function toArrivalSample(row: {
  bus_number: string;
  bus_stop: string;
  route: string;
  travel_date: string;
  scheduled_time: string;
}): TabularSample {
  const dow = getIsoDayOfWeek(row.travel_date);
  return {
    categorical: [row.bus_number.toUpperCase(), row.bus_stop, row.route],
    numeric: [timeToMinutes(row.scheduled_time), dow, dow >= 5 ? 1 : 0],
  };
}

function candidateFactories(): Record<string, () => Regressor> {
  return {
    "Random Forest": () => new RandomForestRegressor(40, 6, 42),
    "Gradient Boosting": () => new GradientBoostingRegressor(40, 3, 0.08, 42),
    "Ridge Regression": () => new RidgeRegressor(1.0),
  };
}

export function evaluateArrivalModels(
  rows: ArrivalFeatureRow[]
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
        `Only ${nRecords} arrival record(s) available. At least ${MIN_ML_RECORDS} records ` +
        "are required for cross-validated ML evaluation; using historical-average fallback.",
    };
  }

  const samples = rows.map(toArrivalSample);
  const y = rows.map((r) => r.delay_minutes);
  const nSplits = Math.min(5, nRecords);

  const results: ModelMetric[] = [];
  for (const [name, factory] of Object.entries(candidateFactories())) {
    const preds = crossValPredict(samples, y, nSplits, factory, 42);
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
  let note = `Evaluated on ${nRecords} historical arrival record(s) using ${nSplits}-fold cross-validation.`;
  if (nRecords < RECOMMENDED_RECORDS) {
    note +=
      ` Dataset is still small (< ${RECOMMENDED_RECORDS} records); treat delay estimates ` +
      "as preliminary approximations.";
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

function historicalAverageDelay(
  rows: ArrivalFeatureRow[],
  busNumber: string,
  busStop: string
): [number, string] {
  if (rows.length === 0) {
    return [0.0, "Zero-Delay Baseline (No Historical Data)"];
  }

  const upperBus = busNumber.toUpperCase();
  const lowerStop = busStop.toLowerCase();

  const pair = rows.filter(
    (r) =>
      r.bus_number.toUpperCase() === upperBus &&
      r.bus_stop.toLowerCase() === lowerStop
  );
  if (pair.length > 0) {
    const avg = pair.reduce((s, r) => s + r.delay_minutes, 0) / pair.length;
    return [avg, "Historical Average (Bus + Stop)"];
  }

  const stopOnly = rows.filter((r) => r.bus_stop.toLowerCase() === lowerStop);
  if (stopOnly.length > 0) {
    const avg =
      stopOnly.reduce((s, r) => s + r.delay_minutes, 0) / stopOnly.length;
    return [avg, "Historical Average (Stop Only)"];
  }

  const busOnly = rows.filter((r) => r.bus_number.toUpperCase() === upperBus);
  if (busOnly.length > 0) {
    const avg =
      busOnly.reduce((s, r) => s + r.delay_minutes, 0) / busOnly.length;
    return [avg, "Historical Average (Bus Only)"];
  }

  const overall = rows.reduce((s, r) => s + r.delay_minutes, 0) / rows.length;
  return [overall, "Historical Average (Fleet Overall)"];
}

export function predictArrivalDelay(
  rows: ArrivalFeatureRow[],
  busNumber: string,
  busStop: string,
  route: string,
  travelDateIso: string,
  scheduledTimeHhmm: string
) {
  const evalSummary = evaluateArrivalModels(rows);
  const upperBus = busNumber.toUpperCase();
  const lowerStop = busStop.toLowerCase();
  const matchingCount = rows.filter(
    (r) =>
      r.bus_number.toUpperCase() === upperBus &&
      r.bus_stop.toLowerCase() === lowerStop
  ).length;

  if (!evalSummary.sufficient_data) {
    const [avgDelay, methodLabel] = historicalAverageDelay(
      rows,
      busNumber,
      busStop
    );
    return {
      predicted_delay_minutes: Math.round(avgDelay),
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
  const XTrain = preprocessor.fitTransform(rows.map(toArrivalSample));
  const yTrain = rows.map((r) => r.delay_minutes);
  model.fit(XTrain, yTrain);

  const XQuery = preprocessor.transform([
    toArrivalSample({
      bus_number: upperBus,
      bus_stop: busStop,
      route,
      travel_date: travelDateIso,
      scheduled_time: scheduledTimeHhmm,
    }),
  ]);
  let rawDelay = model.predict(XQuery)[0];

  let methodLabel: string;
  if (matchingCount === 0) {
    const [fallbackDelay, fallbackNote] = historicalAverageDelay(
      rows,
      busNumber,
      busStop
    );
    rawDelay = (rawDelay + fallbackDelay) / 2.0;
    methodLabel = `${bestName} + ${fallbackNote}`;
  } else {
    methodLabel = `ML Regression (${bestName})`;
  }

  const boundedDelay = Math.round(Math.max(-60, Math.min(rawDelay, 60)));
  return {
    predicted_delay_minutes: boundedDelay,
    method_used: methodLabel,
    dataset_size: rows.length,
    matching_records: matchingCount,
    is_small_dataset: rows.length < RECOMMENDED_RECORDS,
    evaluation: evalSummary,
  };
}
