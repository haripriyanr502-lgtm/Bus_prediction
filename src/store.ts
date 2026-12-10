/**
 * In-memory relational data store with initial sample seeding, CRUD operations,
 * foreign-key integrity checks, duplicate prevention, and chart statistics.
 */

import bcrypt from "bcryptjs";
import {
  classifyCrowd,
  formatDateDisplay,
  formatNowSql,
  formatTime12h,
} from "./utils/helpers.js";
import { computeDelayMinutes } from "./utils/validators.js";

export interface UserRow {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: "student" | "admin";
  created_at: string;
}

export interface BusRow {
  id: number;
  bus_number: string;
  route: string;
  capacity: number;
  created_at: string;
}

export interface BusWithCounts extends BusRow {
  crowd_count: number;
  arrival_count: number;
}

export interface CrowdRow {
  id: number;
  bus_id: number;
  travel_date: string;
  travel_time: string;
  passenger_count: number;
  capacity: number;
  created_at: string;
  updated_at: string;
}

export interface EnrichedCrowdRecord extends CrowdRow {
  bus_number: string;
  route: string;
  travel_date_display: string;
  travel_time_display: string;
  crowd_percentage: number;
  crowd_category: "LOW" | "MODERATE" | "HIGH" | "VERY HIGH";
  badge_class: string;
  bootstrap_color: string;
}

export interface ArrivalRow {
  id: number;
  bus_id: number;
  travel_date: string;
  bus_stop: string;
  scheduled_time: string;
  actual_arrival_time: string;
  created_at: string;
  updated_at: string;
}

export interface EnrichedArrivalRecord extends ArrivalRow {
  bus_number: string;
  route: string;
  travel_date_display: string;
  scheduled_time_display: string;
  actual_arrival_display: string;
  delay_minutes: number;
  punctuality_status: "ON TIME" | "DELAYED" | "EARLY";
  status_class: string;
}

export interface UploadRow {
  id: number;
  filename: string;
  upload_type: "crowd" | "arrival";
  successful_records: number;
  rejected_records: number;
  uploaded_at: string;
  admin_id: number | null;
}

export interface UploadWithAdmin extends UploadRow {
  admin_name: string;
}

export interface CrowdFeatureRow {
  id: number;
  bus_id: number;
  bus_number: string;
  route: string;
  travel_date: string;
  travel_time: string;
  passenger_count: number;
  capacity: number;
}

export interface ArrivalFeatureRow {
  id: number;
  bus_id: number;
  bus_number: string;
  route: string;
  travel_date: string;
  bus_stop: string;
  scheduled_time: string;
  actual_arrival_time: string;
  delay_minutes: number;
}

const INITIAL_BUSES: Array<[string, string, number]> = [
  ["BUS01", "City Center", 50],
  ["BUS02", "Railway Station", 50],
  ["BUS03", "Market Road", 50],
];

const INITIAL_CROWD_HISTORY: Array<[string, string, string, number, number]> = [
  ["2026-12-01", "BUS01", "08:00", 35, 50],
  ["2026-12-01", "BUS02", "08:15", 22, 50],
  ["2026-12-02", "BUS01", "08:00", 45, 50],
  ["2026-12-02", "BUS02", "08:15", 28, 50],
  ["2026-12-03", "BUS01", "08:00", 18, 50],
  ["2026-12-03", "BUS03", "08:30", 42, 50],
  ["2026-12-04", "BUS01", "08:00", 48, 50],
  ["2026-12-04", "BUS02", "08:15", 15, 50],
  ["2026-12-05", "BUS03", "08:30", 30, 50],
  ["2026-12-05", "BUS01", "08:00", 38, 50],
];

const INITIAL_ARRIVAL_HISTORY: Array<[string, string, string, string, string]> = [
  ["2026-12-01", "BUS01", "Main Gate", "08:00", "08:05"],
  ["2026-12-01", "BUS02", "Railway Station", "08:15", "08:12"],
  ["2026-12-02", "BUS01", "Main Gate", "08:00", "08:10"],
  ["2026-12-02", "BUS02", "Railway Station", "08:15", "08:20"],
  ["2026-12-03", "BUS03", "Market Road", "08:30", "08:32"],
  ["2026-12-03", "BUS01", "Main Gate", "08:00", "08:00"],
  ["2026-12-04", "BUS02", "Railway Station", "08:15", "08:18"],
  ["2026-12-04", "BUS03", "Market Road", "08:30", "08:40"],
  ["2026-12-05", "BUS01", "Main Gate", "08:00", "08:03"],
  ["2026-12-05", "BUS02", "Railway Station", "08:15", "08:15"],
];

interface StoreSnapshot {
  nextIds: {
    user: number;
    bus: number;
    crowd: number;
    arrival: number;
    upload: number;
  };
  buses: BusRow[];
  crowdHistory: CrowdRow[];
  arrivalHistory: ArrivalRow[];
}

export class TransitStore {
  private users: UserRow[] = [];
  private buses: BusRow[] = [];
  private crowdHistory: CrowdRow[] = [];
  private arrivalHistory: ArrivalRow[] = [];
  private uploadHistory: UploadRow[] = [];

  private nextIds = {
    user: 1,
    bus: 1,
    crowd: 1,
    arrival: 1,
    upload: 1,
  };

  private seeded = false;

  constructor() {
    this.seedInitialData();
  }

  seedInitialData(): void {
    if (this.seeded) return;
    const now = formatNowSql();

    // Seed initial buses
    const busIdMap = new Map<string, number>();
    for (const [busNumber, route, capacity] of INITIAL_BUSES) {
      const id = this.createBus(busNumber, route, capacity, now);
      busIdMap.set(busNumber, id);
    }

    // Seed initial crowd history
    for (const [travelDate, busNumber, travelTime, passengerCount, capacity] of INITIAL_CROWD_HISTORY) {
      const busId = busIdMap.get(busNumber)!;
      this.createCrowdRecord(busId, travelDate, travelTime, passengerCount, capacity, now);
    }

    // Seed initial arrival history
    for (const [travelDate, busNumber, busStop, scheduledTime, actualTime] of INITIAL_ARRIVAL_HISTORY) {
      const busId = busIdMap.get(busNumber)!;
      this.createArrivalRecord(busId, travelDate, busStop, scheduledTime, actualTime, now);
    }

    // Seed default administrator account for web preview usability
    const adminEmail = (process.env.ADMIN_EMAIL || "admin@college.edu").toLowerCase();
    const adminPassword = process.env.ADMIN_PASSWORD || "AdminPass123!";
    const adminName = process.env.ADMIN_NAME || "Campus Transport Admin";
    if (!this.getUserByEmail(adminEmail)) {
      const hash = bcrypt.hashSync(adminPassword, 10);
      this.createUser(adminName, adminEmail, hash, "admin", now);
    }

    this.seeded = true;
  }

  /** Capture a transactional snapshot for CSV batch rollback safety. */
  createSnapshot(): StoreSnapshot {
    return {
      nextIds: { ...this.nextIds },
      buses: this.buses.map((b) => ({ ...b })),
      crowdHistory: this.crowdHistory.map((c) => ({ ...c })),
      arrivalHistory: this.arrivalHistory.map((a) => ({ ...a })),
    };
  }

  restoreSnapshot(snapshot: StoreSnapshot): void {
    this.nextIds = { ...snapshot.nextIds };
    this.buses = snapshot.buses.map((b) => ({ ...b }));
    this.crowdHistory = snapshot.crowdHistory.map((c) => ({ ...c }));
    this.arrivalHistory = snapshot.arrivalHistory.map((a) => ({ ...a }));
  }

  // ---------------------------------------------------------------------------
  // USERS
  // ---------------------------------------------------------------------------

  createUser(
    name: string,
    email: string,
    passwordHash: string,
    role: "student" | "admin",
    createdAt?: string
  ): number {
    const cleanEmail = email.toLowerCase();
    if (this.users.some((u) => u.email === cleanEmail)) {
      throw new Error("An account with this email address already exists.");
    }
    const id = this.nextIds.user++;
    this.users.push({
      id,
      name,
      email: cleanEmail,
      password_hash: passwordHash,
      role,
      created_at: createdAt ?? formatNowSql(),
    });
    return id;
  }

  getUserByEmail(email: string): UserRow | null {
    const clean = email.toLowerCase();
    return this.users.find((u) => u.email === clean) ?? null;
  }

  getUserById(userId: number): UserRow | null {
    return this.users.find((u) => u.id === userId) ?? null;
  }

  getAllStudents(search = ""): Array<Omit<UserRow, "password_hash">> {
    const term = search.trim().toLowerCase();
    return this.users
      .filter((u) => u.role === "student")
      .filter((u) =>
        term
          ? u.name.toLowerCase().includes(term) ||
            u.email.toLowerCase().includes(term)
          : true
      )
      .sort((a, b) => {
        if (b.created_at !== a.created_at) {
          return b.created_at.localeCompare(a.created_at);
        }
        return b.id - a.id;
      })
      .map(({ password_hash: _ignored, ...safe }) => safe);
  }

  countUsersByRole(role: "student" | "admin"): number {
    return this.users.filter((u) => u.role === role).length;
  }

  // ---------------------------------------------------------------------------
  // BUSES
  // ---------------------------------------------------------------------------

  getAllBuses(search = ""): BusWithCounts[] {
    const term = search.trim().toLowerCase();
    return this.buses
      .filter((b) =>
        term
          ? b.bus_number.toLowerCase().includes(term) ||
            b.route.toLowerCase().includes(term)
          : true
      )
      .sort((a, b) => a.bus_number.localeCompare(b.bus_number))
      .map((b) => ({
        ...b,
        crowd_count: this.crowdHistory.filter((c) => c.bus_id === b.id).length,
        arrival_count: this.arrivalHistory.filter((a) => a.bus_id === b.id).length,
      }));
  }

  getBusById(busId: number): BusRow | null {
    return this.buses.find((b) => b.id === busId) ?? null;
  }

  getBusByNumber(busNumber: string): BusRow | null {
    const upper = busNumber.toUpperCase();
    return this.buses.find((b) => b.bus_number === upper) ?? null;
  }

  createBus(
    busNumber: string,
    route: string,
    capacity: number,
    createdAt?: string
  ): number {
    const upper = busNumber.toUpperCase();
    if (this.buses.some((b) => b.bus_number === upper)) {
      throw new Error(`Bus ${upper} already exists.`);
    }
    const id = this.nextIds.bus++;
    this.buses.push({
      id,
      bus_number: upper,
      route,
      capacity,
      created_at: createdAt ?? formatNowSql(),
    });
    return id;
  }

  updateBus(
    busId: number,
    busNumber: string,
    route: string,
    capacity: number
  ): void {
    const bus = this.getBusById(busId);
    if (!bus) throw new Error("Bus record not found.");
    const upper = busNumber.toUpperCase();
    const conflict = this.buses.find(
      (b) => b.bus_number === upper && b.id !== busId
    );
    if (conflict) {
      throw new Error(`Another bus already uses number ${upper}.`);
    }
    bus.bus_number = upper;
    bus.route = route;
    bus.capacity = capacity;
  }

  deleteBus(busId: number): void {
    const crowdCnt = this.crowdHistory.filter((c) => c.bus_id === busId).length;
    const arrivalCnt = this.arrivalHistory.filter((a) => a.bus_id === busId).length;
    if (crowdCnt > 0 || arrivalCnt > 0) {
      throw new Error(
        `Cannot delete bus because it has ${crowdCnt} crowd record(s) and ${arrivalCnt} arrival record(s) in historical storage.`
      );
    }
    this.buses = this.buses.filter((b) => b.id !== busId);
  }

  getOrCreateBus(busNumber: string, route: string, capacity: number): number {
    const existing = this.getBusByNumber(busNumber);
    if (existing) return existing.id;
    return this.createBus(busNumber, route, capacity);
  }

  getDistinctRoutes(): string[] {
    const set = new Set<string>(this.buses.map((b) => b.route));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  getDistinctBusStops(): string[] {
    const set = new Set<string>();
    for (const a of this.arrivalHistory) set.add(a.bus_stop);
    for (const b of this.buses) set.add(b.route);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  // ---------------------------------------------------------------------------
  // CROWD HISTORY
  // ---------------------------------------------------------------------------

  private enrichCrowdRow(row: CrowdRow): EnrichedCrowdRecord | null {
    const bus = this.getBusById(row.bus_id);
    if (!bus) return null;
    const crowdInfo = classifyCrowd(row.passenger_count, row.capacity);
    return {
      ...row,
      bus_number: bus.bus_number,
      route: bus.route,
      travel_date_display: formatDateDisplay(row.travel_date),
      travel_time_display: formatTime12h(row.travel_time),
      crowd_percentage: crowdInfo.percentage,
      crowd_category: crowdInfo.category,
      badge_class: crowdInfo.badge_class,
      bootstrap_color: crowdInfo.bootstrap_color,
    };
  }

  getCrowdRecords(filters?: {
    search?: string;
    busNumber?: string;
    route?: string;
    travelDate?: string;
  }): EnrichedCrowdRecord[] {
    const search = (filters?.search ?? "").trim().toLowerCase();
    const busNum = (filters?.busNumber ?? "").trim().toUpperCase();
    const route = (filters?.route ?? "").trim();
    const travelDate = (filters?.travelDate ?? "").trim();

    return this.crowdHistory
      .map((r) => this.enrichCrowdRow(r))
      .filter((r): r is EnrichedCrowdRecord => r !== null)
      .filter((r) => {
        if (
          search &&
          !(
            r.bus_number.toLowerCase().includes(search) ||
            r.route.toLowerCase().includes(search) ||
            r.travel_date.toLowerCase().includes(search)
          )
        ) {
          return false;
        }
        if (busNum && r.bus_number !== busNum) return false;
        if (route && r.route !== route) return false;
        if (travelDate && r.travel_date !== travelDate) return false;
        return true;
      })
      .sort((a, b) => {
        if (b.travel_date !== a.travel_date) {
          return b.travel_date.localeCompare(a.travel_date);
        }
        if (b.travel_time !== a.travel_time) {
          return b.travel_time.localeCompare(a.travel_time);
        }
        return b.id - a.id;
      });
  }

  getCrowdRecordById(recordId: number): EnrichedCrowdRecord | null {
    const row = this.crowdHistory.find((c) => c.id === recordId);
    return row ? this.enrichCrowdRow(row) : null;
  }

  createCrowdRecord(
    busId: number,
    travelDate: string,
    travelTime: string,
    passengerCount: number,
    capacity: number,
    timestamp?: string
  ): number {
    const duplicate = this.crowdHistory.find(
      (c) =>
        c.bus_id === busId &&
        c.travel_date === travelDate &&
        c.travel_time === travelTime
    );
    if (duplicate) {
      throw new Error(
        "Duplicate crowd record already exists for this bus, date, and time."
      );
    }
    const now = timestamp ?? formatNowSql();
    const id = this.nextIds.crowd++;
    this.crowdHistory.push({
      id,
      bus_id: busId,
      travel_date: travelDate,
      travel_time: travelTime,
      passenger_count: passengerCount,
      capacity,
      created_at: now,
      updated_at: now,
    });
    return id;
  }

  updateCrowdRecord(
    recordId: number,
    busId: number,
    travelDate: string,
    travelTime: string,
    passengerCount: number,
    capacity: number
  ): void {
    const row = this.crowdHistory.find((c) => c.id === recordId);
    if (!row) throw new Error("Crowd record not found.");
    const duplicate = this.crowdHistory.find(
      (c) =>
        c.bus_id === busId &&
        c.travel_date === travelDate &&
        c.travel_time === travelTime &&
        c.id !== recordId
    );
    if (duplicate) {
      throw new Error(
        "Another crowd record already exists for this bus, date, and time."
      );
    }
    row.bus_id = busId;
    row.travel_date = travelDate;
    row.travel_time = travelTime;
    row.passenger_count = passengerCount;
    row.capacity = capacity;
    row.updated_at = formatNowSql();
  }

  deleteCrowdRecord(recordId: number): void {
    this.crowdHistory = this.crowdHistory.filter((c) => c.id !== recordId);
  }

  getCrowdDataset(): CrowdFeatureRow[] {
    return this.crowdHistory
      .map((c) => {
        const bus = this.getBusById(c.bus_id);
        if (!bus) return null;
        return {
          id: c.id,
          bus_id: c.bus_id,
          bus_number: bus.bus_number,
          route: bus.route,
          travel_date: c.travel_date,
          travel_time: c.travel_time,
          passenger_count: c.passenger_count,
          capacity: c.capacity,
        };
      })
      .filter((r): r is CrowdFeatureRow => r !== null)
      .sort((a, b) => {
        if (a.travel_date !== b.travel_date) {
          return a.travel_date.localeCompare(b.travel_date);
        }
        return a.travel_time.localeCompare(b.travel_time);
      });
  }

  // ---------------------------------------------------------------------------
  // ARRIVAL HISTORY
  // ---------------------------------------------------------------------------

  private enrichArrivalRow(row: ArrivalRow): EnrichedArrivalRecord | null {
    const bus = this.getBusById(row.bus_id);
    if (!bus) return null;
    const delayMin = computeDelayMinutes(
      row.scheduled_time,
      row.actual_arrival_time
    );
    let status: "ON TIME" | "DELAYED" | "EARLY";
    let statusClass: string;
    if (delayMin > 2) {
      status = "DELAYED";
      statusClass = "status-delayed";
    } else if (delayMin < 0) {
      status = "EARLY";
      statusClass = "status-ontime";
    } else {
      status = "ON TIME";
      statusClass = "status-ontime";
    }
    return {
      ...row,
      bus_number: bus.bus_number,
      route: bus.route,
      travel_date_display: formatDateDisplay(row.travel_date),
      scheduled_time_display: formatTime12h(row.scheduled_time),
      actual_arrival_display: formatTime12h(row.actual_arrival_time),
      delay_minutes: delayMin,
      punctuality_status: status,
      status_class: statusClass,
    };
  }

  getArrivalRecords(filters?: {
    search?: string;
    busNumber?: string;
    busStop?: string;
    travelDate?: string;
  }): EnrichedArrivalRecord[] {
    const search = (filters?.search ?? "").trim().toLowerCase();
    const busNum = (filters?.busNumber ?? "").trim().toUpperCase();
    const busStop = (filters?.busStop ?? "").trim();
    const travelDate = (filters?.travelDate ?? "").trim();

    return this.arrivalHistory
      .map((r) => this.enrichArrivalRow(r))
      .filter((r): r is EnrichedArrivalRecord => r !== null)
      .filter((r) => {
        if (
          search &&
          !(
            r.bus_number.toLowerCase().includes(search) ||
            r.route.toLowerCase().includes(search) ||
            r.bus_stop.toLowerCase().includes(search) ||
            r.travel_date.toLowerCase().includes(search)
          )
        ) {
          return false;
        }
        if (busNum && r.bus_number !== busNum) return false;
        if (busStop && r.bus_stop !== busStop) return false;
        if (travelDate && r.travel_date !== travelDate) return false;
        return true;
      })
      .sort((a, b) => {
        if (b.travel_date !== a.travel_date) {
          return b.travel_date.localeCompare(a.travel_date);
        }
        if (b.scheduled_time !== a.scheduled_time) {
          return b.scheduled_time.localeCompare(a.scheduled_time);
        }
        return b.id - a.id;
      });
  }

  getArrivalRecordById(recordId: number): EnrichedArrivalRecord | null {
    const row = this.arrivalHistory.find((a) => a.id === recordId);
    return row ? this.enrichArrivalRow(row) : null;
  }

  createArrivalRecord(
    busId: number,
    travelDate: string,
    busStop: string,
    scheduledTime: string,
    actualArrivalTime: string,
    timestamp?: string
  ): number {
    const duplicate = this.arrivalHistory.find(
      (a) =>
        a.bus_id === busId &&
        a.travel_date === travelDate &&
        a.bus_stop === busStop &&
        a.scheduled_time === scheduledTime
    );
    if (duplicate) {
      throw new Error(
        "Duplicate arrival record already exists for this bus, date, stop, and scheduled time."
      );
    }
    const now = timestamp ?? formatNowSql();
    const id = this.nextIds.arrival++;
    this.arrivalHistory.push({
      id,
      bus_id: busId,
      travel_date: travelDate,
      bus_stop: busStop,
      scheduled_time: scheduledTime,
      actual_arrival_time: actualArrivalTime,
      created_at: now,
      updated_at: now,
    });
    return id;
  }

  updateArrivalRecord(
    recordId: number,
    busId: number,
    travelDate: string,
    busStop: string,
    scheduledTime: string,
    actualArrivalTime: string
  ): void {
    const row = this.arrivalHistory.find((a) => a.id === recordId);
    if (!row) throw new Error("Arrival record not found.");
    const duplicate = this.arrivalHistory.find(
      (a) =>
        a.bus_id === busId &&
        a.travel_date === travelDate &&
        a.bus_stop === busStop &&
        a.scheduled_time === scheduledTime &&
        a.id !== recordId
    );
    if (duplicate) {
      throw new Error(
        "Another arrival record already exists for this bus, date, stop, and scheduled time."
      );
    }
    row.bus_id = busId;
    row.travel_date = travelDate;
    row.bus_stop = busStop;
    row.scheduled_time = scheduledTime;
    row.actual_arrival_time = actualArrivalTime;
    row.updated_at = formatNowSql();
  }

  deleteArrivalRecord(recordId: number): void {
    this.arrivalHistory = this.arrivalHistory.filter((a) => a.id !== recordId);
  }

  getArrivalDataset(): ArrivalFeatureRow[] {
    return this.arrivalHistory
      .map((a) => {
        const bus = this.getBusById(a.bus_id);
        if (!bus) return null;
        return {
          id: a.id,
          bus_id: a.bus_id,
          bus_number: bus.bus_number,
          route: bus.route,
          travel_date: a.travel_date,
          bus_stop: a.bus_stop,
          scheduled_time: a.scheduled_time,
          actual_arrival_time: a.actual_arrival_time,
          delay_minutes: computeDelayMinutes(
            a.scheduled_time,
            a.actual_arrival_time
          ),
        };
      })
      .filter((r): r is ArrivalFeatureRow => r !== null)
      .sort((a, b) => {
        if (a.travel_date !== b.travel_date) {
          return a.travel_date.localeCompare(b.travel_date);
        }
        return a.scheduled_time.localeCompare(b.scheduled_time);
      });
  }

  // ---------------------------------------------------------------------------
  // UPLOAD HISTORY & ANALYTICS
  // ---------------------------------------------------------------------------

  logUpload(
    filename: string,
    uploadType: "crowd" | "arrival",
    successfulRecords: number,
    rejectedRecords: number,
    adminId: number | null
  ): number {
    const id = this.nextIds.upload++;
    this.uploadHistory.push({
      id,
      filename,
      upload_type: uploadType,
      successful_records: successfulRecords,
      rejected_records: rejectedRecords,
      uploaded_at: formatNowSql(),
      admin_id: adminId,
    });
    return id;
  }

  getRecentUploads(limit = 10): UploadWithAdmin[] {
    return [...this.uploadHistory]
      .sort((a, b) => {
        if (b.uploaded_at !== a.uploaded_at) {
          return b.uploaded_at.localeCompare(a.uploaded_at);
        }
        return b.id - a.id;
      })
      .slice(0, limit)
      .map((u) => {
        const admin = u.admin_id !== null ? this.getUserById(u.admin_id) : null;
        return {
          ...u,
          admin_name: admin ? admin.name : "System",
        };
      });
  }

  getSystemStatistics() {
    const totalBuses = this.buses.length;
    const totalRoutes = this.getDistinctRoutes().length;
    const totalStudents = this.countUsersByRole("student");
    const totalCrowdRecords = this.crowdHistory.length;
    const totalArrivalRecords = this.arrivalHistory.length;
    const totalUploads = this.uploadHistory.length;

    const crowdRecords = this.getCrowdRecords();
    const arrivalRecords = this.getArrivalRecords();

    const categoryCounts: Record<string, number> = {
      LOW: 0,
      MODERATE: 0,
      HIGH: 0,
      "VERY HIGH": 0,
    };
    let avgCrowdPct = 0.0;
    if (crowdRecords.length > 0) {
      let sumPct = 0;
      for (const rec of crowdRecords) {
        categoryCounts[rec.crowd_category] += 1;
        sumPct += rec.crowd_percentage;
      }
      avgCrowdPct = Math.round((sumPct / crowdRecords.length) * 10) / 10;
    }

    // Daily crowd trend (chronological)
    const dailyMap = new Map<string, number[]>();
    for (let i = crowdRecords.length - 1; i >= 0; i--) {
      const rec = crowdRecords[i];
      const arr = dailyMap.get(rec.travel_date_display) ?? [];
      arr.push(rec.crowd_percentage);
      dailyMap.set(rec.travel_date_display, arr);
    }
    const dailyLabels = Array.from(dailyMap.keys());
    const dailyAvgPct = Array.from(dailyMap.values()).map(
      (vals) => Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10
    );

    // Bus-wise passenger comparison
    const busMap = new Map<string, number[]>();
    for (const rec of crowdRecords) {
      const arr = busMap.get(rec.bus_number) ?? [];
      arr.push(rec.passenger_count);
      busMap.set(rec.bus_number, arr);
    }
    const busLabels = Array.from(busMap.keys()).sort((a, b) => a.localeCompare(b));
    const busAvgPassengers = busLabels.map((b) => {
      const vals = busMap.get(b)!;
      return Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10;
    });

    // Monthly trend
    const monthlyMap = new Map<string, number[]>();
    for (let i = crowdRecords.length - 1; i >= 0; i--) {
      const rec = crowdRecords[i];
      const monthKey = rec.travel_date.slice(0, 7);
      const arr = monthlyMap.get(monthKey) ?? [];
      arr.push(rec.crowd_percentage);
      monthlyMap.set(monthKey, arr);
    }
    const monthlyLabels = Array.from(monthlyMap.keys());
    const monthlyAvgPct = Array.from(monthlyMap.values()).map(
      (vals) => Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10
    );

    // Arrival delay trend & punctuality
    const delayLabels: string[] = [];
    const delayValues: number[] = [];
    const punctualityCounts: Record<string, number> = {
      "ON TIME": 0,
      DELAYED: 0,
      EARLY: 0,
    };
    let avgDelay = 0.0;
    if (arrivalRecords.length > 0) {
      let sumDelay = 0;
      for (let i = arrivalRecords.length - 1; i >= 0; i--) {
        const rec = arrivalRecords[i];
        delayLabels.push(`${rec.bus_number} (${rec.travel_date_display})`);
        delayValues.push(rec.delay_minutes);
        punctualityCounts[rec.punctuality_status] += 1;
        sumDelay += rec.delay_minutes;
      }
      avgDelay = Math.round((sumDelay / arrivalRecords.length) * 10) / 10;
    }

    return {
      total_buses: totalBuses,
      total_routes: totalRoutes,
      total_students: totalStudents,
      total_crowd_records: totalCrowdRecords,
      total_arrival_records: totalArrivalRecords,
      total_uploads: totalUploads,
      avg_crowd_pct: avgCrowdPct,
      avg_delay_minutes: avgDelay,
      charts: {
        category_labels: Object.keys(categoryCounts),
        category_values: Object.values(categoryCounts),
        daily_labels: dailyLabels,
        daily_avg_pct: dailyAvgPct,
        bus_labels: busLabels,
        bus_avg_passengers: busAvgPassengers,
        monthly_labels: monthlyLabels,
        monthly_avg_pct: monthlyAvgPct,
        delay_labels: delayLabels,
        delay_values: delayValues,
        punctuality_labels: Object.keys(punctualityCounts),
        punctuality_values: Object.values(punctualityCounts),
      },
    };
  }
}

export const store = new TransitStore();
