/** Formatting and crowd-category classification helpers. */

import { timeToMinutes } from "./validators.js";

/** Convert YYYY-MM-DD into DD-MM-YYYY for display. */
export function formatDateDisplay(isoDate: string): string {
  if (!isoDate) return "";
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** Convert HH:MM (24-hour) into hh:MM AM/PM for display. */
export function formatTime12h(timeHhmm: string): string {
  if (!timeHhmm) return "";
  const m = timeHhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return timeHhmm;
  const hour24 = Number(m[1]);
  const minute = m[2];
  const meridiem = hour24 >= 12 ? "PM" : "AM";
  let hour12 = hour24 % 12;
  if (hour12 === 0) hour12 = 12;
  return `${String(hour12).padStart(2, "0")}:${minute} ${meridiem}`;
}

/** Add signed minutes to an HH:MM time and return HH:MM (24-hour). */
export function addMinutesToTime(timeHhmm: string, minutesDelta: number): string {
  const total = timeToMinutes(timeHhmm) + Math.round(minutesDelta);
  const wrapped = ((total % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface CrowdClassification {
  percentage: number;
  percentage_clamped: number;
  category: "LOW" | "MODERATE" | "HIGH" | "VERY HIGH";
  badge_class: string;
  bootstrap_color: string;
  description: string;
}

/**
 * Calculate crowd percentage and category according to specification:
 *   - LOW: < 30%
 *   - MODERATE: 30% to 60% (inclusive)
 *   - HIGH: > 60% to 85% (inclusive)
 *   - VERY HIGH: > 85%
 */
export function classifyCrowd(
  passengerCount: number,
  capacity: number
): CrowdClassification {
  const safeCap = Math.max(Math.trunc(capacity), 1);
  const pct = Math.round((passengerCount / safeCap) * 1000) / 10;
  const pctClamped = Math.max(0, Math.min(pct, 100));

  if (pct < 30.0) {
    return {
      percentage: pct,
      percentage_clamped: pctClamped,
      category: "LOW",
      badge_class: "crowd-low",
      bootstrap_color: "success",
      description: "Plenty of seats available.",
    };
  }
  if (pct <= 60.0) {
    return {
      percentage: pct,
      percentage_clamped: pctClamped,
      category: "MODERATE",
      badge_class: "crowd-moderate",
      bootstrap_color: "info",
      description: "Comfortable seating expected with moderate standing.",
    };
  }
  if (pct <= 85.0) {
    return {
      percentage: pct,
      percentage_clamped: pctClamped,
      category: "HIGH",
      badge_class: "crowd-high",
      bootstrap_color: "warning",
      description: "Busy bus expected; limited seating.",
    };
  }
  return {
    percentage: pct,
    percentage_clamped: pctClamped,
    category: "VERY HIGH",
    badge_class: "crowd-very-high",
    bootstrap_color: "danger",
    description:
      "Near or at full capacity; consider an earlier/alternate bus.",
  };
}

export function classifyArrivalEstimate(
  _scheduledHhmm: string,
  predictedHhmm: string,
  delayMinutes: number,
  travelDateIso: string
): [string, string] {
  const now = new Date();
  const todayIso = formatLocalDateIso(now);

  if (travelDateIso === todayIso) {
    const [y, mo, d] = travelDateIso.split("-").map(Number);
    const [hh, mm] = predictedHhmm.split(":").map(Number);
    if (!Number.isNaN(y) && !Number.isNaN(hh)) {
      const predictedDt = new Date(y, mo - 1, d, hh, mm, 0, 0);
      const minutesUntilArrival = (predictedDt.getTime() - now.getTime()) / 60000;
      if (minutesUntilArrival <= 0 && minutesUntilArrival >= -30) {
        return ["ARRIVED", "status-arrived"];
      }
      if (minutesUntilArrival > 0 && minutesUntilArrival <= 10) {
        return ["APPROACHING", "status-approaching"];
      }
    }
  }

  if (delayMinutes > 2) {
    return ["DELAYED", "status-delayed"];
  }
  return ["ON TIME", "status-ontime"];
}

export function formatLocalDateIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatNowSql(): string {
  const now = new Date();
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mi = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${y}-${mo}-${d} ${hh}:${mi}:${ss}`;
}

export function formatNowDisplay(): string {
  const now = new Date();
  const d = String(now.getDate()).padStart(2, "0");
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const y = now.getFullYear();
  const h24 = now.getHours();
  const mi = String(now.getMinutes()).padStart(2, "0");
  const mer = h24 >= 12 ? "PM" : "AM";
  let h12 = h24 % 12;
  if (h12 === 0) h12 = 12;
  return `${d}-${mo}-${y} ${String(h12).padStart(2, "0")}:${mi} ${mer}`;
}
