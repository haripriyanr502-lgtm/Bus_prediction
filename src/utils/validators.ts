/** Input validation and normalization helpers. */

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const BUS_NUMBER_REGEX = /^[A-Za-z0-9_-]{2,20}$/;

export function validateNonEmpty(
  value: string | undefined | null,
  fieldName: string,
  maxLen = 120
): string {
  const cleaned = (value ?? "").trim();
  if (!cleaned) {
    throw new Error(`${fieldName} is required.`);
  }
  if (cleaned.length > maxLen) {
    throw new Error(`${fieldName} must be at most ${maxLen} characters.`);
  }
  return cleaned;
}

export function validateEmail(email: string | undefined | null): string {
  const cleaned = validateNonEmpty(email, "Email", 150).toLowerCase();
  if (!EMAIL_REGEX.test(cleaned)) {
    throw new Error("Please enter a valid email address.");
  }
  return cleaned;
}

export function validatePassword(
  password: string | undefined | null,
  minLength = 8
): string {
  if (!password || password.length < minLength) {
    throw new Error(`Password must be at least ${minLength} characters long.`);
  }
  if (password.length > 128) {
    throw new Error("Password must be at most 128 characters long.");
  }
  return password;
}

export function validateBusNumber(busNumber: string | undefined | null): string {
  const cleaned = validateNonEmpty(busNumber, "Bus number", 20).toUpperCase();
  if (!BUS_NUMBER_REGEX.test(cleaned)) {
    throw new Error(
      "Bus number must be 2-20 alphanumeric characters, hyphens, or underscores."
    );
  }
  return cleaned;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** Parse DD-MM-YYYY, YYYY-MM-DD, DD/MM/YYYY, or YYYY/MM/DD and return ISO YYYY-MM-DD. */
export function parseDateStr(
  value: string | undefined | null,
  fieldName = "Date"
): string {
  const cleaned = validateNonEmpty(value, fieldName, 30);

  // YYYY-MM-DD or YYYY/MM/DD
  let m = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // DD-MM-YYYY or DD/MM/YYYY
  m = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = Number(m[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  throw new Error(
    `${fieldName} '${cleaned}' must be in DD-MM-YYYY or YYYY-MM-DD format.`
  );
}

/** Parse 12-hour (08:00 AM) or 24-hour (08:00 / 08:00:00) time and return 24-hour HH:MM. */
export function parseTimeStr(
  value: string | undefined | null,
  fieldName = "Time"
): string {
  const cleaned = validateNonEmpty(value, fieldName, 20)
    .toUpperCase()
    .replace(/\s+/g, " ");

  // 12-hour format with AM/PM
  let m = cleaned.match(/^(\d{1,2}):(\d{2})\s?(AM|PM)$/);
  if (m) {
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const meridiem = m[3];
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      if (meridiem === "AM") {
        hour = hour === 12 ? 0 : hour;
      } else {
        hour = hour === 12 ? 12 : hour + 12;
      }
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }

  // 24-hour HH:MM or HH:MM:SS
  m = cleaned.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    const sec = m[3] !== undefined ? Number(m[3]) : 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && sec >= 0 && sec <= 59) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    }
  }

  throw new Error(
    `${fieldName} '${value}' must be a valid time (e.g., 08:00 AM or 08:00).`
  );
}

export function parsePositiveInt(
  value: unknown,
  fieldName: string,
  minimum = 1,
  maximum = 500
): number {
  const raw = String(value ?? "").trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`${fieldName} must be a whole number.`);
  }
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    throw new Error(`${fieldName} must be a whole number.`);
  }
  if (num < minimum || num > maximum) {
    throw new Error(`${fieldName} must be between ${minimum} and ${maximum}.`);
  }
  return num;
}

export interface ValidatedCrowdFields {
  busNumber: string;
  route: string;
  travelDate: string;
  travelTime: string;
  passengerCount: number;
  capacity: number;
}

export function validateCrowdRecordFields(
  busNumber: string,
  route: string,
  travelDate: string,
  travelTime: string,
  passengerCount: unknown,
  capacity: unknown
): ValidatedCrowdFields {
  const cleanBus = validateBusNumber(busNumber);
  const cleanRoute = validateNonEmpty(route, "Route", 100);
  const cleanDate = parseDateStr(travelDate, "Travel date");
  const cleanTime = parseTimeStr(travelTime, "Travel time");
  const cleanCapacity = parsePositiveInt(capacity, "Capacity", 1, 200);
  const cleanPassengers = parsePositiveInt(
    passengerCount,
    "Passenger count",
    0,
    cleanCapacity * 2
  );
  return {
    busNumber: cleanBus,
    route: cleanRoute,
    travelDate: cleanDate,
    travelTime: cleanTime,
    passengerCount: cleanPassengers,
    capacity: cleanCapacity,
  };
}

export interface ValidatedArrivalFields {
  busNumber: string;
  busStop: string;
  travelDate: string;
  scheduledTime: string;
  actualArrivalTime: string;
}

export function validateArrivalRecordFields(
  busNumber: string,
  busStop: string,
  travelDate: string,
  scheduledTime: string,
  actualArrivalTime: string
): ValidatedArrivalFields {
  const cleanBus = validateBusNumber(busNumber);
  const cleanStop = validateNonEmpty(busStop, "Bus stop", 100);
  const cleanDate = parseDateStr(travelDate, "Travel date");
  const cleanScheduled = parseTimeStr(scheduledTime, "Scheduled time");
  const cleanActual = parseTimeStr(actualArrivalTime, "Actual arrival time");
  return {
    busNumber: cleanBus,
    busStop: cleanStop,
    travelDate: cleanDate,
    scheduledTime: cleanScheduled,
    actualArrivalTime: cleanActual,
  };
}

/** Convert HH:MM (24-hour) string to minutes since midnight. */
export function timeToMinutes(timeHhmm: string): number {
  const [h, m] = timeHhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** Compute signed delay in minutes (actual - scheduled), handling minor midnight wrap. */
export function computeDelayMinutes(
  scheduledHhmm: string,
  actualHhmm: string
): number {
  let diff = timeToMinutes(actualHhmm) - timeToMinutes(scheduledHhmm);
  if (diff < -720) {
    diff += 1440;
  } else if (diff > 720) {
    diff -= 1440;
  }
  return diff;
}
