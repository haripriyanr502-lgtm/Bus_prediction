/** Main Express + Nunjucks server for the College Bus Crowd Prediction System. */

import crypto from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import session from "express-session";
import multer from "multer";
import nunjucks from "nunjucks";

import {
  addFlash,
  adminRequired,
  authenticateUser,
  consumeFlashes,
  createAdminAccount,
  ensureCsrfToken,
  loadCurrentUser,
  loginUserSession,
  logoutUserSession,
  registerStudent,
  studentRequired,
  validateCsrfToken,
} from "./src/auth.js";
import {
  getModelPerformance,
  runArrivalPrediction,
  runCrowdPrediction,
} from "./src/predictions.js";
import { store } from "./src/store.js";
import { processCsvUpload } from "./src/utils/csvHandler.js";
import {
  formatDateDisplay,
  formatLocalDateIso,
  formatNowDisplay,
  formatTime12h,
} from "./src/utils/helpers.js";
import {
  parseDateStr,
  parsePositiveInt,
  parseTimeStr,
  validateArrivalRecordFields,
  validateBusNumber,
  validateCrowdRecordFields,
  validateEmail,
  validateNonEmpty,
} from "./src/utils/validators.js";

dotenv.config();

const APP_NAME = "College Bus Crowd Prediction System";
const APP_TAGLINE = "Travel Smarter. Know Your Bus Before You Board.";
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT_DIR = process.cwd();
const TEMPLATES_DIR = path.join(ROOT_DIR, "templates");
const STATIC_DIR = path.join(ROOT_DIR, "static");
const SAMPLE_DATA_DIR = path.join(ROOT_DIR, "sample_data");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB limit
});

function urlFor(endpoint: string, params?: Record<string, unknown>): string {
  switch (endpoint) {
    case "static":
      return `/static/${String(params?.filename ?? "")}`;
    case "index":
      return "/";
    case "about":
      return "/about";
    case "contact":
      return "/contact";
    case "student_register":
      return "/student/register";
    case "student_login":
      return "/student/login";
    case "admin_login":
      return "/admin/login";
    case "logout":
      return "/logout";
    case "student_dashboard":
      return "/student/dashboard";
    case "crowd_prediction":
      return "/student/predict-crowd";
    case "arrival_prediction":
      return "/student/predict-arrival";
    case "crowd_history":
      return "/student/crowd-history";
    case "arrival_history":
      return "/student/arrival-history";
    case "admin_dashboard":
      return "/admin/dashboard";
    case "manage_buses":
      return "/admin/buses";
    case "edit_bus":
      return `/admin/buses/edit/${String(params?.bus_id ?? "")}`;
    case "remove_bus":
      return `/admin/buses/delete/${String(params?.bus_id ?? "")}`;
    case "manage_crowd":
      return "/admin/crowd";
    case "edit_crowd":
      return `/admin/crowd/edit/${String(params?.record_id ?? "")}`;
    case "remove_crowd":
      return `/admin/crowd/delete/${String(params?.record_id ?? "")}`;
    case "manage_arrival":
      return "/admin/arrivals";
    case "edit_arrival":
      return `/admin/arrivals/edit/${String(params?.record_id ?? "")}`;
    case "remove_arrival":
      return `/admin/arrivals/delete/${String(params?.record_id ?? "")}`;
    case "upload_csv":
      return "/admin/upload";
    case "download_template":
      return `/admin/download-template/${String(params?.template_type ?? "")}`;
    case "view_students":
      return "/admin/students";
    case "admin_create_admin":
      return "/admin/create-admin";
    case "model_performance":
      return "/admin/model-performance";
    default:
      return "/";
  }
}

function resolveEndpoint(pathname: string): string {
  const map: Record<string, string> = {
    "/": "index",
    "/about": "about",
    "/contact": "contact",
    "/student/register": "student_register",
    "/student/login": "student_login",
    "/admin/login": "admin_login",
    "/logout": "logout",
    "/student/dashboard": "student_dashboard",
    "/student/predict-crowd": "crowd_prediction",
    "/student/predict-arrival": "arrival_prediction",
    "/student/crowd-history": "crowd_history",
    "/student/arrival-history": "arrival_history",
    "/admin/dashboard": "admin_dashboard",
    "/admin/buses": "manage_buses",
    "/admin/crowd": "manage_crowd",
    "/admin/arrivals": "manage_arrival",
    "/admin/upload": "upload_csv",
    "/admin/students": "view_students",
    "/admin/model-performance": "model_performance",
  };
  return map[pathname] ?? "";
}

function getQueryString(req: Request, key: string): string {
  const val = req.query[key];
  return typeof val === "string" ? val.trim() : "";
}

function getBodyString(req: Request, key: string): string {
  const val = req.body?.[key];
  return typeof val === "string" ? val : val !== undefined && val !== null ? String(val) : "";
}

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);

  // Configure Nunjucks (Jinja2-compatible template engine)
  const njkEnv = nunjucks.configure(TEMPLATES_DIR, {
    autoescape: true,
    express: app,
    noCache: process.env.NODE_ENV !== "production",
  });
  njkEnv.addFilter("format_date", (val: string) => formatDateDisplay(val));
  njkEnv.addFilter("format_time", (val: string) => formatTime12h(val));

  app.use("/static", express.static(STATIC_DIR));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());

  const sessionSecret =
    process.env.SECRET_KEY || crypto.randomBytes(32).toString("hex");
  app.use(
    session({
      secret: sessionSecret,
      resave: false,
      saveUninitialized: true,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: false,
      },
    })
  );

  // Adjust session cookie attributes dynamically for HTTPS iframe previews
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isHttps =
      req.secure || req.headers["x-forwarded-proto"] === "https";
    if (isHttps) {
      req.session.cookie.sameSite = "none";
      req.session.cookie.secure = true;
    }

    res.setHeader("X-Content-Type-Options", "nosniff");

    // Populate template globals matching Flask context_processor
    const currentUser = loadCurrentUser(store, req);
    res.locals.app_name = APP_NAME;
    res.locals.app_tagline = APP_TAGLINE;
    res.locals.current_user = currentUser;
    res.locals.current_year = new Date().getFullYear();
    res.locals.now_display = formatNowDisplay();
    res.locals.today_iso = formatLocalDateIso(new Date());
    res.locals.url_for = urlFor;
    res.locals.csrf_token = () => ensureCsrfToken(req);
    res.locals.get_flashed_messages = () => consumeFlashes(req);
    res.locals.request = {
      endpoint: resolveEndpoint(req.path),
      path: req.path,
    };

    next();
  });

  // Validate CSRF globally for non-multipart state-changing requests
  // (multipart routes validate CSRF right after multer parses form fields)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const contentType = req.headers["content-type"] || "";
    if (contentType.startsWith("multipart/form-data")) {
      next();
      return;
    }
    validateCsrfToken(req, res, next);
  });

  // ------------------------------------------------------------------
  // PUBLIC ROUTES
  // ------------------------------------------------------------------

  app.get("/", (_req: Request, res: Response) => {
    const stats = store.getSystemStatistics();
    const buses = store.getAllBuses();
    res.render("index.html", { stats, buses });
  });

  app.get("/about", (_req: Request, res: Response) => {
    const stats = store.getSystemStatistics();
    res.render("about.html", { stats });
  });

  app.get("/contact", (_req: Request, res: Response) => {
    res.render("contact.html", { submitted_message: null });
  });

  app.post("/contact", (req: Request, res: Response) => {
    let submittedMessage = null;
    try {
      const senderName = validateNonEmpty(getBodyString(req, "name"), "Your name", 100);
      const senderEmail = validateEmail(getBodyString(req, "email"));
      const subject = validateNonEmpty(getBodyString(req, "subject"), "Subject", 150);
      const message = validateNonEmpty(getBodyString(req, "message"), "Message", 1500);
      submittedMessage = {
        name: senderName,
        email: senderEmail,
        subject,
        message,
      };
      addFlash(
        req,
        "Thank you! Your inquiry has been recorded for the Campus Transport Office.",
        "success"
      );
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.render("contact.html", { submitted_message: submittedMessage });
  });

  // ------------------------------------------------------------------
  // AUTHENTICATION ROUTES
  // ------------------------------------------------------------------

  app.get("/student/register", (_req: Request, res: Response) => {
    if (res.locals.current_user?.role === "student") {
      res.redirect("/student/dashboard");
      return;
    }
    res.render("student_register.html", { form_data: {} });
  });

  app.post("/student/register", (req: Request, res: Response) => {
    if (res.locals.current_user?.role === "student") {
      res.redirect("/student/dashboard");
      return;
    }
    const name = getBodyString(req, "name");
    const email = getBodyString(req, "email");
    const password = getBodyString(req, "password");
    const confirmPassword = getBodyString(req, "confirm_password");

    if (password !== confirmPassword) {
      addFlash(req, "Password and confirmation password do not match.", "danger");
      res.render("student_register.html", { form_data: { name, email } });
      return;
    }

    try {
      const [ok, msg] = registerStudent(store, name, email, password);
      if (ok) {
        addFlash(req, msg, "success");
        res.redirect("/student/login");
        return;
      }
      addFlash(req, msg, "danger");
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.render("student_register.html", { form_data: { name, email } });
  });

  app.get("/student/login", (_req: Request, res: Response) => {
    if (res.locals.current_user?.role === "student") {
      res.redirect("/student/dashboard");
      return;
    }
    res.render("student_login.html", { email: "" });
  });

  app.post("/student/login", (req: Request, res: Response) => {
    if (res.locals.current_user?.role === "student") {
      res.redirect("/student/dashboard");
      return;
    }
    const email = getBodyString(req, "email");
    const password = getBodyString(req, "password");
    const user = authenticateUser(store, email, password, "student");
    if (!user) {
      addFlash(req, "Invalid student email or password.", "danger");
      res.render("student_login.html", { email });
      return;
    }
    loginUserSession(req, user);
    addFlash(req, `Welcome back, ${user.name}!`, "success");
    res.redirect("/student/dashboard");
  });

  app.get("/admin/login", (_req: Request, res: Response) => {
    if (res.locals.current_user?.role === "admin") {
      res.redirect("/admin/dashboard");
      return;
    }
    res.render("admin_login.html", { email: "" });
  });

  app.post("/admin/login", (req: Request, res: Response) => {
    if (res.locals.current_user?.role === "admin") {
      res.redirect("/admin/dashboard");
      return;
    }
    const email = getBodyString(req, "email");
    const password = getBodyString(req, "password");
    const user = authenticateUser(store, email, password, "admin");
    if (!user) {
      addFlash(req, "Invalid administrator credentials.", "danger");
      res.render("admin_login.html", { email });
      return;
    }
    loginUserSession(req, user);
    addFlash(
      req,
      `Signed in to Administrator Console as ${user.name}.`,
      "success"
    );
    res.redirect("/admin/dashboard");
  });

  const handleLogout = (req: Request, res: Response) => {
    logoutUserSession(req);
    addFlash(req, "You have been logged out securely.", "info");
    res.redirect("/");
  };
  app.post("/logout", handleLogout);
  app.get("/logout", handleLogout);

  // ------------------------------------------------------------------
  // STUDENT PORTAL ROUTES
  // ------------------------------------------------------------------

  app.get("/student/dashboard", studentRequired, (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const routeFilter = getQueryString(req, "route");

    const stats = store.getSystemStatistics();
    let buses = store.getAllBuses(search);
    if (routeFilter) {
      buses = buses.filter((b) => b.route === routeFilter);
    }

    const routes = store.getDistinctRoutes();
    const recentCrowd = store.getCrowdRecords().slice(0, 5);
    const recentArrivals = store.getArrivalRecords().slice(0, 6);
    const recentPrediction = req.session.recentCrowdPrediction ?? null;
    const recentArrivalPrediction = req.session.recentArrivalPrediction ?? null;

    const allBuses = store.getAllBuses();
    const upcomingBuses = allBuses.map((bus) => {
      const busCrowd = store.getCrowdRecords({ busNumber: bus.bus_number });
      const busArrivals = store.getArrivalRecords({ busNumber: bus.bus_number });
      return {
        bus_number: bus.bus_number,
        route: bus.route,
        capacity: bus.capacity,
        latest_crowd: busCrowd[0] ?? null,
        latest_arrival: busArrivals[0] ?? null,
      };
    });

    res.render("student_dashboard.html", {
      stats,
      buses,
      routes,
      search,
      route_filter: routeFilter,
      recent_crowd: recentCrowd,
      recent_arrivals: recentArrivals,
      upcoming_buses: upcomingBuses,
      recent_prediction: recentPrediction,
      recent_arrival_prediction: recentArrivalPrediction,
      charts_json: JSON.stringify(stats.charts),
    });
  });

  app.get("/student/predict-crowd", studentRequired, (_req: Request, res: Response) => {
    const buses = store.getAllBuses();
    const routes = store.getDistinctRoutes();
    const formValues = {
      bus_number: buses[0]?.bus_number ?? "",
      route: routes[0] ?? "",
      travel_date: formatLocalDateIso(new Date()),
      travel_time: "08:00",
    };
    res.render("crowd_prediction.html", {
      buses,
      routes,
      prediction: null,
      form_values: formValues,
    });
  });

  app.post("/student/predict-crowd", studentRequired, (req: Request, res: Response) => {
    const buses = store.getAllBuses();
    const routes = store.getDistinctRoutes();
    const formValues = {
      bus_number: getBodyString(req, "bus_number"),
      route: getBodyString(req, "route"),
      travel_date: getBodyString(req, "travel_date"),
      travel_time: getBodyString(req, "travel_time"),
    };
    let prediction = null;

    try {
      const busNumber = validateBusNumber(formValues.bus_number);
      const route = validateNonEmpty(formValues.route, "Route", 100);
      const travelDateIso = parseDateStr(formValues.travel_date, "Travel date");
      const travelTimeHhmm = parseTimeStr(formValues.travel_time, "Travel time");

      prediction = runCrowdPrediction(
        store,
        busNumber,
        route,
        travelDateIso,
        travelTimeHhmm
      );
      req.session.recentCrowdPrediction = prediction;
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }

    res.render("crowd_prediction.html", {
      buses,
      routes,
      prediction,
      form_values: formValues,
    });
  });

  app.get("/student/predict-arrival", studentRequired, (_req: Request, res: Response) => {
    const buses = store.getAllBuses();
    const busStops = store.getDistinctBusStops();
    const formValues = {
      bus_number: buses[0]?.bus_number ?? "",
      bus_stop: busStops[0] ?? "",
      travel_date: formatLocalDateIso(new Date()),
      scheduled_time: "08:00",
    };
    res.render("arrival_prediction.html", {
      buses,
      bus_stops: busStops,
      prediction: null,
      form_values: formValues,
    });
  });

  app.post("/student/predict-arrival", studentRequired, (req: Request, res: Response) => {
    const buses = store.getAllBuses();
    const busStops = store.getDistinctBusStops();
    const formValues = {
      bus_number: getBodyString(req, "bus_number"),
      bus_stop: getBodyString(req, "bus_stop"),
      travel_date: getBodyString(req, "travel_date"),
      scheduled_time: getBodyString(req, "scheduled_time"),
    };
    let prediction = null;

    try {
      const busNumber = validateBusNumber(formValues.bus_number);
      const busStop = validateNonEmpty(formValues.bus_stop, "Bus stop", 100);
      const travelDateIso = parseDateStr(formValues.travel_date, "Travel date");
      const scheduledHhmm = parseTimeStr(
        formValues.scheduled_time,
        "Scheduled arrival time"
      );

      prediction = runArrivalPrediction(
        store,
        busNumber,
        busStop,
        travelDateIso,
        scheduledHhmm
      );
      req.session.recentArrivalPrediction = prediction;
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }

    res.render("arrival_prediction.html", {
      buses,
      bus_stops: busStops,
      prediction,
      form_values: formValues,
    });
  });

  app.get("/student/crowd-history", studentRequired, (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const busFilter = getQueryString(req, "bus_number");
    const routeFilter = getQueryString(req, "route");
    const dateFilter = getQueryString(req, "travel_date");

    let normalizedDate = "";
    if (dateFilter) {
      try {
        normalizedDate = parseDateStr(dateFilter, "Filter date");
      } catch {
        addFlash(req, "Invalid filter date format; showing all dates.", "warning");
      }
    }

    const records = store.getCrowdRecords({
      search,
      busNumber: busFilter,
      route: routeFilter,
      travelDate: normalizedDate,
    });
    const stats = store.getSystemStatistics();
    res.render("crowd_history.html", {
      records,
      buses: store.getAllBuses(),
      routes: store.getDistinctRoutes(),
      filters: {
        search,
        bus_number: busFilter,
        route: routeFilter,
        travel_date: dateFilter,
      },
      charts_json: JSON.stringify(stats.charts),
    });
  });

  app.get("/student/arrival-history", studentRequired, (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const busFilter = getQueryString(req, "bus_number");
    const stopFilter = getQueryString(req, "bus_stop");
    const dateFilter = getQueryString(req, "travel_date");

    let normalizedDate = "";
    if (dateFilter) {
      try {
        normalizedDate = parseDateStr(dateFilter, "Filter date");
      } catch {
        addFlash(req, "Invalid filter date format; showing all dates.", "warning");
      }
    }

    const records = store.getArrivalRecords({
      search,
      busNumber: busFilter,
      busStop: stopFilter,
      travelDate: normalizedDate,
    });
    const stats = store.getSystemStatistics();
    res.render("arrival_history.html", {
      records,
      buses: store.getAllBuses(),
      bus_stops: store.getDistinctBusStops(),
      filters: {
        search,
        bus_number: busFilter,
        bus_stop: stopFilter,
        travel_date: dateFilter,
      },
      charts_json: JSON.stringify(stats.charts),
    });
  });

  // ------------------------------------------------------------------
  // ADMINISTRATOR PORTAL ROUTES
  // ------------------------------------------------------------------

  app.get("/admin/dashboard", adminRequired, (_req: Request, res: Response) => {
    const stats = store.getSystemStatistics();
    const recentUploads = store.getRecentUploads(6);
    const latestCrowd = store.getCrowdRecords().slice(0, 5);
    const latestArrivals = store.getArrivalRecords().slice(0, 5);
    const modelEval = getModelPerformance(store);

    res.render("admin_dashboard.html", {
      stats,
      recent_uploads: recentUploads,
      latest_crowd: latestCrowd,
      latest_arrivals: latestArrivals,
      model_eval: modelEval,
      charts_json: JSON.stringify(stats.charts),
    });
  });

  // --- Bus Management ---

  app.get("/admin/buses", adminRequired, (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const buses = store.getAllBuses(search);
    res.render("manage_buses.html", { buses, search });
  });

  app.post("/admin/buses", adminRequired, (req: Request, res: Response) => {
    try {
      const busNumber = validateBusNumber(getBodyString(req, "bus_number"));
      const route = validateNonEmpty(getBodyString(req, "route"), "Route", 100);
      const capacity = parsePositiveInt(
        getBodyString(req, "capacity"),
        "Capacity",
        1,
        200
      );
      if (store.getBusByNumber(busNumber)) {
        addFlash(req, `Bus ${busNumber} already exists.`, "danger");
      } else {
        store.createBus(busNumber, route, capacity);
        addFlash(req, `Bus ${busNumber} (${route}) added successfully.`, "success");
        res.redirect("/admin/buses");
        return;
      }
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    const search = getQueryString(req, "search");
    res.render("manage_buses.html", { buses: store.getAllBuses(search), search });
  });

  app.post("/admin/buses/edit/:busId", adminRequired, (req: Request, res: Response) => {
    const busId = Number(req.params.busId);
    const bus = store.getBusById(busId);
    if (!bus) {
      addFlash(req, "Bus record not found.", "danger");
      res.redirect("/admin/buses");
      return;
    }
    try {
      const busNumber = validateBusNumber(getBodyString(req, "bus_number"));
      const route = validateNonEmpty(getBodyString(req, "route"), "Route", 100);
      const capacity = parsePositiveInt(
        getBodyString(req, "capacity"),
        "Capacity",
        1,
        200
      );
      store.updateBus(busId, busNumber, route, capacity);
      addFlash(req, `Bus ${busNumber} updated successfully.`, "success");
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.redirect("/admin/buses");
  });

  app.post("/admin/buses/delete/:busId", adminRequired, (req: Request, res: Response) => {
    const busId = Number(req.params.busId);
    const bus = store.getBusById(busId);
    if (!bus) {
      addFlash(req, "Bus record not found.", "danger");
      res.redirect("/admin/buses");
      return;
    }
    try {
      store.deleteBus(busId);
      addFlash(req, `Bus ${bus.bus_number} deleted.`, "success");
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.redirect("/admin/buses");
  });

  // --- Crowd Management ---

  const renderManageCrowd = (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const busFilter = getQueryString(req, "bus_number");
    const routeFilter = getQueryString(req, "route");
    const dateFilter = getQueryString(req, "travel_date");
    let normDate = "";
    if (dateFilter) {
      try {
        normDate = parseDateStr(dateFilter, "Filter date");
      } catch {
        addFlash(req, "Invalid filter date ignored.", "warning");
      }
    }
    const records = store.getCrowdRecords({
      search,
      busNumber: busFilter,
      route: routeFilter,
      travelDate: normDate,
    });
    res.render("manage_crowd.html", {
      records,
      buses: store.getAllBuses(),
      routes: store.getDistinctRoutes(),
      filters: {
        search,
        bus_number: busFilter,
        route: routeFilter,
        travel_date: dateFilter,
      },
    });
  };

  app.get("/admin/crowd", adminRequired, renderManageCrowd);

  app.post("/admin/crowd", adminRequired, (req: Request, res: Response) => {
    try {
      const busId = Number(getBodyString(req, "bus_id") || 0);
      const bus = store.getBusById(busId);
      if (!bus) throw new Error("Please select a valid bus.");
      const validated = validateCrowdRecordFields(
        bus.bus_number,
        bus.route,
        getBodyString(req, "travel_date"),
        getBodyString(req, "travel_time"),
        getBodyString(req, "passenger_count"),
        getBodyString(req, "capacity") || bus.capacity
      );
      store.createCrowdRecord(
        busId,
        validated.travelDate,
        validated.travelTime,
        validated.passengerCount,
        validated.capacity
      );
      addFlash(req, "Crowd history record added.", "success");
      res.redirect("/admin/crowd");
      return;
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    renderManageCrowd(req, res);
  });

  app.post("/admin/crowd/edit/:recordId", adminRequired, (req: Request, res: Response) => {
    const recordId = Number(req.params.recordId);
    const existing = store.getCrowdRecordById(recordId);
    if (!existing) {
      addFlash(req, "Crowd record not found.", "danger");
      res.redirect("/admin/crowd");
      return;
    }
    try {
      const busId = Number(getBodyString(req, "bus_id") || existing.bus_id);
      const bus = store.getBusById(busId);
      if (!bus) throw new Error("Selected bus does not exist.");
      const validated = validateCrowdRecordFields(
        bus.bus_number,
        bus.route,
        getBodyString(req, "travel_date"),
        getBodyString(req, "travel_time"),
        getBodyString(req, "passenger_count"),
        getBodyString(req, "capacity") || bus.capacity
      );
      store.updateCrowdRecord(
        recordId,
        busId,
        validated.travelDate,
        validated.travelTime,
        validated.passengerCount,
        validated.capacity
      );
      addFlash(req, "Crowd history record updated.", "success");
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.redirect("/admin/crowd");
  });

  app.post("/admin/crowd/delete/:recordId", adminRequired, (req: Request, res: Response) => {
    const recordId = Number(req.params.recordId);
    if (!store.getCrowdRecordById(recordId)) {
      addFlash(req, "Crowd record not found.", "danger");
    } else {
      store.deleteCrowdRecord(recordId);
      addFlash(req, "Crowd history record deleted.", "success");
    }
    res.redirect("/admin/crowd");
  });

  // --- Arrival Management ---

  const renderManageArrival = (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const busFilter = getQueryString(req, "bus_number");
    const stopFilter = getQueryString(req, "bus_stop");
    const dateFilter = getQueryString(req, "travel_date");
    let normDate = "";
    if (dateFilter) {
      try {
        normDate = parseDateStr(dateFilter, "Filter date");
      } catch {
        addFlash(req, "Invalid filter date ignored.", "warning");
      }
    }
    const records = store.getArrivalRecords({
      search,
      busNumber: busFilter,
      busStop: stopFilter,
      travelDate: normDate,
    });
    res.render("manage_arrival.html", {
      records,
      buses: store.getAllBuses(),
      bus_stops: store.getDistinctBusStops(),
      filters: {
        search,
        bus_number: busFilter,
        bus_stop: stopFilter,
        travel_date: dateFilter,
      },
    });
  };

  app.get("/admin/arrivals", adminRequired, renderManageArrival);

  app.post("/admin/arrivals", adminRequired, (req: Request, res: Response) => {
    try {
      const busId = Number(getBodyString(req, "bus_id") || 0);
      const bus = store.getBusById(busId);
      if (!bus) throw new Error("Please select a valid bus.");
      const validated = validateArrivalRecordFields(
        bus.bus_number,
        getBodyString(req, "bus_stop"),
        getBodyString(req, "travel_date"),
        getBodyString(req, "scheduled_time"),
        getBodyString(req, "actual_arrival_time")
      );
      store.createArrivalRecord(
        busId,
        validated.travelDate,
        validated.busStop,
        validated.scheduledTime,
        validated.actualArrivalTime
      );
      addFlash(req, "Arrival history record added.", "success");
      res.redirect("/admin/arrivals");
      return;
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    renderManageArrival(req, res);
  });

  app.post("/admin/arrivals/edit/:recordId", adminRequired, (req: Request, res: Response) => {
    const recordId = Number(req.params.recordId);
    const existing = store.getArrivalRecordById(recordId);
    if (!existing) {
      addFlash(req, "Arrival record not found.", "danger");
      res.redirect("/admin/arrivals");
      return;
    }
    try {
      const busId = Number(getBodyString(req, "bus_id") || existing.bus_id);
      const bus = store.getBusById(busId);
      if (!bus) throw new Error("Selected bus does not exist.");
      const validated = validateArrivalRecordFields(
        bus.bus_number,
        getBodyString(req, "bus_stop"),
        getBodyString(req, "travel_date"),
        getBodyString(req, "scheduled_time"),
        getBodyString(req, "actual_arrival_time")
      );
      store.updateArrivalRecord(
        recordId,
        busId,
        validated.travelDate,
        validated.busStop,
        validated.scheduledTime,
        validated.actualArrivalTime
      );
      addFlash(req, "Arrival history record updated.", "success");
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.redirect("/admin/arrivals");
  });

  app.post("/admin/arrivals/delete/:recordId", adminRequired, (req: Request, res: Response) => {
    const recordId = Number(req.params.recordId);
    if (!store.getArrivalRecordById(recordId)) {
      addFlash(req, "Arrival record not found.", "danger");
    } else {
      store.deleteArrivalRecord(recordId);
      addFlash(req, "Arrival history record deleted.", "success");
    }
    res.redirect("/admin/arrivals");
  });

  // --- CSV Upload & Templates ---

  app.get("/admin/upload", adminRequired, (_req: Request, res: Response) => {
    res.render("upload.html", {
      upload_report: null,
      recent_uploads: store.getRecentUploads(15),
    });
  });

  app.post(
    "/admin/upload",
    adminRequired,
    upload.single("csv_file"),
    validateCsrfToken,
    (req: Request, res: Response) => {
      const uploadType = getBodyString(req, "upload_type").trim();
      const adminId = Number(res.locals.current_user?.id ?? 0);
      const uploadReport = processCsvUpload(store, req.file, uploadType, adminId);

      const category =
        uploadReport.imported > 0 && uploadReport.rejected === 0
          ? "success"
          : uploadReport.imported > 0
            ? "warning"
            : "danger";
      addFlash(req, uploadReport.message, category);

      res.render("upload.html", {
        upload_report: uploadReport,
        recent_uploads: store.getRecentUploads(15),
      });
    }
  );

  app.get("/admin/download-template/:templateType", adminRequired, (req: Request, res: Response) => {
    const templateType = req.params.templateType;
    let filename: string | null = null;
    if (templateType === "crowd") {
      filename = "crowd_history.csv";
    } else if (templateType === "arrival") {
      filename = "arrival_history.csv";
    }
    if (!filename) {
      addFlash(req, "Unknown CSV template requested.", "danger");
      res.redirect("/admin/upload");
      return;
    }
    res.download(path.join(SAMPLE_DATA_DIR, filename), filename);
  });

  // --- Students & Admin User Management ---

  app.get("/admin/students", adminRequired, (req: Request, res: Response) => {
    const search = getQueryString(req, "search");
    const students = store.getAllStudents(search);
    res.render("students.html", { students, search });
  });

  app.post("/admin/create-admin", adminRequired, (req: Request, res: Response) => {
    const name = getBodyString(req, "name");
    const email = getBodyString(req, "email");
    const password = getBodyString(req, "password");
    const confirm = getBodyString(req, "confirm_password");
    if (password !== confirm) {
      addFlash(req, "Administrator password and confirmation do not match.", "danger");
      res.redirect("/admin/students");
      return;
    }
    try {
      createAdminAccount(store, name, email, password);
      addFlash(
        req,
        `New administrator account '${email.toLowerCase()}' created.`,
        "success"
      );
    } catch (err) {
      addFlash(req, err instanceof Error ? err.message : String(err), "danger");
    }
    res.redirect("/admin/students");
  });

  // --- Model Performance ---

  app.get("/admin/model-performance", adminRequired, (_req: Request, res: Response) => {
    const evaluation = getModelPerformance(store);
    res.render("model_performance.html", {
      evaluation,
      evaluation_json: JSON.stringify(evaluation),
    });
  });

  // ------------------------------------------------------------------
  // ERROR HANDLERS
  // ------------------------------------------------------------------

  app.use((_req: Request, res: Response) => {
    res.status(404).render("errors/404.html");
  });

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      console.error("Unhandled server error:", err);
      res.status(500).render("errors/500.html");
    }
  );

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(ROOT_DIR, "server.ts");

if (isDirectRun) {
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`${APP_NAME} running on http://${HOST}:${PORT}`);
  });
}
