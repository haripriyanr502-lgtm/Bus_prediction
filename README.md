# College Bus Crowd Prediction System

> **"Travel Smarter. Know Your Bus Before You Board."**

A complete full-stack Python, Flask, SQLite, Bootstrap 5, Chart.js, and Scikit-learn web application that helps college students estimate expected bus occupancy and arrival delays from historical transportation records.

---

## Key Features

- **Student Portal**
  - Secure registration, login, and session management (Werkzeug PBKDF2-SHA256 hashing + CSRF protection).
  - Student Dashboard with real-time SQLite KPIs, bus/route search & filtering, historical crowd trends, and recent session predictions.
  - **Crowd Prediction**: Estimates expected passenger count, crowd percentage, and category (`LOW`, `MODERATE`, `HIGH`, `VERY HIGH`) using Scikit-learn regression or historical-average fallback.
  - **Bus Arrival Prediction**: Estimates arrival delay in minutes and predicted arrival time without fabricating live GPS tracking.
  - Interactive **Historical Crowd** and **Historical Arrival** analytics with Chart.js visualizations.

- **Administrator Portal**
  - Strictly separated administrator authentication (no public admin signup).
  - Secure CLI procedure to create the first administrator; subsequent administrators can only be created by an authenticated administrator.
  - Complete CRUD for Buses, Crowd History, and Arrival History (with foreign-key safety and duplicate prevention).
  - Transactional **CSV Bulk Upload** for Crowd and Arrival histories that appends valid rows, detects duplicates, rejects invalid rows with detailed error logs, and never overwrites existing records.
  - **Model Performance** dashboard displaying cross-validated MAE and RMSE across Random Forest, Gradient Boosting, and Ridge Regression.

---

## Project Structure

```text
Bus_prediction/
├── app.py
├── config.py
├── database.py
├── models.py
├── auth.py
├── predictions.py
├── requirements.txt
├── .env.example
├── .gitignore
├── database/
│   └── database.db
├── ml/
│   ├── crowd_model.py
│   ├── arrival_model.py
│   └── evaluation.py
├── utils/
│   ├── csv_handler.py
│   ├── validators.py
│   └── helpers.py
├── templates/
│   ├── base.html
│   ├── index.html
│   ├── ... (all 18 pages + errors/)
├── static/
│   ├── css/style.css
│   ├── js/script.js
│   └── images/bus-hero.svg
├── uploads/
├── sample_data/
│   ├── crowd_history.csv
│   └── arrival_history.csv
└── tests/
    └── test_app.py
```

---

## Windows Setup & Installation

1. **Create and activate a virtual environment**
   ```powershell
   python -m venv venv
   venv\Scripts\activate
   ```

2. **Install dependencies**
   ```powershell
   python -m pip install -r requirements.txt
   ```

3. **Configure environment variables (recommended)**
   Copy `.env.example` to `.env` and set a strong `SECRET_KEY`:
   ```powershell
   copy .env.example .env
   ```

4. **Create the first Administrator account**
   Run either the Flask CLI command:
   ```powershell
   flask --app app create-admin
   ```
   Or interactively via:
   ```powershell
   python app.py create-admin
   ```

5. **Run the application**
   ```powershell
   python app.py
   ```
   Open in your browser: `http://127.0.0.1:5000`

---

## Running Automated Tests

```powershell
python -m pytest -v
```

---

## Notes & Limitations

- Initial seeding populates 3 buses (`BUS01`, `BUS02`, `BUS03`), 10 crowd records, and 10 arrival records once on first database initialization.
- On small datasets (< 8 records), predictions automatically use a documented historical-average fallback; between 8 and 30 records, Scikit-learn predictions are marked as preliminary estimates.
- Live GPS hardware tracking is not connected; arrival statuses reflect calculated historical estimates and schedule comparisons.
