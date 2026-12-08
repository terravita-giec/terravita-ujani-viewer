const twinState = {
  mode: 'baseline', // 'baseline' | 'forecast' | 'delta'
  selectedFeature: null
};

const modeInsights = {
  baseline:
    'Baseline mode compares historical observed dynamics against the calibrated digital twin reference to highlight structural shifts and seasonal consistency.',
  forecast:
    '6-Month Forecast mode projects forward trajectories from the twin model—ideal for pre-screening exposure, resource buffers, and planning thresholds.',
  delta:
    'Delta / Change mode isolates net divergence between baseline and target states so teams can prioritize high-change zones rather than static areas.'
};

function setTwinMode(nextMode) {
  twinState.mode = nextMode;

  document.querySelectorAll('.dt-mode-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.mode === nextMode);
  });

  const insightEl = document.getElementById('dt-insight-text');
  if (insightEl) {
    insightEl.textContent = modeInsights[nextMode] || modeInsights.baseline;
  }

  // Hook your map style refresh and chart highlight updates here:
  // updateMapStyleForMode(twinState.mode, twinState.selectedFeature);
  // updateChartForMode(twinState.mode);
}

document.querySelectorAll('.dt-mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => setTwinMode(btn.dataset.mode));
});

function updateKPIs({ extentText, varianceText, forecastText, statusText = 'Calibrated' }) {
  document.getElementById('kpi-extent').textContent = extentText;
  document.getElementById('kpi-variance').textContent = varianceText;
  document.getElementById('kpi-forecast').textContent = forecastText;
  document.getElementById('kpi-status').textContent = statusText;
}
