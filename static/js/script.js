/**
 * Client-side UI enhancements & Chart.js rendering helpers
 * College Bus Crowd Prediction System
 */

document.addEventListener("DOMContentLoaded", function () {
    initLiveClock();
    initBusFormSync();
});

function initLiveClock() {
    const clockEl = document.getElementById("liveClock");
    if (!clockEl) return;

    function updateClock() {
        const now = new Date();
        clockEl.textContent = now.toLocaleString(undefined, {
            weekday: "short",
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
    }
    updateClock();
    setInterval(updateClock, 1000);
}

/**
 * Sync selected bus option's route & capacity on prediction/admin forms.
 */
function initBusFormSync() {
    const busSelect = document.querySelector("[data-sync-bus]");
    if (!busSelect) return;

    const routeSelect = document.getElementById("routeInput");
    const capInput = document.getElementById("capacityInput");

    busSelect.addEventListener("change", function () {
        const opt = busSelect.options[busSelect.selectedIndex];
        if (!opt) return;
        const route = opt.getAttribute("data-route");
        const capacity = opt.getAttribute("data-capacity");

        if (routeSelect && route) {
            for (let i = 0; i < routeSelect.options.length; i++) {
                if (routeSelect.options[i].value === route) {
                    routeSelect.selectedIndex = i;
                    break;
                }
            }
        }
        if (capInput && capacity) {
            capInput.value = capacity;
        }
    });
}

/**
 * Render all dashboard and history charts if their canvas elements exist.
 */
function renderAnalyticsCharts(chartsData) {
    if (typeof Chart === "undefined" || !chartsData) return;

    const palette = {
        navy: "#1e3a8a",
        purple: "#7c3aed",
        sky: "#38bdf8",
        green: "#22c55e",
        amber: "#f59e0b",
        red: "#ef4444"
    };

    // 1. Crowd Distribution Doughnut
    const crowdDistEl = document.getElementById("crowdDistributionChart");
    if (crowdDistEl) {
        new Chart(crowdDistEl, {
            type: "doughnut",
            data: {
                labels: chartsData.category_labels || [],
                datasets: [{
                    data: chartsData.category_values || [],
                    backgroundColor: [palette.green, palette.sky, palette.amber, palette.red],
                    borderWidth: 2,
                    borderColor: "#ffffff"
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: "bottom" }
                }
            }
        });
    }

    // 2. Daily Crowd Trend Line Chart
    const dailyTrendEl = document.getElementById("dailyCrowdTrendChart");
    if (dailyTrendEl) {
        new Chart(dailyTrendEl, {
            type: "line",
            data: {
                labels: chartsData.daily_labels || [],
                datasets: [{
                    label: "Avg Crowd (%)",
                    data: chartsData.daily_avg_pct || [],
                    borderColor: palette.purple,
                    backgroundColor: "rgba(124, 58, 237, 0.14)",
                    borderWidth: 3,
                    tension: 0.35,
                    fill: true,
                    pointRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: { beginAtZero: true, max: 100, title: { display: true, text: "Crowd %" } }
                }
            }
        });
    }

    // 3. Bus-wise Passenger Comparison Bar Chart
    const busCompEl = document.getElementById("busComparisonChart");
    if (busCompEl) {
        new Chart(busCompEl, {
            type: "bar",
            data: {
                labels: chartsData.bus_labels || [],
                datasets: [{
                    label: "Avg Passengers",
                    data: chartsData.bus_avg_passengers || [],
                    backgroundColor: [palette.navy, palette.purple, palette.sky, "#4f46e5", "#0284c7"],
                    borderRadius: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: { beginAtZero: true, title: { display: true, text: "Passengers" } }
                }
            }
        });
    }

    // 4. Arrival Delay Trend Bar/Line Chart
    const delayTrendEl = document.getElementById("arrivalDelayChart");
    if (delayTrendEl) {
        const delayVals = chartsData.delay_values || [];
        new Chart(delayTrendEl, {
            type: "bar",
            data: {
                labels: chartsData.delay_labels || [],
                datasets: [{
                    label: "Delay (Minutes)",
                    data: delayVals,
                    backgroundColor: delayVals.map(v => v > 2 ? palette.red : (v < 0 ? palette.sky : palette.green)),
                    borderRadius: 6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: { title: { display: true, text: "Minutes (Actual - Scheduled)" } }
                }
            }
        });
    }

    // 5. Punctuality Statistics Doughnut
    const punctualityEl = document.getElementById("punctualityChart");
    if (punctualityEl) {
        new Chart(punctualityEl, {
            type: "doughnut",
            data: {
                labels: chartsData.punctuality_labels || [],
                datasets: [{
                    data: chartsData.punctuality_values || [],
                    backgroundColor: [palette.green, palette.red, palette.sky],
                    borderWidth: 2,
                    borderColor: "#ffffff"
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { position: "bottom" }
                }
            }
        });
    }

    // 6. Monthly Trend Chart
    const monthlyEl = document.getElementById("monthlyTrendChart");
    if (monthlyEl) {
        new Chart(monthlyEl, {
            type: "bar",
            data: {
                labels: chartsData.monthly_labels || [],
                datasets: [{
                    label: "Monthly Avg Crowd (%)",
                    data: chartsData.monthly_avg_pct || [],
                    backgroundColor: palette.purple,
                    borderRadius: 8
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                    y: { beginAtZero: true, max: 100 }
                }
            }
        });
    }
}

/**
 * Render ML Model Evaluation MAE/RMSE comparison chart.
 */
function renderModelEvaluationChart(evalData) {
    if (typeof Chart === "undefined" || !evalData) return;

    const crowdCanvas = document.getElementById("crowdModelEvalChart");
    if (crowdCanvas && evalData.crowd && evalData.crowd.sufficient_data) {
        const models = evalData.crowd.models || [];
        new Chart(crowdCanvas, {
            type: "bar",
            data: {
                labels: models.map(m => m.name),
                datasets: [
                    {
                        label: "MAE (Passengers)",
                        data: models.map(m => m.mae),
                        backgroundColor: "#6d28d9",
                        borderRadius: 6
                    },
                    {
                        label: "RMSE (Passengers)",
                        data: models.map(m => m.rmse),
                        backgroundColor: "#38bdf8",
                        borderRadius: 6
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: { y: { beginAtZero: true } }
            }
        });
    }

    const arrivalCanvas = document.getElementById("arrivalModelEvalChart");
    if (arrivalCanvas && evalData.arrival && evalData.arrival.sufficient_data) {
        const models = evalData.arrival.models || [];
        new Chart(arrivalCanvas, {
            type: "bar",
            data: {
                labels: models.map(m => m.name),
                datasets: [
                    {
                        label: "MAE (Minutes)",
                        data: models.map(m => m.mae),
                        backgroundColor: "#1e3a8a",
                        borderRadius: 6
                    },
                    {
                        label: "RMSE (Minutes)",
                        data: models.map(m => m.rmse),
                        backgroundColor: "#7c3aed",
                        borderRadius: 6
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                scales: { y: { beginAtZero: true } }
            }
        });
    }
}
