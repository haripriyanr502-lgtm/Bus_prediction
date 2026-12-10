/** Transactional CSV upload validator and importer for crowd and arrival histories. */

import type { TransitStore } from "../store.js";
import {
  validateArrivalRecordFields,
  validateCrowdRecordFields,
} from "./validators.js";

const CROWD_REQUIRED_COLUMNS = [
  "bus_number",
  "route",
  "travel_date",
  "travel_time",
  "passenger_count",
  "capacity",
];

const ARRIVAL_REQUIRED_COLUMNS = [
  "bus_number",
  "bus_stop",
  "travel_date",
  "scheduled_time",
  "actual_arrival_time",
];

export interface CsvUploadReport {
  success: boolean;
  message: string;
  imported: number;
  rejected: number;
  errors: string[];
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^_+/, "") || "upload.csv";
}

function isAllowedCsv(filename: string): boolean {
  return filename.toLowerCase().endsWith(".csv");
}

/** Lightweight RFC-4180 CSV parser supporting quoted fields and CRLF/LF. */
function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop trailing completely empty lines
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

export function processCsvUpload(
  store: TransitStore,
  file: Express.Multer.File | undefined,
  uploadType: string,
  adminId: number
): CsvUploadReport {
  if (uploadType !== "crowd" && uploadType !== "arrival") {
    return {
      success: false,
      message: "Invalid upload type specified.",
      imported: 0,
      rejected: 0,
      errors: ["Upload type must be 'crowd' or 'arrival'."],
    };
  }

  if (!file || !file.originalname) {
    return {
      success: false,
      message: "Please select a CSV file to upload.",
      imported: 0,
      rejected: 0,
      errors: ["No file selected."],
    };
  }

  const safeName = sanitizeFilename(file.originalname);
  if (!isAllowedCsv(safeName)) {
    return {
      success: false,
      message: "Invalid file extension. Only .csv files are accepted.",
      imported: 0,
      rejected: 0,
      errors: [`Rejected file '${safeName}': expected .csv extension.`],
    };
  }

  if (!file.buffer || file.buffer.length === 0) {
    return {
      success: false,
      message: "The uploaded CSV file is empty.",
      imported: 0,
      rejected: 0,
      errors: ["Uploaded file has 0 bytes."],
    };
  }

  const textContent = file.buffer.toString("utf-8").replace(/^\uFEFF/, "");
  const parsed = parseCsvText(textContent);
  if (parsed.length === 0) {
    return {
      success: false,
      message: "CSV header row is missing.",
      imported: 0,
      rejected: 0,
      errors: ["Could not read CSV headers."],
    };
  }

  const headers = parsed[0].map((h) => h.trim());
  const required =
    uploadType === "crowd" ? CROWD_REQUIRED_COLUMNS : ARRIVAL_REQUIRED_COLUMNS;
  const missingCols = required.filter((col) => !headers.includes(col));
  if (missingCols.length > 0) {
    return {
      success: false,
      message: `Missing required CSV column(s): ${missingCols.join(", ")}.`,
      imported: 0,
      rejected: 0,
      errors: [`Expected columns: ${required.join(", ")}`],
    };
  }

  const dataRows = parsed.slice(1);
  if (dataRows.length === 0) {
    return {
      success: false,
      message: "CSV file contains headers but no data rows.",
      imported: 0,
      rejected: 0,
      errors: ["No records found in CSV file."],
    };
  }

  let importedCount = 0;
  let rejectedCount = 0;
  const errors: string[] = [];

  const batchSnapshot = store.createSnapshot();
  try {
    for (let i = 0; i < dataRows.length; i++) {
      const rowNum = i + 2;
      const rawCells = dataRows[i];
      const rowObj: Record<string, string> = {};
      for (let colIdx = 0; colIdx < headers.length; colIdx++) {
        rowObj[headers[colIdx]] = (rawCells[colIdx] ?? "").trim();
      }

      const rowSnapshot = store.createSnapshot();
      try {
        if (uploadType === "crowd") {
          const validated = validateCrowdRecordFields(
            rowObj.bus_number ?? "",
            rowObj.route ?? "",
            rowObj.travel_date ?? "",
            rowObj.travel_time ?? "",
            rowObj.passenger_count ?? "",
            rowObj.capacity ?? ""
          );
          const busId = store.getOrCreateBus(
            validated.busNumber,
            validated.route,
            validated.capacity
          );
          store.createCrowdRecord(
            busId,
            validated.travelDate,
            validated.travelTime,
            validated.passengerCount,
            validated.capacity
          );
        } else {
          const validated = validateArrivalRecordFields(
            rowObj.bus_number ?? "",
            rowObj.bus_stop ?? "",
            rowObj.travel_date ?? "",
            rowObj.scheduled_time ?? "",
            rowObj.actual_arrival_time ?? ""
          );
          const busId = store.getOrCreateBus(
            validated.busNumber,
            validated.busStop,
            50
          );
          store.createArrivalRecord(
            busId,
            validated.travelDate,
            validated.busStop,
            validated.scheduledTime,
            validated.actualArrivalTime
          );
        }
        importedCount += 1;
      } catch (rowErr) {
        store.restoreSnapshot(rowSnapshot);
        rejectedCount += 1;
        errors.push(
          `Row ${rowNum}: ${rowErr instanceof Error ? rowErr.message : String(rowErr)}`
        );
      }
    }
  } catch (exc) {
    store.restoreSnapshot(batchSnapshot);
    const msg = exc instanceof Error ? exc.message : String(exc);
    return {
      success: false,
      message: `Transaction failed; existing data preserved. (${msg})`,
      imported: 0,
      rejected: dataRows.length,
      errors: [msg],
    };
  }

  store.logUpload(safeName, uploadType, importedCount, rejectedCount, adminId);

  return {
    success: importedCount > 0,
    message: `Processed ${dataRows.length} row(s): ${importedCount} imported, ${rejectedCount} rejected.`,
    imported: importedCount,
    rejected: rejectedCount,
    errors,
  };
}
