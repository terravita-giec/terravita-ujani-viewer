/* ==========================================================================
   TerraVita AquaTwin — Ujani Reservoir Digital Twin (app.js)
   ========================================================================== */

const twinConfig = {
  files: {
    waterMonthly: "data/water_extent_monthly.csv",
    twinBaseline: "data/twin_baseline.csv",
    forecast6m: "data/forecast_6month.csv",
    studyAreaGeoJson: "geo/study_area.geojson",
    waterPolygonsGeoJson: "geo/water_extent_polygons.geojson"
  },
  defaultCenter: [18.07, 75.12], // Approximate Ujani Reservoir area, Maharashtra
  defaultZoom: 10
};

const twinAppState = {
  waterRows: [],
  baselineRows: [],
  forecastRows: [],
  selectedYear: "all",
  activeMode: "baseline",
  leafletMap: null,
  leafletLayers: {
    studyArea: null,
    waterPolygons: null
  },
  cesiumViewer: null,
  charts: {
    water: null,
    forecast: null
  }
};

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */
function showToast(message) {
  const toastEl = document.getElementById("toast");
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add("show");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toastEl.classList.remove("show");
  }, 3200);
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setWidth(id, pct) {
  const el = document.getElementById(id);
  if (el) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    el.style.width = `${clamped}%`;
  }
}

function toNum(val) {
  if (val === null || val === undefined) return null;
  const cleaned = String(val).trim();
  if (!cleaned || cleaned.toLowerCase() === "na" || cleaned.toLowerCase() === "nan" || cleaned === "-") {
    return null;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function pickField(row, candidates) {
  if (!row) return undefined;
  const keys = Object.keys(row);
  for (const cand of candidates) {
    if (row[cand] !== undefined) return row[cand];
    const match = keys.find((k) => k.trim().toLowerCase() === cand.toLowerCase());
    if (match) return row[match];
  }
  return undefined;
}

function parseCsvFile(url) {
  return new Promise((resolve) => {
    if (typeof Papa === "undefined") {
      resolve([]);
      return;
    }
    Papa.parse(url, {
      download: true,
      header: true,
      skipEmptyLines: true,
      complete: (results) => resolve(Array.isArray(results.data) ? results.data : []),
      error: () => resolve([])
    });
  });
}

async function fetchJsonSafe(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------------------
   Navigation & Responsive Sidebar
   -------------------------------------------------------------------------- */
function initNavigation() {
  const menuBtn = document.getElementById("menuBtn");
  const sidebar = document.getElementById("sidebar");

  if (menuBtn && sidebar) {
    menuBtn.addEventListener("click", () => {
      const isOpen = sidebar.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(isOpen));
      resizeMaps();
    });
  }

  const navLinks = document.querySelectorAll(".nav-link");
  navLinks.forEach((link) => {
    link.addEventListener("click", () => {
      navLinks.forEach((l) => l.classList.remove("active"));
      link.classList.add("active");
      if (sidebar && sidebar.classList.contains("open")) {
        sidebar.classList.remove("open");
        if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
      }
    });
  });

  window.addEventListener("resize", () => {
    clearTimeout(initNavigation._rt);
    initNavigation._rt = setTimeout(resizeMaps, 150);
  });
}

function resizeMaps() {
  if (twinAppState.leafletMap) {
    twinAppState.leafletMap.invalidateSize();
  }
  if (twinAppState.cesiumViewer && typeof twinAppState.cesiumViewer.resize === "function") {
    twinAppState.cesiumViewer.resize();
  }
}

/* --------------------------------------------------------------------------
   Snapshot KPIs, Coverage Bars & Twin Inspector Sync
   -------------------------------------------------------------------------- */
function renderSnapshotAndCoverage() {
  const rows = twinAppState.waterRows;
  const baseline = twinAppState.baselineRows;

  let s2ImageSum = 0;
  let s1ImageSum = 0;
  let s2ValidMonths = 0;
  let s1ValidMonths = 0;

  rows.forEach((r) => {
    const s2Count = toNum(pickField(r, ["s2_count", "sentinel2_count", "s2_images", "s2_scenes"]));
    const s1Count = toNum(pickField(r, ["s1_count", "sentinel1_count", "s1_images", "s1_scenes"]));
    const s2Area = toNum(pickField(r, ["s2_area_km2", "s2_area", "sentinel2_km2", "s2_km2", "s2"]));
    const s1Area = toNum(pickField(r, ["s1_area_km2", "s1_area", "sentinel1_km2", "s1_km2", "s1"]));

    if (s2Count !== null) s2ImageSum += s2Count;
    if (s1Count !== null) s1ImageSum += s1Count;
    if (s2Area !== null || (s2Count !== null && s2Count > 0)) s2ValidMonths += 1;
    if (s1Area !== null || (s1Count !== null && s1Count > 0)) s1ValidMonths += 1;
  });

  const totalMonths = rows.length || 48;
  const s2Pct = rows.length ? Math.round((s2ValidMonths / totalMonths) * 100) : 0;
  const s1Pct = rows.length ? Math.round((s1ValidMonths / totalMonths) * 100) : 0;

  setText("s2Images", s2ImageSum > 0 ? s2ImageSum.toLocaleString() : `${s2ValidMonths} mo`);
  setText("s1Images", s1ImageSum > 0 ? s1ImageSum.toLocaleString() : `${s1ValidMonths} mo`);
  setText("monthCount", rows.length ? String(rows.length) : "—");

  // Baseline end volume
  let endVolumeText = "—";
  if (baseline.length > 0) {
    const lastRow = baseline[baseline.length - 1];
    const vol = toNum(pickField(lastRow, ["volume_mcm", "Volume (MCM)", "volume", "storage_mcm"]));
    if (vol !== null) {
      endVolumeText = `${vol.toFixed(1)} MCM`;
    }
  }
  setText("endVolume", endVolumeText);

  // Sync coverage labels & bars across Spatial and Digital Twin Inspector
  const s2Label = rows.length ? `${s2Pct}% (${s2ValidMonths}/${totalMonths} mo)` : "—";
  const s1Label = rows.length ? `${s1Pct}% (${s1ValidMonths}/${totalMonths} mo)` : "—";

  setText("s2Coverage", s2Label);
  setText("s1Coverage", s1Label);
  setWidth("s2CoverageBar", s2Pct);
  setWidth("s1CoverageBar", s1Pct);

  setText("twinS2Coverage", s2Label);
  setText("twinS1Coverage", s1Label);
  setWidth("twinS2CoverageBar", s2Pct);
  setWidth("twinS1CoverageBar", s1Pct);

  setText("twinStateLabel", baseline.length ? "Baseline Loaded" : "Awaiting Data");
}

/* --------------------------------------------------------------------------
   Water Extent Chart (with Gap Preservation & Year Filter)
   -------------------------------------------------------------------------- */
function getFilteredWaterRows() {
  if (twinAppState.selectedYear === "all") return twinAppState.waterRows;
  return twinAppState.waterRows.filter((r) => {
    const label = String(pickField(r, ["month", "date", "year_month", "period"]) || "");
    return label.startsWith(twinAppState.selectedYear);
  });
}

function renderWaterChart() {
  const canvas = document.getElementById("waterChart");
  if (!canvas || typeof Chart === "undefined") return;

  const filtered = getFilteredWaterRows();
  const labels = filtered.map((r, idx) =>
    String(pickField(r, ["month", "date", "year_month", "period"]) || `M${idx + 1}`)
  );

  // Preserve missing values as null so Chart.js shows gaps rather than interpolating
  const s2Series = filtered.map((r) =>
    toNum(pickField(r, ["s2_area_km2", "s2_area", "sentinel2_km2", "s2_km2", "s2", "area_s2"]))
  );
  const s1Series = filtered.map((r) =>
    toNum(pickField(r, ["s1_area_km2", "s1_area", "sentinel1_km2", "s1_km2", "s1", "area_s1"]))
  );

  setText(
    "waterRange",
    labels.length
      ? `Showing ${labels.length} monthly records (${labels[0]} – ${labels[labels.length - 1]})`
      : "No records available for selected filter"
  );

  if (twinAppState.charts.water) {
    twinAppState.charts.water.destroy();
  }

  twinAppState.charts.water = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Sentinel-2 (km²)",
          data: s2Series,
          borderColor: "#14b8a6",
          backgroundColor: "rgba(20, 184, 166, 0.14)",
          borderWidth: 2,
          pointRadius: 2.5,
          spanGaps: false,
          tension: 0.25
        },
        {
          label: "Sentinel-1 (km²)",
          data: s1Series,
          borderColor: "#38bdf8",
          backgroundColor: "rgba(56, 189, 248, 0.14)",
          borderWidth: 2,
          pointRadius: 2.5,
          spanGaps: false,
          tension: 0.25
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: {
          ticks: { color: "#94a3b8", maxTicksLimit: 12 },
          grid: { color: "rgba(148, 163, 184, 0.1)" }
        },
        y: {
          title: { display: true, text: "Surface Area (km²)", color: "#94a3b8" },
          ticks: { color: "#94a3b8" },
          grid: { color: "rgba(148, 163, 184, 0.1)" }
        }
      }
    }
  });
}

function initYearFilter() {
  const selectEl = document.getElementById("yearFilter");
  if (!selectEl) return;
  selectEl.addEventListener("change", (e) => {
    twinAppState.selectedYear = e.target.value;
    renderWaterChart();
  });
}

/* --------------------------------------------------------------------------
   Six-Month Forecast Summary & Chart
   -------------------------------------------------------------------------- */
function renderForecastSection() {
  const rows = twinAppState.forecastRows;
  const canvas = document.getElementById("forecastChart");

  const labels = rows.map((r, i) =>
    String(pickField(r, ["month", "date", "horizon", "step"]) || `Month ${i + 1}`)
  );
  const values = rows.map((r) =>
    toNum(pickField(r, ["forecast_area_km2", "forecast_km2", "predicted_km2", "area_km2", "forecast", "value"]))
  );
  const validNums = values.filter((v) => v !== null);

  if (validNums.length > 0) {
    const startVal = validNums[0];
    const endVal = validNums[validNums.length - 1];
    const deltaVal = endVal - startVal;
    const sign = deltaVal > 0 ? "+" : "";

    setText("forecastStart", `${startVal.toFixed(1)} km²`);
    setText("forecastEnd", `${endVal.toFixed(1)} km²`);
    setText("forecastChange", `${sign}${deltaVal.toFixed(1)} km²`);
  } else {
    setText("forecastStart", "—");
    setText("forecastEnd", "—");
    setText("forecastChange", "—");
  }

  if (!canvas || typeof Chart === "undefined" || labels.length === 0) return;

  if (twinAppState.charts.forecast) {
    twinAppState.charts.forecast.destroy();
  }

  twinAppState.charts.forecast = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Projected Water Extent (km²)",
          data: values,
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.16)",
          borderWidth: 2.5,
          pointRadius: 4,
          fill: true,
          spanGaps: false,
          tension: 0.25
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: "#cbd5e1" }
        }
      },
      scales: {
        x: {
          ticks: { color: "#94a3b8" },
          grid: { color: "rgba(148, 163, 184, 0.1)" }
        },
        y: {
          title: { display: true, text: "Predicted Area (km²)", color: "#94a3b8" },
          ticks: { color: "#94a3b8" },
          grid: { color: "rgba(148, 163, 184, 0.1)" }
        }
      }
    }
  });
}

/* --------------------------------------------------------------------------
   Six-Month Digital Twin Baseline Table
   -------------------------------------------------------------------------- */
function renderBaselineTable() {
  const tbody = document.getElementById("baselineTable");
  if (!tbody) return;

  const rows = twinAppState.baselineRows;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7">No baseline records found in twin_baseline.csv.</td></tr>`;
    return;
  }

  const fmt = (v, dec = 1) => (v === null ? "—" : v.toFixed(dec));

  tbody.innerHTML = rows
    .map((r) => {
      const month = pickField(r, ["month", "Month", "date", "period"]) || "—";
      const rain = toNum(pickField(r, ["rainfall_mm", "Rainfall (mm)", "rainfall", "rain_mm"]));
      const inflow = toNum(pickField(r, ["inflow_mcm", "Inflow (MCM)", "inflow"]));
      const release = toNum(pickField(r, ["release_mcm", "Release (MCM)", "release", "outflow_mcm"]));
      const evap = toNum(pickField(r, ["evaporation_mcm", "Evaporation (MCM)", "evaporation", "evap_mcm"]));
      const volume = toNum(pickField(r, ["volume_mcm", "Volume (MCM)", "volume", "storage_mcm"]));
      const fullness = toNum(pickField(r, ["fullness_pct", "Fullness (%)", "fullness", "fill_pct"]));

      return `
        <tr>
          <td>${month}</td>
          <td>${fmt(rain, 1)}</td>
          <td>${fmt(inflow, 1)}</td>
          <td>${fmt(release, 1)}</td>
          <td>${fmt(evap, 1)}</td>
          <td>${fmt(volume, 1)}</td>
          <td>${fmt(fullness, 1)}</td>
        </tr>
      `;
    })
    .join("");
}

/* --------------------------------------------------------------------------
   Spatial Viewers (Leaflet Fallback + Cesium 3D Viewer)
   -------------------------------------------------------------------------- */
async function initMaps() {
  const studyArea = await fetchJsonSafe(twinConfig.files.studyAreaGeoJson);
  const waterPolygons = await fetchJsonSafe(twinConfig.files.waterPolygonsGeoJson);

  // 1. Leaflet map for #reservoirMapOld (or fallback #reservoirMap)
  const leafletTargetId = document.getElementById("reservoirMapOld")
    ? "reservoirMapOld"
    : null;

  if (leafletTargetId && typeof L !== "undefined") {
    const map = L.map(leafletTargetId).setView(twinConfig.defaultCenter, twinConfig.defaultZoom);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 18
    }).addTo(map);

    const boundsGroup = L.featureGroup();

    if (studyArea) {
      const aoiLayer = L.geoJSON(studyArea, {
        style: { color: "#38bdf8", weight: 2, fillOpacity: 0.06 }
      }).addTo(map);
      twinAppState.leafletLayers.studyArea = aoiLayer;
      boundsGroup.addLayer(aoiLayer);
    }

    if (waterPolygons) {
      const polyLayer = L.geoJSON(waterPolygons, {
        style: { color: "#0ea5e9", weight: 1, fillColor: "#0284c7", fillOpacity: 0.35 }
      }).addTo(map);
      twinAppState.leafletLayers.waterPolygons = polyLayer;
      boundsGroup.addLayer(polyLayer);
    }

    if (boundsGroup.getLayers().length > 0 && boundsGroup.getBounds().isValid()) {
      map.fitBounds(boundsGroup.getBounds().pad(0.1));
    }

    twinAppState.leafletMap = map;
  }

  // 2. Cesium 3D Viewer for #reservoirMap
  const cesiumEl = document.getElementById("reservoirMap");
  if (cesiumEl && typeof Cesium !== "undefined") {
    try {
      const viewer = new Cesium.Viewer("reservoirMap", {
        animation: false,
        timeline: false,
        baseLayerPicker: false,
        geocoder: false,
        sceneModePicker: false,
        navigationHelpButton: false,
        homeButton: false,
        fullscreenButton: false
      });

      const dsGroup = [];

      if (studyArea) {
        const aoiDs = await Cesium.GeoJsonDataSource.load(studyArea, {
          stroke: Cesium.Color.CYAN.withAlpha(0.9),
          fill: Cesium.Color.CYAN.withAlpha(0.08),
          strokeWidth: 2
        });
        viewer.dataSources.add(aoiDs);
        dsGroup.push(aoiDs);
      }

      if (waterPolygons) {
        const polyDs = await Cesium.GeoJsonDataSource.load(waterPolygons, {
          stroke: Cesium.Color.DEEPSKYBLUE.withAlpha(0.85),
          fill: Cesium.Color.DODGERBLUE.withAlpha(0.42),
          strokeWidth: 1.5
        });
        viewer.dataSources.add(polyDs);
        dsGroup.push(polyDs);
      }

      if (dsGroup.length > 0) {
        await viewer.flyTo(dsGroup[0]);
      } else {
        viewer.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(
            twinConfig.defaultCenter[1],
            twinConfig.defaultCenter[0],
            35000
          )
        });
      }

      twinAppState.cesiumViewer = viewer;
    } catch {
      // Keep spatial container clean if Cesium WebGL/asset initialization is unavailable
    }
  }
}

/* --------------------------------------------------------------------------
   Bootstrap
   -------------------------------------------------------------------------- */
async function initTwinApp() {
  initNavigation();
  initYearFilter();

  const [waterRows, baselineRows, forecastRows] = await Promise.all([
    parseCsvFile(twinConfig.files.waterMonthly),
    parseCsvFile(twinConfig.files.twinBaseline),
    parseCsvFile(twinConfig.files.forecast6m)
  ]);

  twinAppState.waterRows = waterRows;
  twinAppState.baselineRows = baselineRows;
  twinAppState.forecastRows = forecastRows;

  renderSnapshotAndCoverage();
  renderWaterChart();
  renderForecastSection();
  renderBaselineTable();
  await initMaps();

  if (!waterRows.length && !baselineRows.length && !forecastRows.length) {
    showToast("Run via a local/static web server so CSV & GeoJSON files load.");
  }
}

document.addEventListener("DOMContentLoaded", initTwinApp);
