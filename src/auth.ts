/** Authentication, session management, CSRF protection, and RBAC middleware. */

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import type { ArrivalPredictionResult, CrowdPredictionResult } from "./predictions.js";
import type { TransitStore, UserRow } from "./store.js";
import {
  validateEmail,
  validateNonEmpty,
  validatePassword,
} from "./utils/validators.js";

export type FlashMessage = [string, string];

declare module "express-session" {
  interface SessionData {
    userId?: number;
    userRole?: "student" | "admin";
    userName?: string;
    csrfToken?: string;
    flashes?: FlashMessage[];
    recentCrowdPrediction?: CrowdPredictionResult;
    recentArrivalPrediction?: ArrivalPredictionResult;
  }
}

export interface SafeUser {
  id: number;
  name: string;
  email: string;
  role: "student" | "admin";
  created_at: string;
}

export function addFlash(
  req: Request,
  message: string,
  category: "success" | "danger" | "warning" | "info" = "info"
): void {
  if (!req.session.flashes) {
    req.session.flashes = [];
  }
  req.session.flashes.push([category, message]);
}

export function consumeFlashes(req: Request): FlashMessage[] {
  const messages = req.session.flashes ?? [];
  req.session.flashes = [];
  return messages;
}

export function ensureCsrfToken(req: Request): string {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  }
  return req.session.csrfToken;
}

export function validateCsrfToken(req: Request, res: Response, next: NextFunction): void {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const sessionToken = req.session.csrfToken;
    const submittedToken =
      (typeof req.body?.csrf_token === "string" ? req.body.csrf_token : "") ||
      (typeof req.headers["x-csrftoken"] === "string"
        ? req.headers["x-csrftoken"]
        : "");

    if (!sessionToken || !submittedToken) {
      res.status(403).render("errors/403.html");
      return;
    }

    const a = Buffer.from(sessionToken, "utf8");
    const b = Buffer.from(submittedToken, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).render("errors/403.html");
      return;
    }
  }
  next();
}

export function loadCurrentUser(
  store: TransitStore,
  req: Request
): SafeUser | null {
  const userId = req.session.userId;
  if (userId === undefined) return null;
  const user = store.getUserById(userId);
  if (!user) {
    req.session.userId = undefined;
    req.session.userRole = undefined;
    req.session.userName = undefined;
    return null;
  }
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    created_at: user.created_at,
  };
}

export function loginUserSession(req: Request, user: UserRow): void {
  req.session.userId = user.id;
  req.session.userRole = user.role;
  req.session.userName = user.name;
  req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  req.session.recentCrowdPrediction = undefined;
  req.session.recentArrivalPrediction = undefined;
}

export function logoutUserSession(req: Request): void {
  req.session.userId = undefined;
  req.session.userRole = undefined;
  req.session.userName = undefined;
  req.session.recentCrowdPrediction = undefined;
  req.session.recentArrivalPrediction = undefined;
  req.session.csrfToken = crypto.randomBytes(32).toString("hex");
}

export function registerStudent(
  store: TransitStore,
  name: string,
  email: string,
  password: string
): [boolean, string] {
  const cleanName = validateNonEmpty(name, "Full name", 100);
  const cleanEmail = validateEmail(email);
  const cleanPassword = validatePassword(password, 8);

  if (store.getUserByEmail(cleanEmail)) {
    return [false, "An account with this email address already exists."];
  }

  const hash = bcrypt.hashSync(cleanPassword, 10);
  store.createUser(cleanName, cleanEmail, hash, "student");
  return [true, "Student account created successfully. You may now log in."];
}

export function createAdminAccount(
  store: TransitStore,
  name: string,
  email: string,
  password: string
): number {
  const cleanName = validateNonEmpty(name, "Administrator name", 100);
  const cleanEmail = validateEmail(email);
  const cleanPassword = validatePassword(password, 8);

  if (store.getUserByEmail(cleanEmail)) {
    throw new Error("An account with this email address already exists.");
  }

  const hash = bcrypt.hashSync(cleanPassword, 10);
  return store.createUser(cleanName, cleanEmail, hash, "admin");
}

export function authenticateUser(
  store: TransitStore,
  email: string,
  password: string,
  expectedRole?: "student" | "admin"
): UserRow | null {
  let cleanEmail: string;
  try {
    cleanEmail = validateEmail(email);
  } catch {
    return null;
  }
  if (!password) return null;

  const user = store.getUserByEmail(cleanEmail);
  if (!user) return null;
  if (!bcrypt.compareSync(password, user.password_hash)) return null;
  if (expectedRole && user.role !== expectedRole) return null;
  return user;
}

export function studentRequired(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const user = res.locals.current_user as SafeUser | null;
  if (!user) {
    addFlash(req, "Please log in as a student to access that page.", "warning");
    res.redirect("/student/login");
    return;
  }
  if (user.role !== "student") {
    res.status(403).render("errors/403.html");
    return;
  }
  next();
}

export function adminRequired(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const user = res.locals.current_user as SafeUser | null;
  if (!user) {
    addFlash(req, "Administrator authentication is required.", "warning");
    res.redirect("/admin/login");
    return;
  }
  if (user.role !== "admin") {
    res.status(403).render("errors/403.html");
    return;
  }
  next();
}
