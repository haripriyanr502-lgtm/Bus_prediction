/** High-level prediction service coordinating store queries and ML models. */

import type { TransitStore } from "./store.js";
import {
  evaluateArrivalModels,
  predictArrivalDelay,
} from "./ml/arrivalModel.js";
import {
  evaluateCrowdModels,
  predictPassengerCount,
} from "./ml/crowdModel.js";
import {
  addMinutesToTime,
  classifyArrivalEstimate,
  classifyCrowd,
  formatDateDisplay,
  formatTime12h,
} from "./utils/helpers.js";

export interface CrowdPredictionResult {
  bus_number: string;
  route: string;
  travel_date_iso: string;
  travel_date_display: string;
  travel_time_hhmm: string;
  travel_time_display: string;
  expected_passengers: number;
  bus_capacity: number;
  crowd_percentage: number;
  crowd_percentage_clamped: number;
  crowd_category: "LOW" | "MODERATE" | "HIGH" | "VERY HIGH";
  badge_class: string;
  bootstrap_color: string;
  description: string;
  method_used: string;
  dataset_size: number;
  matching_records: number;
  is_small_dataset: boolean;
  disclaimer: string;
}

export interface ArrivalPredictionResult {
  bus_number: string;
  bus_stop: string;
  route: string;
  travel_date_iso: string;
  travel_date_display: string;
  scheduled_time_hhmm: string;
  scheduled_time_display: string;
  predicted_arrival_hhmm: string;
  predicted_arrival_display: string;
  estimated_delay_minutes: number;
  arrival_status: string;
  status_class: string;
  method_used: string;
  dataset_size: number;
  matching_records: number;
  is_small_dataset: boolean;
  gps_notice: string;
}

export function runCrowdPrediction(
  store: TransitStore,
  busNumber: string,
  route: string,
  travelDateIso: string,
  travelTimeHhmm: string
): CrowdPredictionResult {
  const bus = store.getBusByNumber(busNumber);
  const capacity = bus ? bus.capacity : 50;

  const dataset = store.getCrowdDataset();
  const mlResult = predictPassengerCount(
    dataset,
    busNumber,
    route,
    travelDateIso,
    travelTimeHhmm,
    capacity
  );

  const crowdInfo = classifyCrowd(mlResult.expected_passengers, capacity);
  return {
    bus_number: busNumber.toUpperCase(),
    route,
    travel_date_iso: travelDateIso,
    travel_date_display: formatDateDisplay(travelDateIso),
    travel_time_hhmm: travelTimeHhmm,
    travel_time_display: formatTime12h(travelTimeHhmm),
    expected_passengers: mlResult.expected_passengers,
    bus_capacity: capacity,
    crowd_percentage: crowdInfo.percentage,
    crowd_percentage_clamped: crowdInfo.percentage_clamped,
    crowd_category: crowdInfo.category,
    badge_class: crowdInfo.badge_class,
    bootstrap_color: crowdInfo.bootstrap_color,
    description: crowdInfo.description,
    method_used: mlResult.method_used,
    dataset_size: mlResult.dataset_size,
    matching_records: mlResult.matching_records,
    is_small_dataset: mlResult.is_small_dataset,
    disclaimer:
      "Prediction based on historical transportation data. Actual occupancy may vary.",
  };
}

export function runArrivalPrediction(
  store: TransitStore,
  busNumber: string,
  busStop: string,
  travelDateIso: string,
  scheduledTimeHhmm: string
): ArrivalPredictionResult {
  const bus = store.getBusByNumber(busNumber);
  const route = bus ? bus.route : busStop;

  const dataset = store.getArrivalDataset();
  const mlResult = predictArrivalDelay(
    dataset,
    busNumber,
    busStop,
    route,
    travelDateIso,
    scheduledTimeHhmm
  );

  const delayMin = mlResult.predicted_delay_minutes;
  const predictedHhmm = addMinutesToTime(scheduledTimeHhmm, delayMin);
  const [statusLabel, statusClass] = classifyArrivalEstimate(
    scheduledTimeHhmm,
    predictedHhmm,
    delayMin,
    travelDateIso
  );

  return {
    bus_number: busNumber.toUpperCase(),
    bus_stop: busStop,
    route,
    travel_date_iso: travelDateIso,
    travel_date_display: formatDateDisplay(travelDateIso),
    scheduled_time_hhmm: scheduledTimeHhmm,
    scheduled_time_display: formatTime12h(scheduledTimeHhmm),
    predicted_arrival_hhmm: predictedHhmm,
    predicted_arrival_display: formatTime12h(predictedHhmm),
    estimated_delay_minutes: delayMin,
    arrival_status: statusLabel,
    status_class: statusClass,
    method_used: mlResult.method_used,
    dataset_size: mlResult.dataset_size,
    matching_records: mlResult.matching_records,
    is_small_dataset: mlResult.is_small_dataset,
    gps_notice:
      "Estimated arrival calculated from historical schedule and delay records. " +
      "No live GPS hardware feed is connected.",
  };
}

export function getModelPerformance(store: TransitStore) {
  return {
    crowd: evaluateCrowdModels(store.getCrowdDataset()),
    arrival: evaluateArrivalModels(store.getArrivalDataset()),
  };
}
