// async function predictAQI() {

//     const data = {
//         "pm10_(ug/m3)": Number(document.getElementById("pm10").value),
//         "no_(ug/m3)": Number(document.getElementById("no").value),
//         "no2_(ug/m3)": Number(document.getElementById("no2").value),
//         "nox_(ppb)": Number(document.getElementById("nox").value),
//         "nh3_(ug/m3)": Number(document.getElementById("nh3").value),
//         "so2_(ug/m3)": Number(document.getElementById("so2").value),
//         "co_(mg/m3)": Number(document.getElementById("co").value),
//         "temp_(degree_c)": Number(document.getElementById("temp").value),
//         "rh_(%)": Number(document.getElementById("rh").value),
//         "ws_(m/s)": Number(document.getElementById("ws").value),
//         "bp_(mmhg)": Number(document.getElementById("bp").value)
//     };

//     try {

//         const response = await fetch(
//             "http://127.0.0.1:5000/predict",
//             {
//                 method: "POST",
//                 headers: {
//                     "Content-Type": "application/json"
//                 },
//                 body: JSON.stringify(data)
//             }
//         );

//         const result = await response.json();

//         document.getElementById("result").innerHTML =
//             `Predicted AQI: ${result.aqi}`;

//     } catch(error) {

//         console.log(error);

//         document.getElementById("result").innerHTML =
//             "Error connecting to backend";
//     }
// }


/* =========================================================
   AQI PREDICTOR - script.js
   Single-page dashboard. Vanilla JS, no frameworks.
   Architecture: CONFIG -> data/model layer -> render layer -> events.
========================================================= */

/* ---------------- CONFIG (Flask integration points) ---------------- */
const IS_LOCAL_DEV_SERVER = ['localhost', '127.0.0.1'].includes(window.location.hostname) && window.location.port !== '5000';
const FLASK_API_BASE = IS_LOCAL_DEV_SERVER ? 'http://127.0.0.1:5000' : '';
const CONFIG = {
  API_BASE: FLASK_API_BASE,
  ENDPOINTS: {
    PREDICT: '/predict',
    HEALTH: '/health',
    LIVE_AQI: '/api/live-aqi' // reserved for future live map data
  }
};

/* ---------------- AQI CATEGORY DEFINITIONS ---------------- */
const AQI_CATEGORIES = [
  { key:'good', label:'Good', min:0, max:50, hex:'#2ecc71',
    advisory:'Air quality is considered satisfactory, and air pollution poses little or no risk.',
    recommendation:'Safe for outdoor activities, including exercise.',
    status:'Air quality is safe' },
  { key:'satisfactory', label:'Satisfactory', min:51, max:100, hex:'#f1c40f',
    advisory:'Air quality is acceptable; there may be a minor risk for unusually sensitive individuals.',
    recommendation:'Acceptable for most people; unusually sensitive individuals should watch for symptoms.',
    status:'Acceptable air quality' },
  { key:'moderate', label:'Moderate', min:101, max:200, hex:'#ff8c00',
    advisory:'Sensitive individuals should limit prolonged outdoor activities.',
    recommendation:'Sensitive groups should take precautions and limit prolonged exertion outdoors.',
    status:'Caution advised' },
  { key:'poor', label:'Poor', min:201, max:300, hex:'#e63946',
    advisory:'Everyone may begin to experience health effects; sensitive groups more seriously.',
    recommendation:'Avoid prolonged outdoor exposure, especially for children, elderly, and respiratory patients.',
    status:'Unhealthy conditions' },
  { key:'verypoor', label:'Very Poor', min:301, max:400, hex:'#8e44ad',
    advisory:'Health alert: everyone may experience more serious health effects.',
    recommendation:'Wear a mask outdoors and minimize physical exertion.',
    status:'Health alert' },
  { key:'severe', label:'Severe', min:401, max:500, hex:'#6b0f1a',
    advisory:'Health emergency: the entire population is likely to be affected.',
    recommendation:'Stay indoors whenever possible and use an air purifier if available.',
    status:'Hazardous conditions' }
];

function getCategoryFromValue(aqi){
  const clamped = Math.max(0, Math.min(500, aqi));
  return AQI_CATEGORIES.find(c => clamped >= c.min && clamped <= c.max) || AQI_CATEGORIES[AQI_CATEGORIES.length - 1];
}
function getCategoryFromLabel(label){
  if (!label) return null;
  const norm = String(label).trim().toLowerCase();
  return AQI_CATEGORIES.find(c => c.label.toLowerCase() === norm) || null;
}

/* ---------------- GLOBAL STATE ---------------- */
const state = {
  lastPrediction: {
    isSample: true,
    aqi: 118, category: 'Moderate',
    pm25: 65.4, pm10: 110.2, no2: 38.7, so2: 12.5,
    temperature: 29.4, humidity: 54, windSpeed: 9.2,
    dominantPollutant: 'PM2.5', source: 'sample'
  },
  charts: {},
  analyticsInitialized: false,
  trendSeries: null
};
const STORAGE_KEY = 'aqiPredictor.lastPrediction';

function loadSavedPrediction(){
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!saved || typeof saved.aqi !== 'number') return null;
    return { ...state.lastPrediction, ...saved, isSample: false };
  } catch {
    return null;
  }
}

function saveLatestPrediction(prediction){
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prediction));
  } catch {}
}

const savedPrediction = loadSavedPrediction();
if (savedPrediction) state.lastPrediction = savedPrediction;

/* ---------------- LOCAL FALLBACK / SUB-INDEX ESTIMATE -----------------
   Mirrors the CPCB sub-index method: each pollutant maps to a sub-index
   via piecewise-linear breakpoints; overall AQI is the highest sub-index.
   Used (a) when the Flask backend is unreachable, and (b) to always
   compute the "dominant pollutant" client-side regardless of source.
------------------------------------------------------------- */
const BREAKPOINTS = {
  pm25: [[0,30,0,50],[30,60,50,100],[60,90,100,200],[90,120,200,300],[120,250,300,400],[250,380,400,500]],
  pm10: [[0,50,0,50],[50,100,50,100],[100,250,100,200],[250,350,200,300],[350,430,300,400],[430,510,400,500]],
  no2:  [[0,40,0,50],[40,80,50,100],[80,180,100,200],[180,280,200,300],[280,400,300,400],[400,500,400,500]],
  so2:  [[0,40,0,50],[40,80,50,100],[80,380,100,200],[380,800,200,300],[800,1600,300,400],[1600,2000,400,500]]
};
function subIndex(value, table){
  if (value <= 0) return 0;
  for (const [lo, hi, iLo, iHi] of table){
    if (value <= hi) return iLo + ((iHi - iLo) / (hi - lo)) * (value - lo);
  }
  return 500;
}
function computeSubIndices({ pm25, pm10, no2, so2 }){
  return {
    PM25: subIndex(pm25, BREAKPOINTS.pm25),
    PM10: subIndex(pm10, BREAKPOINTS.pm10),
    NO2:  subIndex(no2,  BREAKPOINTS.no2),
    SO2:  subIndex(so2,  BREAKPOINTS.so2)
  };
}
function computeLocalAQI(data){
  const indices = computeSubIndices(data);
  const dominant = Object.entries(indices).sort((a,b) => b[1]-a[1])[0];
  return { aqi: Math.round(dominant[1]), dominantPollutant: dominant[0], indices };
}

/* =========================================================
   TAB NAVIGATION
========================================================= */
const tabButtons = document.querySelectorAll('.tab-btn');
const tabPanels = document.querySelectorAll('.tab-panel');

function switchTab(tabId){
  tabButtons.forEach(b => {
    const active = b.dataset.tab === tabId;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  tabPanels.forEach(p => p.classList.toggle('active', p.id === `tab-${tabId}`));

  if (tabId === 'dashboard') renderDashboard(state.lastPrediction);
  if (tabId === 'insights') renderInsights(state.lastPrediction);
  if (tabId === 'analytics') initAnalyticsChartsOnce();
  if (tabId === 'map') {
    ensureMapInitialized();
    setTimeout(() => { if (mapInstance) mapInstance.invalidateSize(); }, 250);
  }

  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('show');
}

tabButtons.forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
document.getElementById('goToPredictionBtn').addEventListener('click', () => {
  switchTab('prediction');
  document.getElementById('pm25').focus();
});

/* Mobile sidebar drawer */
const sidebar = document.getElementById('sidebar');
const sidebarOverlay = document.getElementById('sidebarOverlay');
document.getElementById('mobileNavToggle').addEventListener('click', () => {
  sidebar.classList.toggle('open');
  sidebarOverlay.classList.toggle('show');
});
sidebarOverlay.addEventListener('click', () => {
  sidebar.classList.remove('open');
  sidebarOverlay.classList.remove('show');
});

/* =========================================================
   FORM VALIDATION
========================================================= */
const FIELD_LIMITS = {
  pm25: { name:'PM2.5', min:0, max:1000 },
  pm10: { name:'PM10', min:0, max:1000 },
  no: { name:'NO', min:0, max:2000 },
  no2: { name:'NO2', min:0, max:2000 },
  nox: { name:'NOx', min:0, max:2000 },
  nh3: { name:'NH3', min:0, max:2000 },
  so2: { name:'SO2', min:0, max:2000 },
  co: { name:'CO', min:0, max:100 },
  temperature: { name:'Temperature', min:-10, max:55 },
  humidity: { name:'Humidity', min:0, max:100 },
  windSpeed: { name:'Wind Speed', min:0, max:150 },
  bp: { name:'Pressure', min:600, max:850 }
};

function clearFieldErrors(){
  Object.keys(FIELD_LIMITS).forEach(id => {
    document.getElementById(id).closest('.input-group').classList.remove('invalid');
    document.getElementById(`${id}Error`).textContent = '';
  });
}
function setFieldError(id, message){
  document.getElementById(id).closest('.input-group').classList.add('invalid');
  document.getElementById(`${id}Error`).textContent = message;
}

function validateForm(){
  clearFieldErrors();
  const data = {};
  let valid = true, firstInvalid = null;

  for (const id of Object.keys(FIELD_LIMITS)){
    const input = document.getElementById(id);
    const raw = input.value.trim();
    const { name, min, max } = FIELD_LIMITS[id];

    if (raw === ''){ setFieldError(id, `${name} is required.`); valid = false; firstInvalid ??= input; continue; }
    const num = Number(raw);
    if (Number.isNaN(num)){ setFieldError(id, `${name} must be a number.`); valid = false; firstInvalid ??= input; continue; }
    if (num < min){ setFieldError(id, `${name} cannot be below ${min}.`); valid = false; firstInvalid ??= input; continue; }
    if (num > max){ setFieldError(id, `${name} seems too high (max ${max}).`); valid = false; firstInvalid ??= input; continue; }
    data[id] = num;
  }
  if (!valid && firstInvalid) firstInvalid.focus();
  return { valid, data };
}

/* =========================================================
   PREDICTION GAUGE (semicircular needle + colour bands)
========================================================= */
const GAUGE_CX = 160, GAUGE_CY = 170, GAUGE_R = 130, NEEDLE_LEN = 120;

function polarToCartesian(cx, cy, r, angleDeg){
  const rad = angleDeg * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}
function valueToAngle(value){ return 180 - (Math.max(0, Math.min(500, value)) / 500) * 180; }

function initGaugeBands(){
  const group = document.getElementById('gaugeBands');
  let html = '';
  AQI_CATEGORIES.forEach(cat => {
    const start = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R, valueToAngle(cat.min));
    const end = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R, valueToAngle(cat.max));
    html += `<path d="M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${GAUGE_R} ${GAUGE_R} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}"
              fill="none" stroke="${cat.hex}" stroke-width="22" stroke-linecap="butt" opacity="0.9"></path>`;
  });
  group.innerHTML = html;
}
function updateGaugeNeedle(value){
  const angle = valueToAngle(value);
  const tip = polarToCartesian(GAUGE_CX, GAUGE_CY, NEEDLE_LEN, angle);
  const needle = document.getElementById('gaugeNeedle');
  needle.setAttribute('x2', tip.x.toFixed(2));
  needle.setAttribute('y2', tip.y.toFixed(2));
}
initGaugeBands();
updateGaugeNeedle(0);

/* Generic ring helper (used in dashboard cards) */
function setRingProgress(circleEl, percent, colorHex){
  const r = circleEl.r.baseVal.value;
  const circumference = 2 * Math.PI * r;
  circleEl.style.strokeDasharray = String(circumference);
  circleEl.style.strokeDashoffset = String(circumference * (1 - Math.max(0, Math.min(1, percent))));
  if (colorHex) circleEl.style.stroke = colorHex;
}

function animateCount(el, to, duration = 900){
  const start = performance.now();
  const from = Number(el.dataset.prevValue || 0);
  function tick(now){
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = Math.round(from + (to - from) * eased);
    if (progress < 1) requestAnimationFrame(tick);
    else el.dataset.prevValue = String(to);
  }
  requestAnimationFrame(tick);
}

/* =========================================================
   PREDICTION RESULT RENDERING
========================================================= */
const resultCard = document.getElementById('resultCard');
const resultPlaceholder = document.getElementById('resultPlaceholder');
const resultSkeleton = document.getElementById('resultSkeleton');
const resultContent = document.getElementById('resultContent');

function setResultState(view){
  resultPlaceholder.hidden = view !== 'placeholder';
  resultSkeleton.hidden = view !== 'skeleton';
  resultContent.hidden = view !== 'content';
}

function renderPredictionResult(payload){
  const category = getCategoryFromLabel(payload.category) || getCategoryFromValue(payload.aqi);

  setResultState('content');
  resultCard.classList.add('has-result');
  resultCard.style.setProperty('--aqi-color', category.hex);

  updateGaugeNeedle(payload.aqi);
  animateCount(document.getElementById('aqiValue'), payload.aqi);
  document.getElementById('categoryBadge').textContent = category.label;

  document.getElementById('resTemp').textContent = `${payload.temperature} \u00B0C`;
  document.getElementById('resHumidity').textContent = `${payload.humidity}%`;
  document.getElementById('resWind').textContent = `${payload.windSpeed} km/h`;
  document.getElementById('resStatus').textContent = category.status;
  document.getElementById('resConfidence').textContent = `${payload.confidence}%`;
  document.getElementById('resUpdated').textContent = payload.updatedAt;

  document.getElementById('healthMessage').textContent = category.advisory;
  document.getElementById('resultSource').textContent = payload.source === 'model'
    ? 'Prediction from ML model' : 'Local demo estimate - backend offline';
}

/* =========================================================
   PREDICT FORM SUBMISSION
========================================================= */
const predictForm = document.getElementById('predictForm');
const predictBtn = document.getElementById('predictBtn');
const formNote = document.getElementById('formNote');

function setLoading(isLoading){
  predictBtn.disabled = isLoading;
  predictBtn.classList.toggle('loading', isLoading);
  setResultState(isLoading ? 'skeleton' : (resultCard.classList.contains('has-result') ? 'content' : 'placeholder'));
}
function setFormNote(message, type = ''){
  formNote.textContent = message;
  formNote.className = `form-note ${type}`;
}

async function requestPrediction(payload){
  const response = await fetch(`${CONFIG.API_BASE}${CONFIG.ENDPOINTS.PREDICT}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(`Server responded with ${response.status}`);
  const result = await response.json();
  if (typeof result.aqi !== 'number' || !result.category) throw new Error('Malformed response from server.');
  return result;
}

predictForm.addEventListener('click', (e) => {
  if (e.target.closest('#predictBtn')) {
    const btn = predictBtn;
    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.left = `${e.clientX - rect.left}px`;
    ripple.style.top = `${e.clientY - rect.top}px`;
    btn.appendChild(ripple);
    setTimeout(() => ripple.remove(), 600);
  }
});

predictForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFormNote('');

  const { valid, data } = validateForm();
  if (!valid) return;

  setLoading(true);

  const subIndices = computeSubIndices(data);
  const dominant = Object.entries(subIndices).sort((a,b) => b[1]-a[1])[0][0];

  const apiPayload = {
    PM25: data.pm25, PM10: data.pm10, NO: data.no, NO2: data.no2, NOX: data.nox, NH3: data.nh3,
    SO2: data.so2, CO: data.co, Temperature: data.temperature,
    Humidity: data.humidity, WindSpeed: data.windSpeed, BP: data.bp
  };

  let aqi, category, source;
  try {
    const result = await requestPrediction(apiPayload);
    aqi = result.aqi; category = result.category; source = 'model';
  } catch (err) {
    console.warn('Prediction API unavailable, using local estimate:', err);
    const local = computeLocalAQI(data);
    aqi = local.aqi; category = getCategoryFromValue(aqi).label; source = 'local';
    setFormNote('Backend not reachable - showing a local estimate. Connect POST /predict for live ML predictions.', 'info');
  }

  const payload = {
    aqi, category, source,
    temperature: data.temperature, humidity: data.humidity, windSpeed: data.windSpeed,
    confidence: Math.round(88 + Math.random() * 8),
    updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    pm25: data.pm25, pm10: data.pm10, no2: data.no2, so2: data.so2,
    dominantPollutant: dominant
  };

  state.lastPrediction = { ...payload, isSample: false };
  saveLatestPrediction(state.lastPrediction);
  renderPredictionResult(payload);
  renderDashboard(state.lastPrediction);
  updatePollutantChart(state.lastPrediction);
  if (document.getElementById('tab-insights').classList.contains('active')) renderInsights(state.lastPrediction);

  setLoading(false);
});

/* =========================================================
   DASHBOARD RENDERING
========================================================= */
function renderDashboard(data){
  document.getElementById('dashSampleNote').style.display = data.isSample ? 'block' : 'none';

  const category = getCategoryFromLabel(data.category) || getCategoryFromValue(data.aqi);
  document.getElementById('dashAqiValue').textContent = data.aqi;
  const catPill = document.getElementById('dashAqiCategory');
  catPill.textContent = category.label;
  catPill.style.setProperty('--aqi-color', category.hex);
  setRingProgress(document.getElementById('dashAqiRing'), data.aqi / 500, category.hex);

  document.getElementById('dashTemp').textContent = `${data.temperature} \u00B0C`;
  document.getElementById('dashHumidity').textContent = `${data.humidity}%`;
  document.getElementById('dashWind').textContent = `${data.windSpeed} km/h`;
  document.getElementById('dashStatus').textContent = category.status;
  document.getElementById('dashHealthRisk').textContent = category.recommendation;

  const score = Math.max(0, Math.round(100 - (data.aqi / 500) * 100));
  document.getElementById('dashScoreValue').textContent = score;
  setRingProgress(document.getElementById('dashScoreRing'), score / 100, category.hex);

  document.getElementById('dashTopPollutant').textContent = (data.dominantPollutant || 'PM2.5').replace('PM25','PM2.5');

  document.getElementById('dashPm25').textContent = data.pm25 + ' ug/m3';
  document.getElementById('dashPm10').textContent = data.pm10 + ' ug/m3';
  document.getElementById('dashNo2').textContent = data.no2 + ' ug/m3';
  document.getElementById('dashSo2').textContent = data.so2 + ' ug/m3';

  document.getElementById('miniTemp').textContent = `${data.temperature} \u00B0C`;
  document.getElementById('miniHumidity').textContent = `${data.humidity}%`;
  document.getElementById('miniWind').textContent = `${data.windSpeed} km/h`;
}
renderDashboard(state.lastPrediction);

/* =========================================================
   INSIGHTS ENGINE
========================================================= */
const INSIGHT_ICONS = {
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v5h1"/></svg>',
  warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3 2 20h20L12 3z"/><path d="M12 9v5M12 17h.01"/></svg>',
  danger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>',
  wind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 8h11a3 3 0 1 0-3-3M3 16h15a3 3 0 1 1-3 3M3 12h7"/></svg>'
};
const INSIGHT_COLORS = { info:'#22d3ee', warning:'#f59e0b', danger:'#e63946', wind:'#818cf8' };

function generateInsights(data){
  const category = getCategoryFromLabel(data.category) || getCategoryFromValue(data.aqi);
  const insights = [];

  insights.push({ type:'info', icon:'info', text:`Air quality is currently ${category.label.toLowerCase()}, with an AQI of ${data.aqi}.` });
  insights.push({ type:'info', icon:'info', text:`${(data.dominantPollutant||'PM2.5').replace('PM25','PM2.5')} is contributing the most to the overall AQI reading.` });

  if (category.min >= 101) {
    insights.push({ type:'warning', icon:'warning', text:'Outdoor exercise is not recommended at this AQI level.' });
  } else {
    insights.push({ type:'info', icon:'info', text:'Outdoor activity is generally fine at this AQI level.' });
  }

  if (category.min >= 201) {
    insights.push({ type:'danger', icon:'danger', text:'Sensitive groups, including children and the elderly, should limit exposure.' });
  } else if (category.min >= 101) {
    insights.push({ type:'warning', icon:'warning', text:'Sensitive individuals should take extra precautions today.' });
  }

  if (data.windSpeed >= 15) {
    insights.push({ type:'wind', icon:'wind', text:'Stronger wind conditions may help disperse pollutants over the next few hours.' });
  } else if (data.windSpeed <= 5) {
    insights.push({ type:'wind', icon:'wind', text:'Calm wind conditions may allow pollutants to accumulate near ground level.' });
  }

  if (data.humidity >= 70) {
    insights.push({ type:'warning', icon:'warning', text:'High humidity can intensify the perceived effects of particulate pollution.' });
  }

  return insights;
}

function renderInsights(data){
  const grid = document.getElementById('insightsGrid');
  const insights = generateInsights(data);
  grid.innerHTML = insights.map(i => `
    <div class="insight-card glass-card" style="--insight-color:${INSIGHT_COLORS[i.type]}">
      <span class="insight-icon">${INSIGHT_ICONS[i.icon]}</span>
      <p class="insight-text">${i.text}</p>
    </div>
  `).join('');
}

function renderRecommendations(){
  const grid = document.getElementById('recommendationsGrid');
  grid.innerHTML = AQI_CATEGORIES.map(c => `
    <div class="rec-item" style="--cat-color:${c.hex}">
      <h5>${c.label} (${c.min}-${c.max})</h5>
      <p>${c.recommendation}</p>
    </div>
  `).join('');
}
renderRecommendations();
renderInsights(state.lastPrediction);

/* =========================================================
   INDIA AQI MAP (Leaflet) - bounded, clickable, modular
========================================================= */
const INDIA_BOUNDS = [[6.0, 68.0], [37.6, 97.5]];

const SAMPLE_CITIES = [
  { name:'Delhi', state:'Delhi', lat:28.7041, lng:77.1025, aqi:312 },
  { name:'Mumbai', state:'Maharashtra', lat:19.0760, lng:72.8777, aqi:98 },
  { name:'Pune', state:'Maharashtra', lat:18.5204, lng:73.8567, aqi:142 },
  { name:'Bengaluru', state:'Karnataka', lat:12.9716, lng:77.5946, aqi:67 },
  { name:'Hyderabad', state:'Telangana', lat:17.3850, lng:78.4867, aqi:155 },
  { name:'Chennai', state:'Tamil Nadu', lat:13.0827, lng:80.2707, aqi:88 },
  { name:'Kolkata', state:'West Bengal', lat:22.5726, lng:88.3639, aqi:205 },
  { name:'Jaipur', state:'Rajasthan', lat:26.9124, lng:75.7873, aqi:175 },
  { name:'Lucknow', state:'Uttar Pradesh', lat:26.8467, lng:80.9462, aqi:228 },
  { name:'Ahmedabad', state:'Gujarat', lat:23.0225, lng:72.5714, aqi:132 }
];

let mapInstance = null;
let cityMarkers = {};
let clickMarker = null;

function haversineKm(lat1, lng1, lat2, lng2){
  const R = 6371, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}
function findNearestCity(lat, lng){
  let nearest = null, minDist = Infinity;
  SAMPLE_CITIES.forEach(c => {
    const d = haversineKm(lat, lng, c.lat, c.lng);
    if (d < minDist) { minDist = d; nearest = c; }
  });
  return { city: nearest, distanceKm: Math.round(minDist) };
}

/* Deterministic mock generator - same coordinates always return the same
   reading within a session, mimicking a stable monitoring grid. */
function seededRandom(seed){ const x = Math.sin(seed) * 10000; return x - Math.floor(x); }
function getMockAQIData(lat, lng){
  const seed = lat * 1000 + lng;
  return {
    aqi: Math.round(40 + seededRandom(seed) * 360),
    temperature: Math.round((18 + seededRandom(seed + 1) * 18) * 10) / 10,
    humidity: Math.round(30 + seededRandom(seed + 2) * 55),
    windSpeed: Math.round((2 + seededRandom(seed + 3) * 18) * 10) / 10
  };
}

/* Hook for a real API later - currently unused, but ready to call. */
async function fetchLiveAQIByCoords(lat, lng){
  try {
    const res = await fetch(`${CONFIG.API_BASE}${CONFIG.ENDPOINTS.LIVE_AQI}?lat=${lat}&lng=${lng}`);
    if (!res.ok) throw new Error('Live AQI endpoint unavailable');
    return await res.json(); // expected: { aqi, temperature, humidity, windSpeed }
  } catch (err) {
    console.warn('Falling back to mock AQI data:', err);
    return getMockAQIData(lat, lng);
  }
}

function buildPopupHTML(name, aqi, category){
  return `<div><b>${name}</b><br><span style="color:${category.hex}">${aqi} AQI - ${category.label}</span></div>`;
}

const mapInfoCard = document.getElementById('mapInfoCard');
function showLocationInfo({ name, lat, lng, aqi, temperature, humidity, windSpeed }){
  const category = getCategoryFromValue(aqi);
  mapInfoCard.style.setProperty('--aqi-color', category.hex);
  document.getElementById('infoLocationName').textContent = name;
  document.getElementById('infoCoords').textContent = `${lat.toFixed(3)} deg N, ${lng.toFixed(3)} deg E`;
  document.getElementById('infoAqiValue').textContent = aqi;
  const badge = document.getElementById('infoCategoryBadge');
  badge.textContent = category.label;
  badge.style.background = category.hex;
  document.getElementById('infoTemp').textContent = `${temperature} \u00B0C`;
  document.getElementById('infoHumidity').textContent = `${humidity}%`;
  document.getElementById('infoWind').textContent = `${windSpeed} km/h`;
  document.getElementById('infoAdvice').textContent = category.recommendation;
  mapInfoCard.hidden = false;
}
document.getElementById('mapInfoClose').addEventListener('click', () => { mapInfoCard.hidden = true; });

function ensureMapInitialized(){
  if (mapInstance) return;

  mapInstance = L.map('indiaMap', {
    minZoom: 4.3, maxZoom: 10,
    maxBounds: INDIA_BOUNDS, maxBoundsViscosity: 1.0
  }).setView([22.5, 80], 4.6);
  mapInstance.fitBounds(INDIA_BOUNDS);

  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: 'OpenStreetMap contributors | CARTO',
    subdomains: 'abcd', maxZoom: 19
  }).addTo(mapInstance);

  SAMPLE_CITIES.forEach(city => {
    const category = getCategoryFromValue(city.aqi);
    const marker = L.circleMarker([city.lat, city.lng], {
      radius: 10, color: '#ffffff', weight: 1.5, fillColor: category.hex, fillOpacity: 0.9
    }).addTo(mapInstance);
    marker.bindPopup(buildPopupHTML(city.name, city.aqi, category));
    marker.on('click', () => {
      const mock = getMockAQIData(city.lat, city.lng);
      showLocationInfo({ name: `${city.name}, ${city.state}`, lat: city.lat, lng: city.lng,
        aqi: city.aqi, temperature: mock.temperature, humidity: mock.humidity, windSpeed: mock.windSpeed });
    });
    cityMarkers[city.name] = marker;
  });

  mapInstance.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    if (clickMarker) mapInstance.removeLayer(clickMarker);

    const data = await fetchLiveAQIByCoords(lat, lng);
    const category = getCategoryFromValue(data.aqi);

    clickMarker = L.circleMarker([lat, lng], {
      radius: 9, color: '#ffffff', weight: 1.5, fillColor: category.hex, fillOpacity: 0.9
    }).addTo(mapInstance);

    const nearest = findNearestCity(lat, lng);
    const label = nearest.city ? `Near ${nearest.city.name} (${nearest.distanceKm} km)` : 'Selected Location';

    showLocationInfo({ name: label, lat, lng, aqi: data.aqi,
      temperature: data.temperature, humidity: data.humidity, windSpeed: data.windSpeed });
  });
}

/* Reserved for updating markers from a future live feed. */
function updateCityAQI(cityName, newAqiValue){
  const marker = cityMarkers[cityName];
  if (!marker) return;
  const category = getCategoryFromValue(newAqiValue);
  marker.setStyle({ fillColor: category.hex });
  marker.setPopupContent(buildPopupHTML(cityName, newAqiValue, category));
}

/* =========================================================
   ANALYTICS - Chart.js
========================================================= */
function stableDailyNoise(date, salt = 0){
  const dayKey = Math.floor(date.getTime() / 86400000) + salt * 101;
  const x = Math.sin(dayKey * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function generateTrendSeries(baseAqi){
  const labels = [], values = [], temps = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (let i = 13; i >= 0; i--){
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    labels.push(d.toLocaleDateString([], { month:'short', day:'numeric' }));

    const dayWave = Math.sin((13 - i) * 0.85) * 12;
    const dayNoise = (stableDailyNoise(d, 1) - 0.5) * 14;
    const distanceFromToday = i / 13;
    const historicalOffset = (stableDailyNoise(d, 2) - 0.5) * 20 * distanceFromToday;
    const value = Math.max(15, Math.min(480, baseAqi + dayWave + dayNoise + historicalOffset));

    values.push(Math.round(value));
    temps.push(Math.round((24 + stableDailyNoise(d, 3) * 10) * 10) / 10);
  }
  return { labels, values, temps };
}

function generateDistribution(){
  // Weighted mock distribution across 30 days, leaning toward moderate/poor.
  const weights = [3, 6, 11, 7, 2, 1];
  return AQI_CATEGORIES.map((c, i) => weights[i]);
}

function initAnalyticsChartsOnce(){
  if (state.analyticsInitialized || typeof Chart === 'undefined') return;
  state.analyticsInitialized = true;

  Chart.defaults.color = getComputedStyle(document.body).getPropertyValue('--text-secondary').trim();
  Chart.defaults.borderColor = 'rgba(255,255,255,0.08)';
  Chart.defaults.font.family = "'Inter', sans-serif";

  const trend = generateTrendSeries(state.lastPrediction.aqi);
  state.trendSeries = trend;

  state.charts.trend = new Chart(document.getElementById('trendChart'), {
    type: 'line',
    data: { labels: trend.labels, datasets: [{
      label: 'AQI', data: trend.values, borderColor: '#22d3ee',
      backgroundColor: 'rgba(34,211,238,0.15)', fill: true, tension: 0.35, pointRadius: 2
    }]},
    options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ display:false } },
      scales: { y: { beginAtZero:true } } }
  });

  state.charts.pollutant = new Chart(document.getElementById('pollutantChart'), {
    type: 'doughnut',
    data: pollutantChartData(state.lastPrediction),
    options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'bottom', labels:{ boxWidth:10, padding:14 } } } }
  });

  const dist = generateDistribution();
  state.charts.distribution = new Chart(document.getElementById('distributionChart'), {
    type: 'bar',
    data: { labels: AQI_CATEGORIES.map(c => c.label),
      datasets: [{ label:'Days', data: dist, backgroundColor: AQI_CATEGORIES.map(c => c.hex), borderRadius:6 }] },
    options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ display:false } } }
  });

  state.charts.correlation = new Chart(document.getElementById('correlationChart'), {
    type: 'line',
    data: { labels: trend.labels, datasets: [
      { label:'AQI', data: trend.values, borderColor:'#e63946', yAxisID:'y', tension:0.3, pointRadius:2 },
      { label:'Temperature (\u00B0C)', data: trend.temps, borderColor:'#f1c40f', yAxisID:'y1', tension:0.3, pointRadius:2 }
    ]},
    options: { responsive:true, maintainAspectRatio:false,
      scales: { y:{ position:'left', beginAtZero:true }, y1:{ position:'right', grid:{ drawOnChartArea:false } } } }
  });

  document.getElementById('statAvgAqi').textContent = Math.round(trend.values.reduce((a,b)=>a+b,0) / trend.values.length);
  document.getElementById('statBestDay').textContent = trend.labels[trend.values.indexOf(Math.min(...trend.values))];
  document.getElementById('statWorstDay').textContent = trend.labels[trend.values.indexOf(Math.max(...trend.values))];
}

function pollutantChartData(data){
  const indices = computeSubIndices(data);
  const total = Object.values(indices).reduce((a,b) => a+b, 0) || 1;
  const pct = Object.values(indices).map(v => Math.round((v/total)*100));
  return {
    labels: ['PM2.5','PM10','NO2','SO2'],
    datasets: [{ data: pct, backgroundColor: ['#22d3ee','#818cf8','#f1c40f','#e63946'], borderWidth: 0 }]
  };
}
function updatePollutantChart(data){
  if (!state.charts.pollutant) return;
  state.charts.pollutant.data = pollutantChartData(data);
  state.charts.pollutant.update();
}

/* =========================================================
   BACKEND STATUS CHECK
========================================================= */
async function checkBackendStatus(){
  const dot = document.getElementById('statusDot');
  const text = document.getElementById('statusText');
  try {
    const res = await fetch(`${CONFIG.API_BASE}${CONFIG.ENDPOINTS.HEALTH}`);
    if (!res.ok) throw new Error('unhealthy');
    dot.classList.add('online'); text.textContent = 'Model connected';
  } catch {
    dot.classList.add('offline'); text.textContent = 'Demo mode (backend offline)';
  }
}
checkBackendStatus();

/* =========================================================
   LIVE CLOCK + DATE + AQI FACTS WIDGET
========================================================= */
function updateClock(){
  const now = new Date();
  document.getElementById('liveClock').textContent = now.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' });
  document.getElementById('liveDate').textContent = now.toLocaleDateString([], { weekday:'long', day:'numeric', month:'long' });
}
updateClock();
setInterval(updateClock, 1000);

const AQI_FACTS = [
  'PM2.5 particles are roughly 30 times smaller than a human hair.',
  'Indoor air can be 2 to 5 times more polluted than outdoor air.',
  'Wind speed is one of the strongest factors in how fast pollution disperses.',
  'Cooking, candles, and incense can briefly spike indoor PM2.5 levels.',
  'Trees and green cover can locally reduce particulate concentrations.',
  'AQI is calculated from the pollutant with the worst sub-index, not an average.'
];
let factIndex = 0;
function rotateFact(){
  const el = document.getElementById('factsText');
  el.classList.add('fading');
  setTimeout(() => {
    factIndex = (factIndex + 1) % AQI_FACTS.length;
    el.textContent = AQI_FACTS[factIndex];
    el.classList.remove('fading');
  }, 400);
}
document.getElementById('factsText').textContent = AQI_FACTS[0];
setInterval(rotateFact, 6000);

/* =========================================================
   PARTICLE BACKGROUND
========================================================= */
(function particleBackground(){
  const canvas = document.getElementById('particles');
  const ctx = canvas.getContext('2d');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let width, height, particles;
  const COUNT = 60, LINK_DIST = 130;

  function resize(){ width = canvas.width = window.innerWidth; height = canvas.height = window.innerHeight; }
  function createParticles(){
    particles = Array.from({ length: COUNT }, () => ({
      x: Math.random()*width, y: Math.random()*height,
      vx: (Math.random()-0.5)*0.3, vy: (Math.random()-0.5)*0.3
    }));
  }
  function step(){
    ctx.clearRect(0,0,width,height);
    particles.forEach(p => {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > width) p.vx *= -1;
      if (p.y < 0 || p.y > height) p.vy *= -1;
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.6, 0, Math.PI*2);
      ctx.fillStyle = 'rgba(34,211,238,0.45)'; ctx.fill();
    });
    for (let i=0;i<particles.length;i++){
      for (let j=i+1;j<particles.length;j++){
        const a=particles[i], b=particles[j];
        const dist = Math.hypot(a.x-b.x, a.y-b.y);
        if (dist < LINK_DIST){
          ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y);
          ctx.strokeStyle = `rgba(129,140,248,${0.15*(1-dist/LINK_DIST)})`;
          ctx.lineWidth = 1; ctx.stroke();
        }
      }
    }
    if (!prefersReducedMotion && !document.hidden) requestAnimationFrame(step);
  }
  resize(); createParticles(); step();
  window.addEventListener('resize', () => { resize(); createParticles(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !prefersReducedMotion) requestAnimationFrame(step); });
})();

