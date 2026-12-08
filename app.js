/* =========================================================
   TerraVita AquaTwin · Ujani Reservoir viewer
   app.js

   Loads four CSV files and two GeoJSON files, then renders:
   - hero figures
   - observed water-extent chart, statistics and coverage
   - six-month forecast chart and summary
   - water-balance chart and table
   - 3D reservoir map (CesiumJS) with layer and month controls

   Missing values stay null, so charts show gaps, not zeros.
   ========================================================= */

(() => {
  "use strict";


  /* 1. Configuration
     ========================================================= */

  const FILES = {
    water: "data/water_extent_monthly.csv",
    forecast: "data/forecast_6month.csv",
    baseline: "data/twin_baseline.csv",
    studyArea: "geo/study_area.geojson",
    polygons: "geo/water_extent_polygons.geojson"
  };

  const RESERVOIR = {
    name: "Ujani Reservoir",
    lat: 18.07,
    lng: 75.11,
    viewHeight: 60000
  };

  const COLORS = {
    s2: "#0e7c72",
    s1: "#6b5b95",
    combined: "#1d4e6b",
    combinedFill: "rgba(29, 78, 107, 0.10)",
    forecast: "#a86f12",
    inflow: "rgba(14, 124, 114, 0.38)",
    storage: "#1d4e6b",
    release: "#6d7d86",
    grid: "rgba(20, 33, 43, 0.08)",
    tick: "#4b5b64",
    ink: "#14212b",
    paper: "#f4f6f5"
  };

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const REDUCE_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;


  /* 2. State
     ========================================================= */

  const state = {
    water: [],
    forecast: [],
    baseline: [],
    series: "compare",    // compare | combined | s2 | s1
    year: "all",
    month: null,          // selected water-extent polygon month, "YYYY-MM"
    monthAreas: {}
  };

  const charts = {};

  let viewer = null;
  let studyLayer = null;
  let polygonLayer = null;
  let studyRectangle = null;


  /* 3. DOM and formatting helpers
     ========================================================= */

  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  function setText(id, text) {
    const element = document.getElementById(id);
    if (element) element.textContent = text;
  }

  function setBar(id, percent) {
    const element = document.getElementById(id);
    if (element) {
      const safe = Math.max(0, Math.min(100, percent));
      element.style.width = `${safe}%`;
    }
  }

  function notify(message) {
    const box = document.getElementById("notice");
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
  }

  function showMapMessage(message) {
    const box = document.getElementById("mapMessage");
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
  }

  function parseYearMonth(value) {
    const match = /^(\d{4})-(\d{2})/.exec(String(value ?? "").trim());
    if (!match) return null;
    const month = Number(match[2]);
    if (month < 1 || month > 12) return null;
    return { year: Number(match[1]), month };
  }

  function keyOf(ym) {
    return `${ym.year}-${String(ym.month).padStart(2, "0")}`;
  }

  function labelOf(ym) {
    return `${MONTHS[ym.month - 1]} ${ym.year}`;
  }

  function labelFromKey(key) {
    const ym = parseYearMonth(key);
    return ym ? labelOf(ym) : key;
  }

  function toNumber(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    if (text === "") return null;
    const number = Number(text);
    return Number.isFinite(number) ? number : null;
  }

  function format(value, digits = 2) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    return value.toLocaleString("en-GB", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function formatSigned(value, digits = 2) {
    if (value === null || value === undefined || !Number.isFinite(value)) return "—";
    const sign = value < 0 ? "−" : value > 0 ? "+" : "";
    return `${sign}${format(Math.abs(value), digits)}`;
  }

  function summarise(values) {
    const clean = values.filter(value => value !== null && Number.isFinite(value));
    if (!clean.length) return null;
    const total = clean.reduce((sum, value) => sum + value, 0);
    return {
      min: Math.min(...clean),
      max: Math.max(...clean),
      mean: total / clean.length,
      count: clean.length
    };
  }


  /* 4. Loading
     ========================================================= */

  async function fetchText(url) {
    const response = await fetch(url, { cache: "no-cache" });
    if (!response.ok) {
      throw new Error(`${url} returned HTTP ${response.status}`);
    }
    return response.text();
  }

  async function loadCSV(url) {
    if (!window.Papa) {
      throw new Error("PapaParse did not load.");
    }
    const text = await fetchText(url);
    const parsed = Papa.parse(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: header => header.trim()
    });
    if (parsed.errors && parsed.errors.length) {
      console.warn(`CSV warnings in ${url}:`, parsed.errors);
    }
    return parsed.data;
  }

  async function loadJSON(url) {
    return JSON.parse(await fetchText(url));
  }


  /* 5. Normalising the data
     ========================================================= */

  function normaliseWater(rows) {
    return rows
      .map(row => {
        const ym = parseYearMonth(row.month || row.date);
        if (!ym) return null;
        return {
          key: keyOf(ym),
          label: labelOf(ym),
          year: ym.year,
          combined: toNumber(row.water_km2),
          s2: toNumber(row.s2_water_km2),
          s1: toNumber(row.s1_water_km2)
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  function normaliseForecast(rows) {
    return rows
      .map(row => {
        const ym = parseYearMonth(row.date);
        const value = toNumber(row.water_km2_forecast);
        if (!ym || value === null) return null;
        return { key: keyOf(ym), label: labelOf(ym), value };
      })
      .filter(Boolean)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  function normaliseBaseline(rows) {
    return rows
      .map(row => {
        const ym = parseYearMonth(row.date);
        if (!ym) return null;
        return {
          key: keyOf(ym),
          label: labelOf(ym),
          rain: toNumber(row.rain_mm),
          inflow: toNumber(row.inflow_mcm),
          release: toNumber(row.release_mcm),
          evap: toNumber(row.evap_mcm),
          volume: toNumber(row.volume_mcm),
          percent: toNumber(row.percent_full)
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }


  /* 6. Chart helpers
     ========================================================= */

  function setupChartDefaults() {
    if (!window.Chart) return;
    Chart.defaults.font.family = '"Atkinson Hyperlegible", system-ui, sans-serif';
    Chart.defaults.font.size = 13;
    Chart.defaults.color = COLORS.tick;
    Chart.defaults.animation = REDUCE_MOTION ? false : { duration: 650 };
  }

  function upsertChart(name, canvasId, config) {
    if (!window.Chart) return null;
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    if (charts[name]) charts[name].destroy();
    charts[name] = new Chart(canvas, config);
    return charts[name];
  }

  function baseOptions(yTitle) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "start",
          labels: {
            usePointStyle: true,
            pointStyle: "line",
            boxWidth: 28,
            boxHeight: 2,
            padding: 18,
            color: COLORS.ink
          }
        },
        tooltip: {
          backgroundColor: COLORS.ink,
          titleColor: "#ffffff",
          bodyColor: COLORS.paper,
          padding: 12,
          cornerRadius: 2,
          boxPadding: 4,
          filter: item => item.parsed.y !== null
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 }
        },
        y: {
          beginAtZero: true,
          border: { display: false },
          grid: { color: COLORS.grid },
          title: { display: Boolean(yTitle), text: yTitle, color: COLORS.tick }
        }
      }
    };
  }

  function lineDataset(label, data, color, extra = {}) {
    return {
      label,
      data,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 2,
      pointRadius: 2.5,
      pointHoverRadius: 5,
      tension: 0,          // straight segments: no implied values between months
      spanGaps: false,
      ...extra
    };
  }


  /* 7. Hero figures
     ========================================================= */

  function renderHero() {
    const observed = state.water.filter(row => row.combined !== null);
    const latest = observed[observed.length - 1];
    const stats = summarise(observed.map(row => row.combined));
    const first = state.water[0];
    const last = state.water[state.water.length - 1];

    if (latest) {
      setText("heroLatest", `${format(latest.combined)} km²`);
      setText("heroLatestMonth", latest.label);
    }

    if (stats && first && last) {
      setText("heroMean", `${format(stats.mean)} km²`);
      setText("heroMeanRange", `${first.label} to ${last.label}`);
    }

    if (state.water.length) {
      const missing = state.water
        .filter(row => row.combined === null)
        .map(row => row.label);

      setText("heroMonths", `${observed.length} of ${state.water.length}`);
      setText(
        "heroMonthsNote",
        missing.length ? `No usable image: ${missing.join(", ")}` : "Complete record"
      );
    }

    const fStart = state.forecast[0];
    const fEnd = state.forecast[state.forecast.length - 1];

    if (fStart && fEnd) {
      const change = fEnd.value - fStart.value;
      const percent = fStart.value !== 0 ? (change / fStart.value) * 100 : null;

      setText("heroForecastLabel", `Forecast change, ${fStart.label} to ${fEnd.label}`);
      setText("heroForecast", percent === null ? "—" : `${formatSigned(percent, 1)}%`);
      setText(
        "heroForecastNote",
        `From ${format(fStart.value)} to ${format(fEnd.value)} km²`
      );
    }

    const volumeRow = state.baseline[state.baseline.length - 1];

    if (volumeRow) {
      setText("heroVolumeLabel", `Scenario storage, ${volumeRow.label}`);
      setText("heroVolume", `${format(volumeRow.volume)} MCM`);
    }
  }


  /* 8. Observed water extent
     ========================================================= */

  function visibleWater() {
    return state.year === "all"
      ? state.water
      : state.water.filter(row => String(row.year) === state.year);
  }

  function renderObserved() {
    const rows = visibleWater();
    const labels = rows.map(row => row.label);
    const datasets = [];

    if (state.series === "compare") {
      datasets.push(lineDataset(
        "Sentinel-2 (optical)",
        rows.map(row => row.s2),
        COLORS.s2
      ));
      datasets.push(lineDataset(
        "Sentinel-1 (radar)",
        rows.map(row => row.s1),
        COLORS.s1,
        { borderDash: [6, 4] }
      ));
    } else if (state.series === "combined") {
      datasets.push(lineDataset(
        "Combined",
        rows.map(row => row.combined),
        COLORS.combined,
        { fill: "origin", backgroundColor: COLORS.combinedFill }
      ));
    } else if (state.series === "s2") {
      datasets.push(lineDataset("Sentinel-2 (optical)", rows.map(row => row.s2), COLORS.s2));
    } else {
      datasets.push(lineDataset("Sentinel-1 (radar)", rows.map(row => row.s1), COLORS.s1));
    }

    upsertChart("observed", "observedChart", {
      type: "line",
      data: { labels, datasets },
      options: baseOptions("Area (km²)")
    });

    renderObservedStats(rows);
  }

  function renderObservedStats(rows) {
    if (!rows.length) {
      setText("observedRange", "no records for this selection");
      return;
    }

    setText("observedRange", `${rows[0].label} to ${rows[rows.length - 1].label}`);

    const combined = summarise(rows.map(row => row.combined));

    if (combined) {
      const low = rows.find(row => row.combined === combined.min);
      const high = rows.find(row => row.combined === combined.max);

      setText("obsLow", `${format(combined.min)} km²`);
      setText("obsLowMonth", low ? low.label : "");
      setText("obsHigh", `${format(combined.max)} km²`);
      setText("obsHighMonth", high ? high.label : "");
      setText("obsMean", `${format(combined.mean)} km²`);
      setText("obsMeanCount", `Across ${combined.count} observed months`);
    } else {
      setText("obsLow", "—");
      setText("obsLowMonth", "");
      setText("obsHigh", "—");
      setText("obsHighMonth", "");
      setText("obsMean", "—");
      setText("obsMeanCount", "No observed months");
    }

    const total = rows.length;
    const s2Count = rows.filter(row => row.s2 !== null).length;
    const s1Count = rows.filter(row => row.s1 !== null).length;
    const share = count => (total ? (count / total) * 100 : 0);

    setText("s2Coverage", `${s2Count} of ${total} months`);
    setText("s1Coverage", `${s1Count} of ${total} months`);
    setBar("s2Bar", share(s2Count));
    setBar("s1Bar", share(s1Count));
  }

  function populateYears() {
    const select = document.getElementById("yearFilter");
    if (!select) return;

    const years = [...new Set(state.water.map(row => row.year))].sort((a, b) => a - b);

    const allOption = document.createElement("option");
    allOption.value = "all";
    allOption.textContent = "All years";

    const yearOptions = years.map(year => {
      const option = document.createElement("option");
      option.value = String(year);
      option.textContent = String(year);
      return option;
    });

    select.replaceChildren(allOption, ...yearOptions);
    select.value = "all";
  }


  /* 9. Six-month forecast
     ========================================================= */

  function renderForecast() {
    if (!state.forecast.length) {
      notify("No forecast values were found in forecast_6month.csv.");
      return;
    }

    const observed = state.water.slice(-12);
    const future = state.forecast;

    const labels = [
      ...observed.map(row => row.label),
      ...future.map(row => row.label)
    ];

    const observedValues = [
      ...observed.map(row => row.combined),
      ...future.map(() => null)
    ];

    const forecastValues = [
      ...observed.map(() => null),
      ...future.map(row => row.value)
    ];

    upsertChart("forecast", "forecastChart", {
      type: "line",
      data: {
        labels,
        datasets: [
          lineDataset("Observed, combined", observedValues, COLORS.combined, { borderWidth: 2 }),
          lineDataset("Forecast", forecastValues, COLORS.forecast, {
            borderWidth: 2.25,
            borderDash: [7, 5],
            pointRadius: 3.5
          })
        ]
      },
      options: baseOptions("Area (km²)")
    });

    const start = future[0];
    const end = future[future.length - 1];
    const change = end.value - start.value;
    const percent = start.value !== 0 ? (change / start.value) * 100 : null;

    setText("forecastStart", `${format(start.value)} km²`);
    setText("forecastStartMonth", start.label);
    setText("forecastEnd", `${format(end.value)} km²`);
    setText("forecastEndMonth", end.label);
    setText("forecastChange", `${formatSigned(change)} km²`);
    setText(
      "forecastChangeNote",
      percent === null ? "" : `${formatSigned(percent, 1)}% from the starting value`
    );
  }


  /* 10. Water-balance scenario
     ========================================================= */

  function renderBalance() {
    if (!state.baseline.length) {
      notify("No scenario values were found in twin_baseline.csv.");
      return;
    }

    const rows = state.baseline;

    upsertChart("balance", "balanceChart", {
      type: "bar",
      data: {
        labels: rows.map(row => row.label),
        datasets: [
          {
            type: "bar",
            label: "Inflow (MCM)",
            data: rows.map(row => row.inflow),
            backgroundColor: COLORS.inflow,
            borderRadius: 0,
            order: 2
          },
          {
            type: "line",
            label: "Storage (MCM)",
            data: rows.map(row => row.volume),
            borderColor: COLORS.storage,
            backgroundColor: COLORS.storage,
            borderWidth: 2.25,
            pointRadius: 3,
            tension: 0,
            order: 1
          },
          {
            type: "line",
            label: "Release (MCM)",
            data: rows.map(row => row.release),
            borderColor: COLORS.release,
            backgroundColor: COLORS.release,
            borderWidth: 1.75,
            borderDash: [4, 4],
            pointRadius: 0,
            tension: 0,
            order: 0
          }
        ]
      },
      options: baseOptions("Million cubic metres")
    });
  }

  function renderBalanceTable() {
    const body = document.getElementById("balanceBody");
    if (!body) return;

    if (!state.baseline.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 7;
      cell.textContent = "No scenario values are available.";
      row.appendChild(cell);
      body.replaceChildren(row);
      return;
    }

    const rows = state.baseline.map(item => {
      const tr = document.createElement("tr");
      const cells = [
        { text: item.label, header: true },
        { text: format(item.rain, 1) },
        { text: format(item.inflow, 2) },
        { text: format(item.release, 2) },
        { text: format(item.evap, 2) },
        { text: format(item.volume, 2) },
        { text: format(item.percent, 1) }
      ];

      cells.forEach(cell => {
        const element = document.createElement(cell.header ? "th" : "td");
        if (cell.header) element.scope = "row";
        element.textContent = cell.text;
        tr.appendChild(element);
      });

      return tr;
    });

    body.replaceChildren(...rows);
  }


  /* 11. Cesium 3D map
     ========================================================= */

  function rectangleFromGeoJSON(geojson) {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;

    const walk = node => {
      if (typeof node[0] === "number") {
        const [x, y] = node;
        west = Math.min(west, x);
        east = Math.max(east, x);
        south = Math.min(south, y);
        north = Math.max(north, y);
      } else {
        node.forEach(walk);
      }
    };

    const features = geojson.type === "FeatureCollection"
      ? geojson.features
      : [geojson];

    features.forEach(feature => {
      if (feature.geometry) walk(feature.geometry.coordinates);
    });

    if (!Number.isFinite(west)) return null;

    return Cesium.Rectangle.fromDegrees(west, south, east, north);
  }

  function resetView() {
    if (!viewer) return;

    if (studyRectangle) {
      viewer.camera.flyTo({ destination: studyRectangle, duration: 1.2 });
    } else {
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(RESERVOIR.lng, RESERVOIR.lat, RESERVOIR.viewHeight),
        duration: 1.2
      });
    }
  }

  function buildMonthChips(features) {
    const container = document.getElementById("monthChips");
    if (!container) return;

    const seen = new Set();
    const months = [];

    features.forEach(feature => {
      const key = feature.properties && feature.properties.month;
      if (key && !seen.has(key)) {
        seen.add(key);
        months.push({ key, area: feature.properties.area_km2 });
      }
    });

    months.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    state.monthAreas = {};
    months.forEach(month => {
      state.monthAreas[month.key] = month.area;
    });

    const buttons = months.map((month, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.value = month.key;
      button.textContent = labelFromKey(month.key);
      button.setAttribute("aria-pressed", String(index === 0));
      return button;
    });

    container.replaceChildren(...buttons);
    state.month = months.length ? months[0].key : null;
  }

  function setPolygonMonth(key) {
    state.month = key;

    if (polygonLayer) {
      const now = Cesium.JulianDate.now();

      polygonLayer.entities.values.forEach(entity => {
        const props = entity.properties ? entity.properties.getValue(now) : {};
        entity.show = props.month === key;
      });
    }

    const area = state.monthAreas[key];
    setText(
      "polygonCaption",
      `Water-extent polygon for ${labelFromKey(key)}: ${format(area)} km². ` +
      "Satellite-derived and threshold-based, so treat the edges as approximate."
    );
  }

  async function initMap() {
    const host = document.getElementById("reservoirMap");
    if (!host) return;

    if (!window.Cesium) {
      showMapMessage("The 3D viewer could not load. Check your connection to cdn.jsdelivr.net.");
      return;
    }

    try {
      viewer = new Cesium.Viewer(host, {
        baseLayerPicker: false,
        geocoder: false,
        animation: false,
        timeline: false,
        sceneModePicker: false,
        navigationHelpButton: false,
        homeButton: false,
        fullscreenButton: true,
        infoBox: true,
        selectionIndicator: true,
        terrainProvider: new Cesium.EllipsoidTerrainProvider(),
        imageryProvider: new Cesium.OpenStreetMapImageryProvider({
          url: "https://tile.openstreetmap.org/"
        })
      });
    } catch (error) {
      console.error("Cesium viewer failed to start:", error);
      showMapMessage("This browser cannot start the 3D viewer. WebGL support is required.");
      return;
    }

    // Neutral base colour, so an unloaded basemap does not read as water.
    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#dfe7e6");
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#dfe7e6");

    viewer.entities.add({
      name: RESERVOIR.name,
      position: Cesium.Cartesian3.fromDegrees(RESERVOIR.lng, RESERVOIR.lat, 0),
      point: {
        pixelSize: 11,
        color: Cesium.Color.fromCssColorString("#8fd8cf"),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      },
      label: {
        text: RESERVOIR.name,
        font: "600 14px 'Atkinson Hyperlegible', sans-serif",
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.fromCssColorString(COLORS.ink),
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -14),
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      }
    });

    resetView();

    try {
      const [studyGeo, polygonGeo] = await Promise.all([
        loadJSON(FILES.studyArea),
        loadJSON(FILES.polygons)
      ]);

      studyRectangle = rectangleFromGeoJSON(studyGeo);

      studyLayer = await Cesium.GeoJsonDataSource.load(studyGeo, {
        stroke: Cesium.Color.fromCssColorString(COLORS.s2),
        fill: Cesium.Color.fromCssColorString(COLORS.s2).withAlpha(0.06),
        strokeWidth: 2,
        clampToGround: false
      });
      studyLayer.name = "Study area";
      viewer.dataSources.add(studyLayer);

      polygonLayer = await Cesium.GeoJsonDataSource.load(polygonGeo, {
        stroke: Cesium.Color.fromCssColorString(COLORS.s2),
        fill: Cesium.Color.fromCssColorString(COLORS.s2).withAlpha(0.55),
        strokeWidth: 1.5,
        clampToGround: false
      });
      polygonLayer.name = "Water extent";
      viewer.dataSources.add(polygonLayer);

      buildMonthChips(polygonGeo.features || []);

      if (state.month) {
        setPolygonMonth(state.month);
      } else {
        setText("polygonCaption", "No water-extent polygons were found.");
      }

      resetView();
    } catch (error) {
      console.error("Map layers failed to load:", error);
      setText("polygonCaption", "The study area or water-extent polygons could not be loaded.");
    }
  }


  /* 12. Controls and navigation
     ========================================================= */

  function bindSegmented(container, onChange) {
    if (!container) return;

    container.addEventListener("click", event => {
      const button = event.target.closest("button[data-value]");
      if (!button || !container.contains(button)) return;

      container.querySelectorAll("button[data-value]").forEach(item => {
        item.setAttribute("aria-pressed", String(item === button));
      });

      onChange(button.dataset.value);
    });
  }

  function bindControls() {
    bindSegmented($("#seriesToggle"), value => {
      state.series = value;
      renderObserved();
    });

    const yearSelect = document.getElementById("yearFilter");
    if (yearSelect) {
      yearSelect.addEventListener("change", () => {
        state.year = yearSelect.value;
        renderObserved();
      });
    }

    bindSegmented(document.getElementById("monthChips"), key => {
      setPolygonMonth(key);
    });

    const studyToggle = document.getElementById("layerStudy");
    if (studyToggle) {
      studyToggle.addEventListener("change", () => {
        if (studyLayer) studyLayer.show = studyToggle.checked;
      });
    }

    const waterToggle = document.getElementById("layerWater");
    if (waterToggle) {
      waterToggle.addEventListener("change", () => {
        if (polygonLayer) polygonLayer.show = waterToggle.checked;
      });
    }

    const resetButton = document.getElementById("resetView");
    if (resetButton) {
      resetButton.addEventListener("click", resetView);
    }
  }

  function initSectionNav() {
    const links = $$(".site-nav a");
    if (!links.length || !("IntersectionObserver" in window)) return;

    const linkById = {};
    links.forEach(link => {
      linkById[link.getAttribute("href").slice(1)] = link;
    });

    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        links.forEach(link => link.removeAttribute("aria-current"));
        const active = linkById[entry.target.id];
        if (active) active.setAttribute("aria-current", "true");
      });
    }, { rootMargin: "-40% 0px -55% 0px" });

    Object.keys(linkById).forEach(id => {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    });
  }


  /* 13. Rendering
     ========================================================= */

  function renderAll() {
    renderHero();
    renderObserved();
    renderForecast();
    renderBalance();
    renderBalanceTable();
  }


  /* 14. Start
     ========================================================= */

  async function init() {
    setupChartDefaults();
    bindControls();
    initSectionNav();

    if (!window.Chart) {
      notify("The chart library did not load. Charts are unavailable; tables still show the data.");
    }

    // The 3D map loads independently, so a map problem never blocks the charts.
    initMap();

    try {
      const [waterRows, forecastRows, baselineRows] = await Promise.all([
        loadCSV(FILES.water),
        loadCSV(FILES.forecast),
        loadCSV(FILES.baseline)
      ]);

      state.water = normaliseWater(waterRows);
      state.forecast = normaliseForecast(forecastRows);
      state.baseline = normaliseBaseline(baselineRows);

      if (!state.water.length) {
        throw new Error("No dated water-extent rows were found.");
      }

      populateYears();
      renderAll();

      console.info("TerraVita AquaTwin loaded.", {
        waterMonths: state.water.length,
        forecastMonths: state.forecast.length,
        baselineMonths: state.baseline.length
      });
    } catch (error) {
      console.error("Data loading failed:", error);
      notify("Some data could not be loaded. Check that the data and geo folders sit next to index.html.");
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
