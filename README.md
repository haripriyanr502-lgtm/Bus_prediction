# College Bus Crowd Prediction System

> **"Travel Smarter. Know Your Bus Before You Board."**

A full-stack Node.js, Express, TypeScript, Nunjucks, Bootstrap 5, and Chart.js web application that helps college students estimate expected bus occupancy and arrival delays from historical transportation records.

---

## Key Features

- **Student Portal**
  - Secure registration, login, and session management (bcryptjs password hashing + CSRF protection).
  - Student Dashboard with real-time KPIs, bus/route search & filtering, historical crowd trends, and recent session predictions.
  - **Crowd Prediction**: Estimates expected passenger count, crowd percentage, and category (`LOW`, `MODERATE`, `HIGH`, `VERY HIGH`) using cross-validated regression models (Random Forest, Gradient Boosting, Ridge Regression) or historical-average fallback.
  - **Bus Arrival Prediction**: Estimates arrival delay in minutes and predicted arrival time without fabricating live GPS tracking.
  - Interactive **Historical Crowd** and **Historical Arrival** analytics with Chart.js visualizations.

- **Administrator Portal**
  - Strictly separated administrator authentication (no public admin signup).
  - Default preview admin account (`admin@college.edu` / `AdminPass123!`, configurable via `ADMIN_EMAIL` / `ADMIN_PASSWORD`).
  - Complete CRUD for Buses, Crowd History, and Arrival History (with referential integrity checks and duplicate prevention).
  - Transactional **CSV Bulk Upload** for Crowd and Arrival histories that appends valid rows, detects duplicates, rejects invalid rows with detailed error logs, and never overwrites existing records.
  - **Model Performance** dashboard displaying K-Fold cross-validated MAE and RMSE across Random Forest, Gradient Boosting, and Ridge Regression.

---

## Running Locally

```bash
npm install
npm run dev
```

The server listens on `http://0.0.0.0:3000`.

---

## Notes & Limitations

- Data is stored in an in-memory relational store seeded on startup with 3 buses (`BUS01`, `BUS02`, `BUS03`), 10 crowd records, and 10 arrival records.
- On small datasets (< 8 records), predictions automatically use a documented hierarchical historical-average fallback; between 8 and 30 records, ML predictions are marked as preliminary estimates.
- Live GPS hardware tracking is not connected; arrival statuses reflect calculated historical estimates and schedule comparisons.
