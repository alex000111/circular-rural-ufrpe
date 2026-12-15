// Circular Rural — UFRPE (Campus Dois Irmãos) PWA Client
// Clean-room interactive UI: Leaflet OpenStreetMap + Interactive Route/Stop Editor + Schematic Mode +
// 1-tap Crowdsourcing + Anti-Spoofing GPS Beacon + WhatsApp Bridge + Full WCAG Accessibility Suite

import { UFRPE_CAMPUS, UFRPE_STOPS, UFRPE_LOOP_POLYLINE } from '../shared/ufrpe-route.js';
import {
  prepareLoopRoute,
  projectToRoute,
  pointAtDistance,
  forwardLoopDistance,
  haversineMetres,
  levelForXp,
  REWARDS_CATALOG,
  validateDisplayName,
  deriveInstitutionalName,
  publicIdFor
} from '../shared/geo-engine.js';
import {
  CircularSyncClient,
  loadProfile,
  saveProfile,
  loadMyStop,
  saveMyStop,
  loadTheme,
  saveTheme,
  loadAuthToken,
  saveAuthToken,
  loadTourDone,
  saveTourDone,
  loadServerUrl,
  saveServerUrl,
  isAndroidBundledOrigin
} from './sync.js';
import {
  getA11yPrefs,
  applyA11yPrefs,
  countActiveA11y,
  resetA11yPrefs,
  announceSR,
  supportsSpeech,
  speakPortuguese,
  buildSpokenStatus,
  rampAccessibilityLabel,
  crowdAccessibleLabel,
  createFocusTrap
} from './a11y.js';

let activeStops = UFRPE_STOPS.map(s => ({ ...s }));
let allRouteStops = UFRPE_STOPS.map(s => ({ ...s }));
let closedRouteStops = [];
let activePolyline = UFRPE_LOOP_POLYLINE.map(p => [...p]);
let prepared = prepareLoopRoute(activePolyline, activeStops);
let activeRouteSignature = '';

let snapshot = null;
let myStopId = loadMyStop();
let selectedModalStop = myStopId;
let selectedStatus = 'parado';
let selectedCrowd = 'tranquilo';
let selectedRamp = '';
let selectedAlertKind = 'quebrou';
let _viewMode = 'map'; // 'map' | 'line' (kept for future view-specific logic)
let lastAnnouncedSightingId = null;
let lastApproachingAnnouncedAt = 0;

// Map handles
let map = null;
let routeHaloLine = null;
let routeMainLine = null;
let stopMarkers = new Map();
let closedMarkers = [];
let busMarker = null;
let userMarker = null;
let busVisualS = null;
let busGlideRaf = null;

// Waze proximity prompt + Google Maps post-trip feedback + adaptive GPS battery state
let lastUserCoords = null;
const dismissedWazePrompts = new Set();
let postTripCrowd = '';
let postTripRamp = '';

// Interactive Route & Stop Editor state
let isEditingRoute = false;
let draftStops = [];
let draftMarkers = [];
let draftLine = null;

// GPS beacon state
let beaconWatchId = null;
let lastBeaconSentAt = 0;
let beaconStartedAt = 0;
let beaconManualEco = false;
let batteryLow = false;
let batteryLevelPct = null;

// Student account & interactive guided tour state
let currentAccount = null;
let tourStepIdx = 0;
let tourActive = false;

// DOM elements
const $ = id => document.getElementById(id);
const els = {
  connBadge: $('connBadge'),
  connLabel: $('connLabel'),
  btnAccount: $('btnAccount'),
  accountBtnIcon: $('accountBtnIcon'),
  accountBtnLabel: $('accountBtnLabel'),
  accountPtsPill: $('accountPtsPill'),
  btnMenu: $('btnMenu'),
  menuModal: $('menuModal'),
  btnCloseMenu: $('btnCloseMenu'),
  demoMenuTitle: $('demoMenuTitle'),
  themeMenuIcon: $('themeMenuIcon'),
  themeMenuTitle: $('themeMenuTitle'),
  editMenuTitle: $('editMenuTitle'),
  serverUrlForm: $('serverUrlForm'),
  serverUrlInput: $('serverUrlInput'),
  serverUrlStatus: $('serverUrlStatus'),
  btnClearServerUrl: $('btnClearServerUrl'),
  btnShiftChip: $('btnShiftChip'),
  shiftChipText: $('shiftChipText'),
  btnTour: $('btnTour'),
  btnA11y: $('btnA11y'),
  a11yCountBadge: $('a11yCountBadge'),
  btnDemo: $('btnDemo'),
  btnTheme: $('btnTheme'),
  alertBanner: $('alertBanner'),
  alertBannerTitle: $('alertBannerTitle'),
  alertBannerText: $('alertBannerText'),
  btnAlertNormalized: $('btnAlertNormalized'),
  viewMapBtn: $('viewMapBtn'),
  viewLineBtn: $('viewLineBtn'),
  btnEditRoute: $('btnEditRoute'),
  shiftBar: $('shiftBar'),
  shiftLabel: $('shiftLabel'),
  editMapBanner: $('editMapBanner'),
  legendRouteDist: $('legendRouteDist'),
  btnLocateMe: $('btnLocateMe'),
  btnRecenter: $('btnRecenter'),
  leafletMap: $('leafletMap'),
  schematicView: $('schematicView'),
  routeEditorCard: $('routeEditorCard'),
  btnCancelEdit: $('btnCancelEdit'),
  editorLoopMin: $('editorLoopMin'),
  editorStopCounter: $('editorStopCounter'),
  btnClearDraft: $('btnClearDraft'),
  btnPreviewRoute: $('btnPreviewRoute'),
  btnCopyDraft: $('btnCopyDraft'),
  draftStopsList: $('draftStopsList'),
  btnSaveRoute: $('btnSaveRoute'),
  myStopSelect: $('myStopSelect'),
  heroEtaBox: $('heroEtaBox'),
  heroEtaValue: $('heroEtaValue'),
  heroEtaUnit: $('heroEtaUnit'),
  sourceBadge: $('sourceBadge'),
  movementBadge: $('movementBadge'),
  crowdingBadge: $('crowdingBadge'),
  rampBadge: $('rampBadge'),
  ageLabel: $('ageLabel'),
  heroSummary: $('heroSummary'),
  confidenceWrap: $('confidenceWrap'),
  confidenceBar: $('confidenceBar'),
  confidenceFill: $('confidenceFill'),
  confidenceText: $('confidenceText'),
  btnSpeakStatus: $('btnSpeakStatus'),
  btnConfirmLatest: $('btnConfirmLatest'),
  confirmCount: $('confirmCount'),
  btnDismissLatest: $('btnDismissLatest'),
  dismissCount: $('dismissCount'),
  btnShareWhatsApp: $('btnShareWhatsApp'),
  historicalStrip: $('historicalStrip'),
  historicalBadge: $('historicalBadge'),
  historicalText: $('historicalText'),
  ondeStrip: $('ondeStrip'),
  ondeSummary: $('ondeSummary'),
  wazePromptCard: $('wazePromptCard'),
  wazePromptTag: $('wazePromptTag'),
  wazePromptTitle: $('wazePromptTitle'),
  wazePromptSub: $('wazePromptSub'),
  btnCloseWazePrompt: $('btnCloseWazePrompt'),
  btnWazeYes: $('btnWazeYes'),
  btnWazeGone: $('btnWazeGone'),
  postTripCard: $('postTripCard'),
  postTripTitle: $('postTripTitle'),
  btnClosePostTrip: $('btnClosePostTrip'),
  btnSendPostTrip: $('btnSendPostTrip'),
  btnSkipPostTrip: $('btnSkipPostTrip'),
  beaconPanel: $('beaconPanel'),
  beaconMessage: $('beaconMessage'),
  beaconPowerBadge: $('beaconPowerBadge'),
  btnBeaconEco: $('btnBeaconEco'),
  btnStopBeacon: $('btnStopBeacon'),
  btnOnde: $('btnOnde'),
  btnSawBus: $('btnSawBus'),
  btnOnBoard: $('btnOnBoard'),
  stopsTabCount: $('stopsTabCount'),
  stopsList: $('stopsList'),
  feedList: $('feedList'),
  feedCount: $('feedCount'),
  profileBadge: $('profileBadge'),
  profileLevel: $('profileLevel'),
  profileXp: $('profileXp'),
  levelFill: $('levelFill'),
  levelHint: $('levelHint'),
  nickForm: $('nickForm'),
  nickFormLabel: $('nickFormLabel'),
  nickInput: $('nickInput'),
  nickSubmitBtn: $('nickSubmitBtn'),
  leaderboardList: $('leaderboardList'),
  reportModal: $('reportModal'),
  modalTitle: $('modalTitle'),
  btnCloseModal: $('btnCloseModal'),
  modeSightingBtn: $('modeSightingBtn'),
  modeAlertBtn: $('modeAlertBtn'),
  sightingForm: $('sightingForm'),
  alertForm: $('alertForm'),
  modalStopGrid: $('modalStopGrid'),
  sightingNote: $('sightingNote'),
  alertStopSelect: $('alertStopSelect'),
  alertNote: $('alertNote'),
  a11yModal: $('a11yModal'),
  btnCloseA11y: $('btnCloseA11y'),
  swHighContrast: $('swHighContrast'),
  swColorblind: $('swColorblind'),
  swEasyRead: $('swEasyRead'),
  swLargeTargets: $('swLargeTargets'),
  swReducedMotion: $('swReducedMotion'),
  swAutoSpeak: $('swAutoSpeak'),
  swVLibras: $('swVLibras'),
  btnA11ySpeakNow: $('btnA11ySpeakNow'),
  btnA11ySwitchLine: $('btnA11ySwitchLine'),
  btnA11yReset: $('btnA11yReset'),
  btnOlheirosAccount: $('btnOlheirosAccount'),
  btnOlheirosRewards: $('btnOlheirosRewards'),
  accountModal: $('accountModal'),
  btnCloseAccount: $('btnCloseAccount'),
  authGuestView: $('authGuestView'),
  authSignedInView: $('authSignedInView'),
  authModeRegisterBtn: $('authModeRegisterBtn'),
  authModeLoginBtn: $('authModeLoginBtn'),
  authErrorBox: $('authErrorBox'),
  registerForm: $('registerForm'),
  regNick: $('regNick'),
  regNickHint: $('regNickHint'),
  regEmail: $('regEmail'),
  regCourse: $('regCourse'),
  regPassword: $('regPassword'),
  loginForm: $('loginForm'),
  loginEmail: $('loginEmail'),
  loginPassword: $('loginPassword'),
  accAvatarBadge: $('accAvatarBadge'),
  accDisplayName: $('accDisplayName'),
  accEmailLine: $('accEmailLine'),
  accCourseLine: $('accCourseLine'),
  accPointsHero: $('accPointsHero'),
  accBadgesRow: $('accBadgesRow'),
  btnPortalGoRewards: $('btnPortalGoRewards'),
  btnPortalReplayTour: $('btnPortalReplayTour'),
  btnLogout: $('btnLogout'),
  verifyEmailBox: $('verifyEmailBox'),
  verifyEmailTarget: $('verifyEmailTarget'),
  verifyCodeInput: $('verifyCodeInput'),
  btnResendCode: $('btnResendCode'),
  deleteAccountBox: $('deleteAccountBox'),
  deleteAccountForm: $('deleteAccountForm'),
  deleteAccountPassword: $('deleteAccountPassword'),
  adminActiveBanner: $('adminActiveBanner'),
  adminUnlockBox: $('adminUnlockBox'),
  adminUnlockForm: $('adminUnlockForm'),
  adminKeyInput: $('adminKeyInput'),
  scoreBalanceVal: $('scoreBalanceVal'),
  scoreXpVal: $('scoreXpVal'),
  scoreRankVal: $('scoreRankVal'),
  scoreReportsVal: $('scoreReportsVal'),
  scoreLevelTitle: $('scoreLevelTitle'),
  scoreNextHint: $('scoreNextHint'),
  scoreLevelFill: $('scoreLevelFill'),
  rewardsWalletBalance: $('rewardsWalletBalance'),
  rewardsWalletHint: $('rewardsWalletHint'),
  rewardsCatalogList: $('rewardsCatalogList'),
  myVouchersList: $('myVouchersList'),
  tourOverlay: $('tourOverlay'),
  tourSpotlight: $('tourSpotlight'),
  tourStepPill: $('tourStepPill'),
  tourTitle: $('tourTitle'),
  tourBody: $('tourBody'),
  tourDots: $('tourDots'),
  btnTourSkip: $('btnTourSkip'),
  btnTourPrev: $('btnTourPrev'),
  btnTourNext: $('btnTourNext'),
  toastStack: $('toastStack')
};

const reportTrap = createFocusTrap(els.reportModal, () => closeReportModal());
const a11yTrap = createFocusTrap(els.a11yModal, () => closeA11yModal());
const accountTrap = createFocusTrap(els.accountModal, () => closeAccountModal());
const menuTrap = createFocusTrap(els.menuModal, () => closeMenuModal());
const tourTrap = createFocusTrap(els.tourOverlay, () => closeTour(true));

const sync = new CircularSyncClient({
  onSnapshot: snap => {
    const prevSightingId = snapshot?.bus?.latestSighting?.id || null;
    snapshot = snap;
    syncRouteFromSnapshot(snap);
    renderAll();
    maybeAutoSpeak(prevSightingId, snap);
  },
  onAccount: acc => {
    if (acc) setAccountState(acc);
  },
  onConnectionChange: mode => {
    els.connBadge.className = 'conn-dot-badge';
    if (mode === 'live' || mode === 'poll') {
      els.connBadge.classList.add('pill-live');
      els.connLabel.textContent = mode === 'live' ? 'Ao vivo' : 'Online';
    } else if (mode === 'local') {
      els.connBadge.classList.add('pill-local');
      els.connLabel.textContent = 'Offline';
    } else {
      els.connBadge.classList.add('pill-connecting');
      els.connLabel.textContent = 'Conectando…';
    }
    if (typeof renderAccountHeader === 'function' && els.btnDemo) renderAccountHeader();
  }
});

// Helpers
function toast(message, opts = {}) {
  const priority = typeof opts === 'string' ? opts : (opts.priority || 'polite');
  const announce = typeof opts === 'object' && opts.announce === false ? false : true;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  els.toastStack.appendChild(el);
  if (announce) announceSR(message, priority);
  setTimeout(() => el.remove(), 3800);
}

function formatAge(sec) {
  if (sec == null) return '';
  if (sec < 45) return 'agora mesmo';
  const min = Math.round(sec / 60);
  return min === 1 ? 'há 1 min' : `há ${min} min`;
}

function alertMeta(kind) {
  switch (kind) {
    case 'quebrou': return { icon: '🔧', title: 'Circular quebrou / parado' };
    case 'bloqueio': return { icon: '🚗', title: 'Via obstruída no campus' };
    case 'sem_circular': return { icon: '⛔', title: 'Sem circular rodando' };
    default: return { icon: '✅', title: 'Operação normalizada' };
  }
}

// Reports in public snapshots carry only pseudonymous IDs (never the private device ID).
const publicIdCache = new Map();
function myPublicId(profile = loadProfile()) {
  const id = profile?.deviceId || '';
  if (!publicIdCache.has(id)) publicIdCache.set(id, publicIdFor(id));
  return publicIdCache.get(id);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getRouteStrokeColor() {
  const prefs = getA11yPrefs();
  if (prefs.colorblindSafe) return '#0072b2';
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (prefs.highContrast) {
    return isDark ? '#90c2ff' : '#0d1b36';
  }
  return isDark ? '#3b82f6' : '#1b2d4f';
}

function refreshMapColors() {
  const color = getRouteStrokeColor();
  routeHaloLine?.setStyle({ color });
  routeMainLine?.setStyle({ color });
}

// Keep active stops & polyline synchronized when route is updated live
function computeRouteSignature(stops, poly, closed, shift) {
  const stSig = (stops || []).map(s => `${s.id}:${s.shortName}:${s.lat}:${s.lng}:${s.longStop}:${s.dayOnly}`).join('|');
  const clSig = (closed || []).map(s => s.id).join(',');
  const pLen = poly?.length || 0;
  return `${shift || 'day'}@${stSig}#${pLen}#${clSig}`;
}

function syncRouteFromSnapshot(snap) {
  if (!snap?.stops?.length) return;
  const poly = snap.route?.polyline?.length >= 2 ? snap.route.polyline : activePolyline;
  const closed = snap.schedule?.closedStops || [];
  const shift = snap.schedule?.shift || 'day';
  const sig = computeRouteSignature(snap.stops, poly, closed, shift);
  if (snap.allStops?.length) {
    allRouteStops = snap.allStops.map(s => ({ ...s }));
  }
  if (sig === activeRouteSignature) return;

  activeRouteSignature = sig;
  closedRouteStops = closed.map(s => ({ ...s }));
  activeStops = snap.stops.map(s => ({
    id: s.id,
    order: s.order,
    shortName: s.shortName,
    name: s.name || s.shortName,
    sector: s.sector || 'Campus Dois Irmãos · UFRPE',
    lat: s.lat,
    lng: s.lng,
    dwellMin: s.dwellMin || (s.longStop ? 2.5 : 1.3),
    longStop: Boolean(s.longStop),
    dayOnly: Boolean(s.dayOnly)
  }));
  activePolyline = poly.map(p => [...p]);
  prepared = prepareLoopRoute(activePolyline, activeStops);

  if (!activeStops.some(s => s.id === myStopId)) {
    myStopId = activeStops[0].id;
    saveMyStop(myStopId);
  }
  if (!activeStops.some(s => s.id === selectedModalStop)) {
    selectedModalStop = myStopId;
  }

  populateSelectors();
  rebuildOfficialMapLayers();
}

// Theme
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  if (els.themeMenuIcon) els.themeMenuIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
  if (els.themeMenuTitle) els.themeMenuTitle.textContent = theme === 'dark' ? 'Mudar para tema Claro' : 'Mudar para tema Escuro';
  els.btnTheme.setAttribute('aria-pressed', String(theme === 'dark'));
  saveTheme(theme);
  refreshMapColors();
}

// Accessibility Drawer UI Sync
function syncA11yControlsUI() {
  const prefs = getA11yPrefs();
  const activeCount = countActiveA11y(prefs);
  els.a11yCountBadge.textContent = String(activeCount);
  els.a11yCountBadge.classList.toggle('hidden', activeCount === 0);

  document.querySelectorAll('.scale-btn').forEach(btn => {
    const active = Number(btn.dataset.scale) === Number(prefs.fontScale);
    btn.setAttribute('aria-pressed', String(active));
  });

  els.swHighContrast.setAttribute('aria-checked', String(Boolean(prefs.highContrast)));
  els.swColorblind.setAttribute('aria-checked', String(Boolean(prefs.colorblindSafe)));
  els.swEasyRead.setAttribute('aria-checked', String(Boolean(prefs.easyRead)));
  els.swLargeTargets.setAttribute('aria-checked', String(Boolean(prefs.largeTargets)));
  els.swReducedMotion.setAttribute('aria-checked', String(Boolean(prefs.reducedMotion)));
  els.swAutoSpeak.setAttribute('aria-checked', String(Boolean(prefs.autoSpeak)));
  els.swVLibras.setAttribute('aria-checked', String(Boolean(prefs.vlibras)));
  refreshMapColors();
}

function updateA11y(partial, feedbackMsg) {
  const next = applyA11yPrefs({ ...getA11yPrefs(), ...partial });
  syncA11yControlsUI();
  if (feedbackMsg) toast(feedbackMsg);
  return next;
}

function maybeAutoSpeak(prevSightingId, snap) {
  const prefs = getA11yPrefs();
  if (!prefs.autoSpeak || !supportsSpeech()) return;

  const newSightingId = snap?.bus?.latestSighting?.id || null;
  if (newSightingId && newSightingId !== prevSightingId && newSightingId !== lastAnnouncedSightingId) {
    lastAnnouncedSightingId = newSightingId;
    speakPortuguese(buildSpokenStatus(snap, myStopId), { interrupt: true });
    return;
  }

  const myStop = snap.stops?.find(s => s.id === myStopId);
  const now = Date.now();
  if (myStop && myStop.etaMin != null && myStop.etaMin <= 3 && now - lastApproachingAnnouncedAt > 90_000) {
    lastApproachingAnnouncedAt = now;
    const msg = myStop.etaMin === 0
      ? `Atenção: o Circular da UFRPE está chegando agora em ${myStop.shortName}.`
      : `Atenção: o Circular está a cerca de ${myStop.etaMin} minutos da sua parada, ${myStop.shortName}.`;
    speakPortuguese(msg, { interrupt: false });
  }
}

function speakCurrentStatus() {
  const text = buildSpokenStatus(snapshot, myStopId);
  if (!supportsSpeech()) {
    announceSR(text, 'assertive');
    toast('Leitura por voz indisponível neste navegador. Texto enviado ao leitor de tela.', { announce: false });
    return;
  }
  speakPortuguese(text, { interrupt: true });
  announceSR(text, 'polite');
  toast('🔊 Lendo status do Circular em voz alta…', { announce: false });
}

// Populate stop selectors dynamically from activeStops
function populateSelectors() {
  els.stopsTabCount.textContent = String(activeStops.length);
  const km = (prepared.length / 1000).toFixed(1).replace('.', ',');
  els.legendRouteDist.textContent = `Rota Circular (${km} km)`;

  els.myStopSelect.innerHTML = activeStops.map(
    st => `<option value="${st.id}">${st.order}. ${escapeHtml(st.shortName)}</option>`
  ).join('');
  els.myStopSelect.value = myStopId;

  els.alertStopSelect.innerHTML =
    `<option value="">Todo o campus (Dois Irmãos)</option>` +
    activeStops.map(st => `<option value="${st.id}">${st.order}. ${escapeHtml(st.shortName)}</option>`).join('');

  els.modalStopGrid.innerHTML = activeStops.map(
    st => `<button type="button" class="stop-pick-chip ${st.id === selectedModalStop ? 'active' : ''}" data-stop="${st.id}" aria-pressed="${st.id === selectedModalStop}">${st.order}. ${escapeHtml(st.shortName)}</button>`
  ).join('');
}

// Initialize Leaflet Map
function initMap() {
  if (typeof window.L === 'undefined') {
    switchView('line');
    return;
  }

  map = window.L.map('leafletMap', {
    center: UFRPE_CAMPUS.center,
    zoom: UFRPE_CAMPUS.defaultZoom,
    zoomControl: true
  });

  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(map);

  map.on('click', ev => {
    if (!isEditingRoute) return;
    addDraftStop(ev.latlng.lat, ev.latlng.lng);
  });

  rebuildOfficialMapLayers();
}

function rebuildOfficialMapLayers() {
  if (!map) return;

  if (routeHaloLine) map.removeLayer(routeHaloLine);
  if (routeMainLine) map.removeLayer(routeMainLine);
  for (const m of stopMarkers.values()) map.removeLayer(m);
  stopMarkers.clear();
  for (const cm of closedMarkers) map.removeLayer(cm);
  closedMarkers = [];

  const stroke = getRouteStrokeColor();
  routeHaloLine = window.L.polyline(activePolyline, {
    color: stroke,
    weight: 8,
    opacity: isEditingRoute ? 0.1 : 0.25
  }).addTo(map);

  routeMainLine = window.L.polyline(activePolyline, {
    color: stroke,
    weight: 4.5,
    opacity: isEditingRoute ? 0.25 : 0.94
  }).addTo(map);

  if (!isEditingRoute) {
    for (const st of activeStops) {
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="stop-pin" data-pin="${st.id}">${st.order}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      const m = window.L.marker([st.lat, st.lng], { icon, alt: `Parada ${st.order}: ${st.shortName}` }).addTo(map);
      m.bindTooltip(`${st.order}. ${st.shortName}`, { direction: 'top', offset: [0, -10] });
      m.on('click', () => {
        if (isEditingRoute) return;
        setMyStop(st.id);
        toast(`Minha parada definida: ${st.shortName}`);
      });
      stopMarkers.set(st.id, m);
    }

    // Show closed night-shift departments (Zootecnia, Pesca) with clear lock marker
    for (const st of closedRouteStops) {
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="stop-pin is-closed" title="Fechado após 19h">🔒</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      const cm = window.L.marker([st.lat, st.lng], {
        icon,
        alt: `${st.shortName}: fechado após 19h`
      }).addTo(map);
      cm.bindTooltip(`${st.shortName} — 🔒 Fechado após 19h (atendido 07h–19h)`, { direction: 'top', offset: [0, -10] });
      cm.on('click', () => {
        toast(`${st.shortName} não é atendido após as 19h (departamento fechado).`);
      });
      closedMarkers.push(cm);
    }
  }
}

function cancelBusGlide() {
  if (busGlideRaf != null) {
    cancelAnimationFrame(busGlideRaf);
    busGlideRaf = null;
  }
}

function glideBusMarker(targetS, targetLat, targetLng, movementState) {
  if (!busMarker) return;
  cancelBusGlide();

  const reduced = getA11yPrefs().reducedMotion;
  if (movementState !== 'moving' || reduced || busVisualS == null || targetS == null) {
    busVisualS = targetS;
    busMarker.setLatLng([targetLat, targetLng]);
    return;
  }

  const fwd = forwardLoopDistance(prepared.length, busVisualS, targetS);
  if (fwd < 2 || fwd > 500) {
    busVisualS = targetS;
    busMarker.setLatLng([targetLat, targetLng]);
    return;
  }

  const startS = busVisualS;
  const durationMs = 1550;
  const started = performance.now();

  const step = nowTs => {
    if (!busMarker) {
      busGlideRaf = null;
      return;
    }
    const t = Math.min(1, (nowTs - started) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3); // smooth cubic ease-out along road curve
    const curS = (startS + fwd * eased) % prepared.length;
    busVisualS = curS;
    const pt = pointAtDistance(prepared, curS);
    busMarker.setLatLng([pt.lat, pt.lng]);
    if (t < 1) {
      busGlideRaf = requestAnimationFrame(step);
    } else {
      busVisualS = targetS;
      busMarker.setLatLng([targetLat, targetLng]);
      busGlideRaf = null;
    }
  };
  busGlideRaf = requestAnimationFrame(step);
}

function updateMap() {
  if (!map || !snapshot || isEditingRoute) return;

  for (const st of snapshot.stops) {
    const m = stopMarkers.get(st.id);
    if (!m) continue;
    const el = m.getElement()?.querySelector('.stop-pin');
    if (el) {
      el.classList.toggle('is-mine', st.id === myStopId);
      el.classList.toggle('has-onde', st.waiting > 0);
    }
    const etaStr = st.etaMin == null ? 'sem sinal' : st.etaMin === 0 ? 'aqui agora!' : `~${st.etaRangeLabel || st.etaMin} min`;
    const waitStr = st.waiting > 0 ? ` · ❓${st.waiting}` : '';
    m.setTooltipContent(`${st.order}. ${st.shortName} (${etaStr}${waitStr})`);
  }

  const bus = snapshot.bus;
  if (bus && bus.lat != null && bus.lng != null) {
    const mState = bus.movementState || 'stopped';
    const stateClass = mState === 'moving' ? 'is-moving' : mState === 'uncertain' ? 'is-uncertain' : 'is-stopped';
    const pipHtml = mState === 'stopped' ? '<span class="bus-state-pip" title="Parado no ponto">P</span>' : '';
    const pulseHtml = mState === 'moving' ? '<div class="bus-marker-pulse"></div>' : '';
    const html = `
      <div class="bus-marker-wrap ${stateClass}">
        ${pulseHtml}
        <div class="bus-marker-core ${bus.isDemo ? 'is-demo' : ''}">🚌</div>
        ${pipHtml}
      </div>`;
    const tooltipText = mState === 'stopped'
      ? `🅿️ Circular parado em ${bus.lastStop?.shortName || 'parada'} (espera média ~10 min)`
      : mState === 'moving'
        ? `💨 Circular em movimento → ${bus.nextStop?.shortName || 'próxima parada'}`
        : `⏳ Última posição registrada perto de ${bus.lastStop?.shortName || 'campus'}`;

    if (!busMarker) {
      busMarker = window.L.marker([bus.lat, bus.lng], {
        zIndexOffset: 900,
        alt: tooltipText,
        icon: window.L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] })
      }).addTo(map);
      busMarker.bindTooltip(tooltipText, { direction: 'top', offset: [0, -18] });
      busVisualS = bus.s;
    } else {
      busMarker.setIcon(window.L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] }));
      busMarker.setTooltipContent(tooltipText);
      glideBusMarker(bus.s, bus.lat, bus.lng, mState);
    }
  } else if (busMarker) {
    cancelBusGlide();
    busVisualS = null;
    map.removeLayer(busMarker);
    busMarker = null;
  }
}

// =========================================================================
// Interactive Map Route & Stop Editor (click to add, drag to move, save!)
// =========================================================================
function clearDraftMapLayers() {
  for (const m of draftMarkers) map?.removeLayer(m);
  draftMarkers = [];
  if (draftLine) {
    map?.removeLayer(draftLine);
    draftLine = null;
  }
}

function renderDraftMapLayers(customPreviewPolyline = null) {
  if (!map || !isEditingRoute) return;
  clearDraftMapLayers();

  const poly = customPreviewPolyline || (
    draftStops.length >= 2
      ? [...draftStops.map(s => [s.lat, s.lng]), [draftStops[0].lat, draftStops[0].lng]]
      : []
  );

  if (poly.length >= 2) {
    draftLine = window.L.polyline(poly, {
      color: '#f59e0b',
      weight: 5,
      opacity: 0.95,
      dashArray: customPreviewPolyline ? null : '8 8'
    }).addTo(map);
  }

  draftStops.forEach((st, idx) => {
    const icon = window.L.divIcon({
      className: '',
      html: `<div class="stop-pin is-draft">${idx + 1}</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
    const m = window.L.marker([st.lat, st.lng], {
      icon,
      draggable: true,
      zIndexOffset: 700,
      alt: `Arraste para mover parada ${idx + 1}: ${st.shortName}`
    }).addTo(map);
    m.bindTooltip(`${idx + 1}. ${st.shortName} (arraste para ajustar)`, { direction: 'top', offset: [0, -10] });
    m.on('dragend', () => {
      const pos = m.getLatLng();
      draftStops[idx].lat = +pos.lat.toFixed(6);
      draftStops[idx].lng = +pos.lng.toFixed(6);
      renderDraftList();
      renderDraftMapLayers();
      toast(`Parada ${idx + 1} (${draftStops[idx].shortName}) reposicionada.`);
    });
    draftMarkers.push(m);
  });
}

function renderDraftList() {
  els.editorStopCounter.textContent = `${draftStops.length} ${draftStops.length === 1 ? 'parada' : 'paradas'}`;
  els.btnSaveRoute.disabled = draftStops.length < 2;

  if (draftStops.length === 0) {
    els.draftStopsList.innerHTML = `<div class="empty-state">Nenhuma parada marcada ainda.<br/><strong>Clique diretamente no mapa da UFRPE</strong> na ordem em que o Circular passa!</div>`;
    return;
  }

  els.draftStopsList.innerHTML = draftStops.map((st, idx) => `
    <div class="draft-row" data-draft-idx="${idx}">
      <span class="draft-num" aria-hidden="true">${idx + 1}</span>
      <div class="draft-inputs">
        <input type="text" class="draft-name-input" data-draft-name="${idx}" value="${escapeHtml(st.shortName)}" maxlength="42" aria-label="Nome da parada ${idx + 1}" />
        <span class="draft-coords">${st.lat.toFixed(5)}, ${st.lng.toFixed(5)}</span>
      </div>
      <div class="draft-btns">
        <button type="button" class="draft-mini-btn ${st.dayOnly ? 'active' : ''}" data-draft-dayonly="${idx}" title="Atendido apenas das 07h às 19h (fecha à noite)" aria-pressed="${Boolean(st.dayOnly)}">☀️19h</button>
        <button type="button" class="draft-mini-btn ${st.longStop ? 'active' : ''}" data-draft-long="${idx}" title="Marcar como parada longa" aria-pressed="${Boolean(st.longStop)}">⏱️</button>
        <button type="button" class="draft-mini-btn" data-draft-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Subir parada ${idx + 1}">↑</button>
        <button type="button" class="draft-mini-btn" data-draft-down="${idx}" ${idx === draftStops.length - 1 ? 'disabled' : ''} aria-label="Descer parada ${idx + 1}">↓</button>
        <button type="button" class="draft-mini-btn danger" data-draft-del="${idx}" aria-label="Remover parada ${idx + 1}">🗑️</button>
      </div>
    </div>`).join('');

  els.draftStopsList.querySelectorAll('[data-draft-name]').forEach(inp => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.draftName);
      draftStops[i].shortName = inp.value;
      draftStops[i].name = inp.value;
      draftMarkers[i]?.setTooltipContent(`${i + 1}. ${inp.value || `Parada ${i + 1}`} (arraste para ajustar)`);
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-dayonly]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDayonly);
      draftStops[i].dayOnly = !draftStops[i].dayOnly;
      renderDraftList();
      toast(draftStops[i].dayOnly
        ? `${draftStops[i].shortName}: atendido apenas das 07h às 19h.`
        : `${draftStops[i].shortName}: atendido no diurno e noturno.`);
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-long]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftLong);
      draftStops[i].longStop = !draftStops[i].longStop;
      draftStops[i].dwellMin = draftStops[i].longStop ? 3.0 : 1.5;
      renderDraftList();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-up]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftUp);
      if (i <= 0) return;
      [draftStops[i - 1], draftStops[i]] = [draftStops[i], draftStops[i - 1]];
      renderDraftList();
      renderDraftMapLayers();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-down]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDown);
      if (i >= draftStops.length - 1) return;
      [draftStops[i], draftStops[i + 1]] = [draftStops[i + 1], draftStops[i]];
      renderDraftList();
      renderDraftMapLayers();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-del]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDel);
      const removed = draftStops.splice(i, 1)[0];
      renderDraftList();
      renderDraftMapLayers();
      toast(`Parada "${removed?.shortName || i + 1}" removida do rascunho.`);
    });
  });
}

function addDraftStop(lat, lng) {
  const num = draftStops.length + 1;
  draftStops.push({
    id: `parada_${Date.now().toString(36)}_${num}`,
    order: num,
    shortName: `Parada ${num}`,
    name: `Parada ${num}`,
    sector: 'Campus Dois Irmãos · UFRPE',
    lat: +lat.toFixed(6),
    lng: +lng.toFixed(6),
    dwellMin: 1.5,
    longStop: false
  });
  renderDraftList();
  renderDraftMapLayers();
  const lastInput = els.draftStopsList.querySelector(`[data-draft-name="${draftStops.length - 1}"]`);
  if (lastInput) {
    lastInput.focus();
    lastInput.select();
  }
  toast(`Parada ${num} adicionada no mapa! Digite o nome ao lado.`);
}

function openRouteEditor() {
  if (!currentAccount?.isAdmin) {
    toast('Acesso restrito: apenas administradores podem editar as paradas oficiais.', 'assertive');
    return;
  }
  isEditingRoute = true;
  switchView('map');
  draftStops = allRouteStops.map(s => ({ ...s }));
  els.editorLoopMin.value = String(snapshot?.campus?.typicalLoopMinutes || UFRPE_CAMPUS.typicalLoopMinutes || 25);
  els.btnEditRoute.setAttribute('aria-pressed', 'true');
  if (els.editMenuTitle) els.editMenuTitle.textContent = '✓ Sair da edição de paradas';
  closeMenuModal();
  els.editMapBanner.classList.remove('hidden');
  els.routeEditorCard.classList.remove('hidden');
  els.leafletMap.classList.add('editing-route');

  rebuildOfficialMapLayers();
  renderDraftList();
  renderDraftMapLayers();
  if (map) setTimeout(() => map.invalidateSize(), 60);
  toast('Modo edição (Admin) ativado: clique no mapa para marcar ou arraste os pinos.');
}

function closeRouteEditor(silent = false) {
  isEditingRoute = false;
  clearDraftMapLayers();
  els.btnEditRoute.setAttribute('aria-pressed', 'false');
  if (els.editMenuTitle) els.editMenuTitle.textContent = 'Editar paradas oficiais (Admin)';
  els.editMapBanner.classList.add('hidden');
  els.routeEditorCard.classList.add('hidden');
  els.leafletMap.classList.remove('editing-route');

  rebuildOfficialMapLayers();
  updateMap();
  if (map) setTimeout(() => map.invalidateSize(), 60);
  if (!silent) toast('Edição de paradas cancelada.');
}

async function previewDraftOnRoads() {
  if (draftStops.length < 2) {
    toast('Marque pelo menos 2 paradas no mapa para traçar a rota.');
    return;
  }
  els.btnPreviewRoute.disabled = true;
  els.btnPreviewRoute.textContent = '⏳ Calculando…';
  const res = await sync.post('/api/route/preview', { stops: draftStops, snapToRoads: true });
  els.btnPreviewRoute.disabled = false;
  els.btnPreviewRoute.textContent = '🛣️ Traçar na Transrural';

  if (res.ok && res.polyline) {
    renderDraftMapLayers(res.polyline);
    const km = (res.loopDistanceMeters / 1000).toFixed(2).replace('.', ',');
    toast(res.snapped
      ? `Traçado 100% interno pela Transrural calculado (${km} km)!`
      : `Prévia gerada (${km} km).`);
  } else {
    toast(res.error || 'Não foi possível calcular o traçado.');
  }
}

async function saveDraftRoute() {
  if (draftStops.length < 2) {
    toast('Marque pelo menos 2 paradas antes de salvar.');
    return;
  }
  els.btnSaveRoute.disabled = true;
  els.btnSaveRoute.textContent = '⏳ Salvando e ajustando nas ruas…';
  const loopMin = Number(els.editorLoopMin.value) || 20;
  const res = await sync.post('/api/route', {
    stops: draftStops,
    typicalLoopMinutes: loopMin,
    snapToRoads: true
  });
  els.btnSaveRoute.disabled = false;
  els.btnSaveRoute.textContent = '💾 Salvar rota oficial na UFRPE';

  if (res.ok) {
    closeRouteEditor(true);
    const km = ((res.loopDistanceMeters || prepared.length) / 1000).toFixed(2).replace('.', ',');
    toast(`✅ Rota salva com ${res.stopsCount || draftStops.length} paradas (${km} km)!`);
  } else {
    toast(res.error || 'Erro ao salvar a rota.');
  }
}

function copyDraftJson() {
  const clean = draftStops.map((s, idx) => ({
    order: idx + 1,
    shortName: s.shortName,
    lat: s.lat,
    lng: s.lng,
    longStop: Boolean(s.longStop)
  }));
  const json = JSON.stringify(clean, null, 2);
  if (navigator.clipboard) {
    navigator.clipboard.writeText(json).then(
      () => toast(`JSON de ${clean.length} paradas copiado! Pode colar no chat se quiser.`),
      () => toast('Não foi possível acessar a área de transferência.')
    );
  } else {
    toast('Área de transferência indisponível neste navegador.');
  }
}

// =========================================================================
// Rendering Views
// =========================================================================
function renderSchematic() {
  if (!snapshot) return;
  const rows = snapshot.stops.map(st => {
    const etaText = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `${st.etaRangeLabel || '~' + st.etaMin} min`;
    const waitChip = st.waiting > 0 ? `<span class="badge badge-sight">❓ ${st.waiting}</span>` : '';
    const busChip = st.isBusHere ? `<span class="badge badge-gps">🚌 Agora</span>` : '';
    const aria = `Parada ${st.order}, ${st.shortName}, ${st.etaMin == null ? 'sem estimativa' : st.etaMin === 0 ? 'Circular chegando agora' : `estimativa entre ${st.etaMinLow} e ${st.etaMinHigh} minutos`}${st.waiting > 0 ? `, ${st.waiting} aguardando` : ''}`;
    return `
      <button type="button" class="sch-node ${st.id === myStopId ? 'is-mine' : ''} ${st.isBusHere ? 'is-bus' : ''}" data-sch-stop="${st.id}" aria-label="${escapeHtml(aria)}" aria-pressed="${st.id === myStopId}">
        <span class="sch-dot" aria-hidden="true"></span>
        <div>
          <strong>${st.order}. ${escapeHtml(st.shortName)}</strong>
          <div class="muted-meta">${escapeHtml(st.sector)}</div>
        </div>
        <div class="stop-right">
          ${busChip}${waitChip}
          <span class="stop-eta">${etaText}</span>
        </div>
      </button>`;
  }).join('');
  const closedHtml = closedRouteStops.length > 0
    ? `<div class="closed-stops-box">
        <div class="closed-stops-title">🔒 Sem atendimento após 19h (departamentos fechados)</div>
        ${closedRouteStops.map(st => `<div class="closed-stop-item"><span>${escapeHtml(st.shortName)}</span><span class="badge badge-neutral">07h–19h</span></div>`).join('')}
      </div>`
    : '';
  els.schematicView.innerHTML = `<div class="schematic-track">${rows}</div>${closedHtml}`;
  els.schematicView.querySelectorAll('.sch-node').forEach(node => {
    node.addEventListener('click', () => {
      setMyStop(node.dataset.schStop);
      const st = activeStops.find(x => x.id === myStopId);
      toast(`Minha parada definida: ${st?.shortName || myStopId}`);
    });
  });
}

function renderShiftBar() {
  if (!snapshot?.schedule) return;
  const sched = snapshot.schedule;
  const isNight = sched.shift === 'night';
  els.shiftBar.classList.toggle('is-night', isNight);
  const modeNote = sched.mode === 'auto' ? ` · Agora ${snapshot.clock.hhmm}` : ' · Manual';
  els.shiftLabel.textContent = `${sched.label}${modeNote}`;
  if (els.shiftChipText) {
    els.shiftChipText.textContent = isNight ? `🌙 19h–22h30` : `☀️ 07h–19h`;
  }
  els.btnShiftChip?.classList.toggle('is-night', isNight);
  document.querySelectorAll('.shift-pill').forEach(btn => {
    const active = btn.dataset.shift === (sched.mode || 'auto');
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function renderHero() {
  if (!snapshot) return;
  renderShiftBar();
  const bus = snapshot.bus;
  const myStop = snapshot.stops.find(s => s.id === myStopId) || snapshot.stops[0];
  if (!myStop) return;

  els.btnDemo.classList.toggle('active-demo', Boolean(snapshot.demoActive));
  els.btnDemo.setAttribute('aria-pressed', String(Boolean(snapshot.demoActive)));
  if (els.demoMenuTitle) {
    els.demoMenuTitle.textContent = snapshot.demoActive
      ? '⏹ Parar simulação em andamento'
      : 'Simular o Circular (modo teste)';
  }

  if (snapshot.activeAlert) {
    const meta = alertMeta(snapshot.activeAlert.kind);
    els.alertBanner.classList.remove('hidden');
    els.alertBannerTitle.textContent = `${meta.icon} ${meta.title}`;
    els.alertBannerText.textContent = `(${snapshot.activeAlert.stopName}, ${formatAge(Math.round((snapshot.now - snapshot.activeAlert.ts) / 1000))})${snapshot.activeAlert.note ? ' — ' + snapshot.activeAlert.note : ''}`;
  } else {
    els.alertBanner.classList.add('hidden');
  }

  els.heroEtaBox.classList.remove('eta-now');
  if (myStop.etaMin == null) {
    els.heroEtaValue.textContent = '--';
    els.heroEtaUnit.textContent = 'sem sinal';
  } else if (myStop.etaMin === 0) {
    els.heroEtaValue.textContent = 'AGORA';
    els.heroEtaUnit.textContent = 'na parada!';
    els.heroEtaBox.classList.add('eta-now');
  } else if (myStop.etaMinLow != null && myStop.etaMinHigh > myStop.etaMinLow) {
    els.heroEtaValue.textContent = `${myStop.etaMinLow}–${myStop.etaMinHigh}`;
    els.heroEtaUnit.textContent = 'min p/ você';
  } else {
    els.heroEtaValue.textContent = `~${myStop.etaMin}`;
    els.heroEtaUnit.textContent = 'min p/ você';
  }

  els.sourceBadge.className = 'badge';
  els.movementBadge.className = 'badge hidden';
  if (bus.source === 'gps') {
    els.sourceBadge.classList.add('badge-gps');
    els.sourceBadge.textContent = `📡 Ao vivo (${bus.activeBeacons} GPS)`;
    els.movementBadge.className = bus.movementState === 'stopped' ? 'badge badge-stopped' : 'badge badge-moving';
    els.movementBadge.textContent = bus.movementLabel;
    els.heroSummary.innerHTML = bus.movementState === 'stopped'
      ? `Circular <strong>parado em ${escapeHtml(bus.lastStop.shortName)}</strong> (costuma aguardar ~10 min no ponto). Próxima: <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`
      : `Circular <strong>em movimento</strong> perto de <strong>${escapeHtml(bus.lastStop.shortName)}</strong> → <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
  } else if (bus.source === 'sighting') {
    els.sourceBadge.classList.add('badge-sight');
    els.sourceBadge.textContent = '👀 Relato colaborativo';
    els.movementBadge.className =
      bus.movementState === 'stopped'
        ? 'badge badge-stopped'
        : bus.movementState === 'moving'
          ? 'badge badge-moving'
          : 'badge badge-neutral';
    els.movementBadge.textContent = bus.movementLabel;
    if (bus.departedByPeers) {
      els.heroSummary.innerHTML = `Colegas avisaram que o Circular <strong>já saiu de ${escapeHtml(bus.lastStop.shortName)}</strong>, seguindo para <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
    } else if (bus.movementState === 'stopped') {
      const waitNote = bus.estWaitLeftMin ? ` (espera estimada restante: ~${bus.estWaitLeftMin} min)` : ' (costuma aguardar ~10 min)';
      els.heroSummary.innerHTML = `Circular <strong>parado em ${escapeHtml(bus.lastStop.shortName)}</strong>${waitNote}. Próxima parada: <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
    } else if (bus.movementState === 'moving') {
      els.heroSummary.innerHTML = `Visto saindo de <strong>${escapeHtml(bus.lastStop.shortName)}</strong>, seguindo para <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
    } else {
      els.heroSummary.innerHTML = `Última posição registrada em <strong>${escapeHtml(bus.lastStop.shortName)}</strong> — pode já ter se deslocado. Confirme se avistar!`;
    }
  } else if (bus.source === 'demo') {
    els.sourceBadge.classList.add('badge-demo');
    els.sourceBadge.textContent = '🧪 Simulação';
    els.movementBadge.className = bus.movementState === 'stopped' ? 'badge badge-stopped' : 'badge badge-moving';
    els.movementBadge.textContent = bus.movementLabel;
    els.heroSummary.innerHTML = bus.movementState === 'stopped'
      ? `Teste: ônibus <strong>parado em ${escapeHtml(bus.lastStop.shortName)}</strong> (simulando espera de ~10 min antes de seguir para <strong>${escapeHtml(bus.nextStop.shortName)}</strong>).`
      : `Teste: ônibus <strong>em deslocamento</strong> saindo de <strong>${escapeHtml(bus.lastStop.shortName)}</strong> → <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
  } else {
    els.sourceBadge.classList.add('badge-neutral');
    els.sourceBadge.textContent = snapshot.clock.inOperatingWindow ? '⏳ Sem relato recente' : '🌙 Fora do expediente';
    els.heroSummary.innerHTML = `Ainda sem sinal do Circular nos últimos 35 min. Toque em <strong>"Onde?"</strong> ou <strong>"Vi o Circular!"</strong> para ativar a rede.`;
  }

  if (bus.crowding) {
    els.crowdingBadge.classList.remove('hidden');
    els.crowdingBadge.textContent = crowdAccessibleLabel(bus.crowding);
  } else {
    els.crowdingBadge.classList.add('hidden');
  }

  if (bus.accessibility) {
    els.rampBadge.className = bus.accessibility === 'rampa_ok' ? 'badge badge-ramp' : 'badge badge-ramp-warn';
    els.rampBadge.textContent = rampAccessibilityLabel(bus.accessibility);
  } else {
    els.rampBadge.className = 'badge badge-ramp hidden';
  }

  els.ageLabel.textContent = bus.ageSec != null ? formatAge(bus.ageSec) : '';

  const pct = Math.round((bus.confidence || 0) * 100);
  els.confidenceWrap?.classList.toggle('hidden', pct === 0);
  els.confidenceFill.style.width = `${pct}%`;
  els.confidenceBar.setAttribute('aria-valuenow', String(pct));
  els.confidenceText.textContent = pct > 0 ? `${pct}% confiança` : '';

  // Waze-style bilateral validation buttons ("👍 Ainda está lá" + "💨 Já saiu")
  const profile = loadProfile();
  if (bus.latestSighting) {
    const ls = bus.latestSighting;
    const isAuthor = ls.authorId === myPublicId(profile);
    const alreadyConf = (ls.confirmations || []).includes(myPublicId(profile));
    const alreadyDism = (ls.dismissals || []).includes(myPublicId(profile));

    if (!isAuthor) {
      els.btnConfirmLatest.classList.remove('hidden');
      els.btnConfirmLatest.disabled = alreadyConf;
      els.confirmCount.textContent = `(${1 + (ls.confirmations || []).length})`;
      els.btnConfirmLatest.dataset.sightingId = ls.id;
    } else {
      els.btnConfirmLatest.classList.add('hidden');
    }

    els.btnDismissLatest.classList.remove('hidden');
    els.btnDismissLatest.disabled = alreadyDism;
    const dCount = (ls.dismissals || []).length;
    els.dismissCount.textContent = dCount > 0 ? `(${dCount})` : '';
    els.btnDismissLatest.dataset.sightingId = ls.id;
  } else {
    els.btnConfirmLatest.classList.add('hidden');
    els.btnDismissLatest.classList.add('hidden');
  }

  // Google Maps-inspired Historical Campus Pattern Strip (prominent on cold start, transparent always)
  if (snapshot.historical?.summary) {
    const isCold = bus.source === 'unknown';
    els.historicalStrip.classList.remove('hidden');
    els.historicalStrip.classList.toggle('is-coldstart', isCold);
    els.historicalBadge.textContent = isCold
      ? '📊 Padrão histórico (não é ao vivo)'
      : snapshot.historical.isObserved
        ? `📊 Histórico (${snapshot.historical.observedSamples} amostras)`
        : '📊 Histórico do horário';
    els.historicalText.textContent = snapshot.historical.summary;
  } else {
    els.historicalStrip.classList.add('hidden');
  }

  renderWazePrompt();
  updateBeaconPowerUI();

  const totalWait = snapshot.onde.totalWaiting;
  els.ondeStrip.classList.toggle('active', totalWait > 0);
  if (totalWait === 0) {
    els.ondeSummary.textContent = 'Ninguém perguntou "onde?" agora. Toque no botão abaixo se estiver esperando.';
  } else {
    const topStops = Object.entries(snapshot.onde.byStop)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([sid, count]) => {
        const s = activeStops.find(x => x.id === sid);
        return `${s ? s.shortName : sid} (${count})`;
      })
      .join(', ');
    els.ondeSummary.textContent = `${totalWait} ${totalWait === 1 ? 'estudante perguntando' : 'estudantes perguntando'} "onde?" agora: ${topStops}`;
  }
}

function renderWazePrompt() {
  if (!snapshot?.bus || snapshot.bus.source !== 'sighting' || !snapshot.bus.latestSighting) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }
  const latest = snapshot.bus.latestSighting;
  const ageSec = snapshot.bus.ageSec ?? 9999;
  const profile = loadProfile();
  const alreadyVoted =
    (latest.confirmations || []).includes(myPublicId(profile)) ||
    (latest.dismissals || []).includes(myPublicId(profile));

  if (ageSec > 12 * 60 || alreadyVoted || dismissedWazePrompts.has(latest.id)) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  const stop = activeStops.find(s => s.id === latest.stopId);
  if (!stop) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  let nearViaGps = false;
  let distM = null;
  if (lastUserCoords) {
    distM = Math.round(haversineMetres(lastUserCoords.lat, lastUserCoords.lng, stop.lat, stop.lng));
    nearViaGps = distM <= 120;
  }
  const atSelectedStop = myStopId === stop.id;
  if (!nearViaGps && !atSelectedStop) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  const isAuthor = latest.authorId === myPublicId(profile);
  if (isAuthor && latest.status !== 'parado') {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  els.wazePromptCard.classList.remove('hidden');
  els.wazePromptCard.dataset.sightingId = latest.id;
  els.wazePromptTag.textContent = nearViaGps
    ? `📍 Você está a ${distM}m de ${stop.shortName}`
    : `📍 Sua parada: ${stop.shortName}`;

  if (isAuthor) {
    els.wazePromptTitle.textContent = `O Circular já saiu de ${stop.shortName}?`;
    els.wazePromptSub.textContent = 'Se ele partiu antes dos 10 min habituais, avise em 1 toque para atualizar o mapa.';
    els.btnWazeYes.classList.add('hidden');
    els.btnWazeGone.classList.remove('hidden');
  } else {
    els.wazePromptTitle.textContent = `O Circular ainda está em ${stop.shortName}?`;
    els.wazePromptSub.textContent = `Relatado ${formatAge(ageSec)} por ${latest.nickname}. Sua validação ajuda todo o campus.`;
    els.btnWazeYes.classList.remove('hidden');
    els.btnWazeGone.classList.remove('hidden');
  }
}

function openPostTripPrompt(titleText = 'Como estava o Circular agora?') {
  postTripCrowd = '';
  postTripRamp = '';
  els.postTripTitle.textContent = titleText;
  els.postTripCard.querySelectorAll('.pt-crowd-chip, .pt-ramp-chip').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
  els.btnSendPostTrip.disabled = true;
  els.postTripCard.classList.remove('hidden');
}

function closePostTripPrompt() {
  els.postTripCard.classList.add('hidden');
}

function getBeaconIntervalMs() {
  if (beaconManualEco || batteryLow) return 25_000;
  if (snapshot?.bus?.movementState === 'stopped') return 20_000;
  return 6_000;
}

function updateBeaconPowerUI() {
  if (!els.beaconPowerBadge) return;
  const intervalSec = Math.round(getBeaconIntervalMs() / 1000);
  const battNote = batteryLevelPct != null ? ` · ${batteryLevelPct}%` : '';
  if (beaconManualEco || batteryLow) {
    els.beaconPowerBadge.textContent = `🔋 Economia de bateria · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-sight';
  } else if (snapshot?.bus?.movementState === 'stopped') {
    els.beaconPowerBadge.textContent = `🔋 Parado no ponto · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-eco';
  } else {
    els.beaconPowerBadge.textContent = `🔋 GPS adaptativo · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-eco';
  }
  els.btnBeaconEco.classList.toggle('active', beaconManualEco);
  els.btnBeaconEco.setAttribute('aria-pressed', String(beaconManualEco));
}

function renderStopsList() {
  if (!snapshot) return;
  els.stopsList.innerHTML = snapshot.stops.map(st => {
    const etaStr = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `${st.etaRangeLabel || '~' + st.etaMin}m`;
    const badges = [
      st.isBusHere ? '<span class="badge badge-gps">🚌 Agora</span>' : '',
      st.dayOnly ? '<span class="badge badge-neutral">☀️ 07h–19h</span>' : '',
      st.longStop ? '<span class="badge badge-neutral">Parada longa</span>' : '',
      st.waiting > 0 ? `<span class="badge badge-sight">❓ ${st.waiting}</span>` : ''
    ].filter(Boolean).join('');

    return `
      <div class="stop-row ${st.id === myStopId ? 'is-mine' : ''} ${st.isBusHere ? 'is-bus' : ''}">
        <button type="button" class="stop-left" data-select-stop="${st.id}" aria-pressed="${st.id === myStopId}" aria-label="Selecionar ${escapeHtml(st.shortName)} como minha parada">
          <div class="stop-num" aria-hidden="true">${st.order}</div>
          <div class="stop-meta">
            <div class="stop-name">${escapeHtml(st.shortName)} ${badges}</div>
            <div class="stop-sector">${escapeHtml(st.sector)}</div>
          </div>
        </button>
        <div class="stop-right">
          <span class="stop-eta">${etaStr}</span>
          <button type="button" class="stop-quick-btn" data-quick-saw="${st.id}" aria-label="Marcar que vi o Circular em ${escapeHtml(st.shortName)}">Vi aqui</button>
        </div>
      </div>`;
  }).join('') + (closedRouteStops.length > 0
    ? `<div class="closed-stops-box">
        <div class="closed-stops-title">🔒 Departamentos fechados após 19h (sem Circular à noite)</div>
        ${closedRouteStops.map(st => `<div class="closed-stop-item"><span>${escapeHtml(st.shortName)}</span><span class="badge badge-neutral">Atendido 07h–19h</span></div>`).join('')}
      </div>`
    : '');

  els.stopsList.querySelectorAll('[data-select-stop]').forEach(el => {
    el.addEventListener('click', () => {
      setMyStop(el.dataset.selectStop);
      const st = activeStops.find(x => x.id === myStopId);
      if (map && st) {
        map.panTo([st.lat, st.lng], { animate: !getA11yPrefs().reducedMotion });
      }
      toast(`Minha parada: ${st?.shortName || myStopId}`);
    });
  });

  els.stopsList.querySelectorAll('[data-quick-saw]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.quickSaw;
      const res = await sync.post('/api/sighting', { stopId: sid, status: 'parado' });
      if (res.ok) {
        const st = activeStops.find(x => x.id === sid);
        toast(`Avistamento enviado em ${st?.shortName || sid}! (+${res.xpEarned || 15} XP)`);
        renderProfile();
        openPostTripPrompt(`Como estava o Circular em ${st?.shortName || 'essa parada'}?`);
      } else {
        toast(res.error || 'Não foi possível enviar.');
      }
    });
  });
}

function renderFeed() {
  if (!snapshot) return;
  const profile = loadProfile();
  const items = [
    ...snapshot.sightings.map(s => ({ type: 'sighting', ts: s.ts, data: s })),
    ...snapshot.alerts.map(a => ({ type: 'alert', ts: a.ts, data: a })),
    ...snapshot.onde.recent.map(o => ({ type: 'onde', ts: o.ts, data: o }))
  ].sort((a, b) => b.ts - a.ts).slice(0, 18);

  els.feedCount.textContent = String(items.length);

  if (items.length === 0) {
    els.feedList.innerHTML = `<div class="empty-state">Nenhum evento nos últimos minutos.<br/>Use <strong>"Vi o Circular!"</strong> ou <strong>"Simular"</strong> no topo para testar o fluxo completo.</div>`;
    return;
  }

  els.feedList.innerHTML = items.map(item => {
    const age = formatAge(Math.round((snapshot.now - item.ts) / 1000));
    if (item.type === 'sighting') {
      const s = item.data;
      const confCount = 1 + (s.confirmations || []).length;
      const dismCount = (s.dismissals || []).length;
      const canConfirm = s.authorId !== myPublicId(profile) && !(s.confirmations || []).includes(myPublicId(profile));
      const canDismiss = !(s.dismissals || []).includes(myPublicId(profile));
      const rampText = s.accessibility ? ` · ${rampAccessibilityLabel(s.accessibility)}` : '';
      return `
        <div class="feed-item">
          <div class="feed-head">
            <strong>🚌 ${escapeHtml(s.stopName)} · ${s.status === 'parado' ? 'Parado' : 'Passou'}</strong>
            <span class="muted-meta">${age}</span>
          </div>
          ${s.note ? `<div class="muted-meta">"${escapeHtml(s.note)}"</div>` : ''}
          <div class="feed-actions">
            <span class="muted-meta">por ${escapeHtml(s.nickname)} ${s.crowding ? '· ' + crowdAccessibleLabel(s.crowding) : ''}${rampText}</span>
            <div class="feed-vote-btns">
              ${canConfirm
                ? `<button type="button" class="stop-quick-btn" data-confirm-id="${s.id}">👍 ${confCount}</button>`
                : `<span class="badge badge-gps">✓ ${confCount}</span>`}
              ${canDismiss
                ? `<button type="button" class="stop-quick-btn btn-mini-dismiss" data-dismiss-id="${s.id}">💨 Já saiu${dismCount ? ` (${dismCount})` : ''}</button>`
                : `<span class="badge badge-sight">💨 ${dismCount}</span>`}
            </div>
          </div>
        </div>`;
    }
    if (item.type === 'alert') {
      const a = item.data;
      const meta = alertMeta(a.kind);
      return `
        <div class="feed-item">
          <div class="feed-head">
            <strong>${meta.icon} ${meta.title} (${escapeHtml(a.stopName)})</strong>
            <span class="muted-meta">${age}</span>
          </div>
          ${a.note ? `<div class="muted-meta">"${escapeHtml(a.note)}"</div>` : ''}
          <span class="muted-meta">aviso por ${escapeHtml(a.nickname)}</span>
        </div>`;
    }
    const o = item.data;
    return `
      <div class="feed-item">
        <div class="feed-head">
          <strong>❓ "Onde?" em ${escapeHtml(o.stopName)}</strong>
          <span class="muted-meta">${age}</span>
        </div>
        <span class="muted-meta">${escapeHtml(o.nickname)} está aguardando nesta parada</span>
      </div>`;
  }).join('') + (closedRouteStops.length > 0
    ? `<div class="closed-stops-box">
        <div class="closed-stops-title">🔒 Departamentos fechados após 19h (sem Circular à noite)</div>
        ${closedRouteStops.map(st => `<div class="closed-stop-item"><span>${escapeHtml(st.shortName)}</span><span class="badge badge-neutral">Atendido 07h–19h</span></div>`).join('')}
      </div>`
    : '');

  els.feedList.querySelectorAll('[data-confirm-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const res = await sync.post('/api/confirm', { sightingId: btn.dataset.confirmId });
      if (res.ok) {
        toast(`Confirmação registrada! (+${res.xpEarned || 8} XP)`);
        renderProfile();
      } else {
        toast(res.error || 'Não foi possível confirmar.');
      }
    });
  });

  els.feedList.querySelectorAll('[data-dismiss-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const res = await sync.post('/api/dismiss', { sightingId: btn.dataset.dismissId });
      if (res.ok) {
        toast(`Atualizado: avisado que o Circular já saiu! (+${res.xpEarned || 6} XP)`);
        renderProfile();
      } else {
        toast(res.error || 'Não foi possível atualizar.');
      }
    });
  });
}

function renderProfile() {
  const profile = loadProfile();
  const lvl = levelForXp(profile.xp || 0);
  els.profileBadge.textContent = lvl.badge;
  els.profileLevel.textContent = lvl.title;
  els.profileXp.textContent = `${lvl.xp} XP`;
  els.levelFill.style.width = `${Math.round(lvl.progress * 100)}%`;
  els.levelHint.textContent = lvl.next
    ? `Faltam ${lvl.next.minXp - lvl.xp} XP para "${lvl.next.title}"`
    : 'Nível máximo alcançado na UFRPE! 🏆';
  if (document.activeElement !== els.nickInput) {
    els.nickInput.value = currentAccount ? currentAccount.nickname : (profile.nickname || '');
  }
  const lockedByAccount = Boolean(currentAccount);
  els.nickInput.disabled = lockedByAccount;
  if (els.nickSubmitBtn) els.nickSubmitBtn.disabled = lockedByAccount;
  if (els.nickFormLabel) {
    els.nickFormLabel.textContent = lockedByAccount
      ? (currentAccount.isUfrpeEmail
          ? '🎓 Nome pareado à sua conta institucional UFRPE'
          : '👤 Nome vinculado à sua conta cadastrada')
      : 'Seu nome no ranking (nomes reais; termos impróprios são bloqueados)';
  }

  if (!snapshot) return;
  const lb = snapshot.leaderboard || [];
  if (lb.length === 0) {
    els.leaderboardList.innerHTML = `<div class="empty-state">Seja o primeiro Olheiro da Rural no ranking hoje!</div>`;
    return;
  }
  els.leaderboardList.innerHTML = lb.map(item => {
    const badgesStr = (item.badges || []).length
      ? ` <span class="muted-meta">${item.badges.map(b => escapeHtml(b)).join(' ')}</span>`
      : '';
    return `
      <div class="lb-row">
        <div><strong>#${item.rank}</strong> ${item.level.badge} ${escapeHtml(item.nickname)}${badgesStr}</div>
        <div class="xp-pill">${item.xp} XP</div>
      </div>`;
  }).join('');

  renderAccountPortal();
}

// =========================================================================
// Student Account Portal (Optional Login, Score Dashboard & Rewards Exchange)
// =========================================================================
function setAccountState(acc) {
  currentAccount = acc || null;
  if (currentAccount) {
    const profile = loadProfile();
    profile.nickname = currentAccount.nickname || profile.nickname;
    profile.xp = currentAccount.xp ?? profile.xp;
    profile.pointsBalance = currentAccount.pointsBalance ?? profile.pointsBalance;
    profile.reports = currentAccount.reports ?? profile.reports;
    saveProfile(profile);
  }
  renderAccountHeader();
  renderAccountPortal();
}

function renderAccountHeader() {
  const isAdmin = Boolean(currentAccount?.isAdmin);
  els.btnEditRoute.classList.toggle('hidden', !isAdmin);
  // The shared simulator changes what EVERY student sees, so only admins get it (offline it stays local).
  els.btnDemo.classList.toggle('hidden', !(isAdmin || sync.mode === 'local'));
  if (!isAdmin && isEditingRoute) {
    closeRouteEditor(true);
  }
  if (currentAccount) {
    els.accountBtnIcon.textContent = isAdmin ? '🛡️' : currentAccount.isUfrpeEmail ? '🎓' : '👤';
    const first = String(currentAccount.nickname || 'Conta').split(' ')[0].slice(0, 12);
    els.accountBtnLabel.textContent = first;
    els.accountPtsPill.textContent = `${currentAccount.pointsBalance || 0} pts`;
    els.accountPtsPill.classList.remove('hidden');
  } else {
    els.accountBtnIcon.textContent = '👤';
    els.accountBtnLabel.textContent = 'Entrar';
    els.accountPtsPill.classList.add('hidden');
  }
}

async function refreshAccountState() {
  const token = loadAuthToken();
  if (!token) {
    setAccountState(null);
    return;
  }
  const res = await sync.post('/api/account/me', {});
  if (res.ok && res.authenticated && res.account) {
    setAccountState(res.account);
  } else if (res.ok && res.authenticated === false) {
    saveAuthToken('');
    setAccountState(null);
  }
}

function setAuthFormMode(mode) {
  const isReg = mode === 'register';
  els.authModeRegisterBtn.classList.toggle('active', isReg);
  els.authModeLoginBtn.classList.toggle('active', !isReg);
  els.authModeRegisterBtn.setAttribute('aria-selected', String(isReg));
  els.authModeLoginBtn.setAttribute('aria-selected', String(!isReg));
  els.registerForm.classList.toggle('hidden', !isReg);
  els.loginForm.classList.toggle('hidden', isReg);
  els.authErrorBox.classList.add('hidden');
}

function showAuthError(msg) {
  els.authErrorBox.textContent = msg;
  els.authErrorBox.classList.remove('hidden');
}

function switchPortalTab(tabName) {
  document.querySelectorAll('.portal-tab').forEach(btn => {
    const on = btn.dataset.portalTab === tabName;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.portal-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `portalPane-${tabName}`);
  });
  renderAccountPortal();
}

function openAccountModal(initialTab = 'auth') {
  renderAccountPortal();
  switchPortalTab(initialTab);
  els.accountModal.classList.remove('hidden');
  accountTrap.activate();
  refreshAccountState();
}

function closeAccountModal() {
  if (els.accountModal.classList.contains('hidden')) return;
  els.accountModal.classList.add('hidden');
  accountTrap.deactivate();
}

function renderAccountPortal() {
  if (!els.accountModal) return;
  const profile = loadProfile();
  const signedIn = Boolean(currentAccount);

  els.authGuestView.classList.toggle('hidden', signedIn);
  els.authSignedInView.classList.toggle('hidden', !signedIn);

  const xp = signedIn ? (currentAccount.xp || 0) : (profile.xp || 0);
  const balance = signedIn ? (currentAccount.pointsBalance || 0) : (profile.pointsBalance ?? profile.xp ?? 0);
  const reports = signedIn ? (currentAccount.reports || 0) : (profile.reports || 0);
  const lvl = levelForXp(xp);
  const rank = signedIn && currentAccount.rank ? `#${currentAccount.rank}` : '—';

  const isAdmin = Boolean(currentAccount?.isAdmin);
  els.adminActiveBanner?.classList.toggle('hidden', !isAdmin);
  els.adminUnlockBox?.classList.toggle('hidden', isAdmin);

  if (signedIn) {
    els.accAvatarBadge.textContent = lvl.badge;
    els.accDisplayName.textContent = currentAccount.nickname;
    els.accEmailLine.textContent = currentAccount.email;
    els.accCourseLine.textContent = currentAccount.course || 'Campus Dois Irmãos · UFRPE';
    els.accPointsHero.textContent = `${balance} pts`;
    const badges = currentAccount.badges?.length
      ? currentAccount.badges
      : ['🌱 Olheiro Cadastrado'];
    els.accBadgesRow.innerHTML = badges
      .map(b => `<span class="ufrpe-badge-chip">${escapeHtml(b)}</span>`)
      .join('');
    const pending = Boolean(currentAccount.pendingVerification) && sync.mode !== 'local';
    els.verifyEmailBox?.classList.toggle('hidden', !pending);
    if (els.verifyEmailTarget) els.verifyEmailTarget.textContent = currentAccount.email;
  } else if (els.regNick && !els.regNick.value && profile.nickname && profile.nickname !== 'Estudante Rural') {
    els.regNick.value = profile.nickname;
  }

  // Score Dashboard Pane
  els.scoreBalanceVal.textContent = `${balance} pts`;
  els.scoreXpVal.textContent = `${xp} XP`;
  els.scoreRankVal.textContent = rank;
  els.scoreReportsVal.textContent = String(reports);
  els.scoreLevelTitle.textContent = `${lvl.badge} ${lvl.title}`;
  els.scoreLevelFill.style.width = `${Math.round(lvl.progress * 100)}%`;
  els.scoreNextHint.textContent = lvl.next
    ? `Faltam ${lvl.next.minXp - xp} XP p/ ${lvl.next.title}`
    : 'Nível máximo UFRPE! 🏆';

  // Rewards Exchange Pane
  els.rewardsWalletBalance.textContent = `${balance} pts`;
  els.rewardsWalletHint.textContent = signedIn ? 'Conta ativa · pronto p/ troca' : 'Entre na aba Conta p/ resgatar';
  els.rewardsWalletHint.className = signedIn ? 'badge badge-gps' : 'badge badge-sight';

  const catalog = snapshot?.rewardsCatalog || REWARDS_CATALOG;
  const redemptions = signedIn ? (currentAccount.redemptions || []) : [];

  els.rewardsCatalogList.innerHTML = catalog.map(r => {
    const owned = !r.repeatable && redemptions.some(x => x.rewardId === r.id);
    const canAfford = signedIn && !owned && balance >= r.cost;
    const btnText = owned
      ? '✓ Já desbloqueado'
      : !signedIn
        ? 'Entrar p/ trocar'
        : balance >= r.cost
          ? 'Resgatar agora'
          : `Faltam ${r.cost - balance} pts`;
    return `
      <div class="reward-card">
        <div class="reward-top">
          <div class="reward-title-wrap">
            <span class="reward-ico" aria-hidden="true">${r.icon}</span>
            <div>
              <strong style="font-size:0.86rem;">${escapeHtml(r.title)}</strong>
              <div><span class="badge ${r.category === 'comunidade' ? 'badge-gps' : 'badge-history'}">${escapeHtml(r.tag)}</span></div>
            </div>
          </div>
          <span class="reward-cost">${r.cost} pts</span>
        </div>
        <p class="reward-desc">${escapeHtml(r.description)}</p>
        <div class="reward-foot">
          <span class="muted-meta">${r.repeatable ? 'Resgate ilimitado com saldo' : 'Item único de perfil'}</span>
          <button type="button" class="btn-redeem" data-redeem-id="${r.id}" ${owned || (signedIn && !canAfford) ? 'disabled' : ''}>${btnText}</button>
        </div>
      </div>`;
  }).join('');

  els.rewardsCatalogList.querySelectorAll('[data-redeem-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!currentAccount) {
        switchPortalTab('auth');
        toast('Crie ou entre na sua conta grátis para resgatar recompensas!');
        return;
      }
      const rewardId = btn.dataset.redeemId;
      let note = '';
      if (rewardId === 'voto_roadmap') {
        note = window.prompt('Qual melhoria você gostaria de priorizar no Onde? UFRPE?') || '';
      }
      const res = await sync.post('/api/rewards/redeem', { rewardId, note });
      if (res.ok) {
        if (res.account) setAccountState(res.account);
        renderProfile();
        toast(`🎉 Resgate concluído! Código: ${res.redemption?.code || 'confirmado'}`);
      } else {
        toast(res.error || 'Não foi possível concluir o resgate.');
      }
    });
  });

  if (redemptions.length === 0) {
    els.myVouchersList.innerHTML = `<div class="empty-state">Nenhum resgate ainda. Colabore relatando o Circular e troque seus pontos aqui!</div>`;
  } else {
    els.myVouchersList.innerHTML = redemptions.map(rd => {
      const dt = new Date(rd.redeemedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      return `
        <div class="voucher-card">
          <div>
            <strong style="font-size:0.82rem;">${rd.icon} ${escapeHtml(rd.title)}</strong>
            <div class="muted-meta">${dt} · ${rd.cost} pts · ${escapeHtml(rd.tag || '')}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="voucher-code">${escapeHtml(rd.code)}</span>
            <button type="button" class="btn-chip" data-copy-voucher="${escapeHtml(rd.code)}" aria-label="Copiar código ${escapeHtml(rd.code)}">📋</button>
          </div>
        </div>`;
    }).join('');

    els.myVouchersList.querySelectorAll('[data-copy-voucher]').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.copyVoucher;
        navigator.clipboard?.writeText(code).then(
          () => toast(`Código ${code} copiado!`),
          () => toast(`Código: ${code}`)
        );
      });
    });
  }
}

// =========================================================================
// Interactive First-Install Guided Tour (6 Accessible Steps + Spotlight)
// =========================================================================
const TOUR_STEPS = [
  {
    selector: null,
    title: '🚌 Bem-vindo ao Onde? — Circular UFRPE!',
    body: 'Agora com as cores oficiais da UFRPE (Azul & Ouro), este app mostra onde está o Circular no Campus Dois Irmãos com ajuda dos próprios estudantes — sem depender de Arduino. Vamos fazer um tour rápido de 30 segundos!'
  },
  {
    selector: '.map-panel',
    title: '🗺️ Rota 100% Interna & Turnos Diurno/Noturno',
    body: 'O mapa segue as vias internas da UFRPE: 10 paradas das 07h às 19h (com Zootecnia e Pesca) e troca automática às 19h para 8 paradas até 22h30. Se o 4G estiver fraco, alterne para ⚡ Linha Rápida!'
  },
  {
    selector: '.hero-card',
    title: '⏱️ Espera de ~10 min, Faixa de ETA e Validação',
    body: 'O marcador fica estático com selo "P" quando o ônibus está esperando na parada (~10 min) e desliza suave nas curvas quando em movimento. Use 👍 Ainda está lá / 💨 Já saiu para manter tudo exato — e consulte o 📊 Padrão histórico quando ninguém relatou ainda.'
  },
  {
    selector: '#actionDock',
    title: '👆 Colabore em 1 Toque (Substitui o "onde?")',
    body: 'Toque em ❓ Onde? para avisar que espera na parada, 👀 Vi o Circular! para marcar onde o ônibus está (incluindo lotação e rampa PCD) ou 📡 Estou nele para compartilhar GPS anônimo com economia automática de bateria.'
  },
  {
    selector: '#btnAccount',
    title: '🎓 Login Opcional, Score e Troca de Pontos',
    body: 'Você não precisa criar conta para usar, mas quem faz login grátis (+20 pts de boas-vindas!) acompanha seu Score e troca os pontos acumulados por selos no ranking e vouchers verificáveis do piloto UFRPE (café, cópias, kit e 10h ACC).'
  },
  {
    selector: '#btnA11y',
    title: '♿ Acessibilidade Completa (WCAG AAA + Libras)',
    body: 'Aqui no topo você ativa Alto Contraste, paleta para daltonismo, Leitura Facilitada, Botões Grandes, leitura em voz alta (Alt+O) e o tradutor oficial em Libras (VLibras Gov.br). Pronto para começar!'
  }
];

function positionTourSpotlight(selector) {
  if (!selector) {
    els.tourSpotlight.classList.add('hidden');
    els.tourOverlay.classList.remove('has-spotlight');
    return;
  }
  const target = document.querySelector(selector);
  if (!target) {
    els.tourSpotlight.classList.add('hidden');
    els.tourOverlay.classList.remove('has-spotlight');
    return;
  }
  target.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  const rect = target.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) {
    els.tourSpotlight.classList.add('hidden');
    els.tourOverlay.classList.remove('has-spotlight');
    return;
  }
  const pad = 6;
  const top = Math.max(4, rect.top - pad);
  const left = Math.max(4, rect.left - pad);
  const width = Math.min(window.innerWidth - left - 4, rect.width + pad * 2);
  const height = Math.min(window.innerHeight - top - 4, rect.height + pad * 2);
  els.tourSpotlight.style.top = `${Math.round(top)}px`;
  els.tourSpotlight.style.left = `${Math.round(left)}px`;
  els.tourSpotlight.style.width = `${Math.round(width)}px`;
  els.tourSpotlight.style.height = `${Math.round(height)}px`;
  els.tourSpotlight.classList.remove('hidden');
  els.tourOverlay.classList.add('has-spotlight');
}

function renderTourStep() {
  const step = TOUR_STEPS[tourStepIdx];
  if (!step) return;
  els.tourStepPill.textContent = `🧭 Passo ${tourStepIdx + 1} de ${TOUR_STEPS.length}`;
  els.tourTitle.textContent = step.title;
  els.tourBody.textContent = step.body;
  els.tourDots.innerHTML = TOUR_STEPS.map((_, i) => `<span class="tour-dot ${i === tourStepIdx ? 'active' : ''}"></span>`).join('');
  els.btnTourPrev.style.visibility = tourStepIdx === 0 ? 'hidden' : 'visible';
  els.btnTourNext.textContent = tourStepIdx === TOUR_STEPS.length - 1 ? 'Começar a usar! ✓' : 'Próximo →';
  positionTourSpotlight(step.selector);
  announceSR(`${step.title}. ${step.body}`, 'polite');
}

function startTour(startAt = 0) {
  tourStepIdx = Math.max(0, Math.min(TOUR_STEPS.length - 1, startAt));
  tourActive = true;
  els.tourOverlay.classList.remove('hidden');
  renderTourStep();
  tourTrap.activate();
}

function closeTour(markDone = true) {
  if (!tourActive && els.tourOverlay.classList.contains('hidden')) return;
  tourActive = false;
  if (markDone) saveTourDone(true);
  els.tourOverlay.classList.add('hidden');
  els.tourOverlay.classList.remove('has-spotlight');
  els.tourSpotlight.classList.add('hidden');
  tourTrap.deactivate();
}

function renderAll() {
  renderHero();
  renderStopsList();
  renderFeed();
  renderProfile();
  renderSchematic();
  updateMap();
}

function setMyStop(stopId) {
  myStopId = stopId;
  selectedModalStop = stopId;
  saveMyStop(stopId);
  els.myStopSelect.value = stopId;
  els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
    const on = b.dataset.stop === stopId;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  renderAll();
}

function switchView(mode) {
  _viewMode = mode;
  els.viewMapBtn.classList.toggle('active', mode === 'map');
  els.viewLineBtn.classList.toggle('active', mode === 'line');
  els.viewMapBtn.setAttribute('aria-selected', String(mode === 'map'));
  els.viewLineBtn.setAttribute('aria-selected', String(mode === 'line'));
  els.leafletMap.classList.toggle('hidden', mode !== 'map');
  els.schematicView.classList.toggle('hidden', mode !== 'line');
  if (mode === 'map' && map) {
    setTimeout(() => map.invalidateSize(), 60);
  }
}

// Voluntary GPS Beacon ("Estou no Circular") with Adaptive Battery Saver + Post-Trip 1-Tap Feedback
function stopBeacon(silent = false) {
  const hadTrip = beaconStartedAt > 0;
  beaconStartedAt = 0;
  if (beaconWatchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(beaconWatchId);
    beaconWatchId = null;
  }
  els.beaconPanel.classList.add('hidden');
  els.btnOnBoard.classList.remove('is-active');
  els.btnOnBoard.setAttribute('aria-pressed', 'false');
  sync.post('/api/beacon/stop', {});
  if (!silent) {
    toast('Transmissão GPS encerrada. Obrigado por ajudar a Rural!');
    if (hadTrip) {
      openPostTripPrompt('Obrigado pela carona no GPS! Como estava o Circular?');
    }
  }
}

function initBatteryMonitor() {
  if (!navigator.getBattery) return;
  navigator.getBattery().then(batt => {
    const refresh = () => {
      batteryLevelPct = Math.round(batt.level * 100);
      batteryLow = !batt.charging && batt.level <= 0.2;
      updateBeaconPowerUI();
    };
    refresh();
    batt.addEventListener('levelchange', refresh);
    batt.addEventListener('chargingchange', refresh);
  }).catch(() => {});
}

function startBeacon() {
  if (!navigator.geolocation) {
    toast('Seu navegador não suporta GPS. Use o avistamento em 1 toque!');
    return;
  }
  if (beaconWatchId != null) {
    stopBeacon();
    return;
  }

  beaconStartedAt = Date.now();
  els.beaconPanel.classList.remove('hidden');
  els.btnOnBoard.classList.add('is-active');
  els.btnOnBoard.setAttribute('aria-pressed', 'true');
  els.beaconMessage.textContent = 'Obtendo permissão de GPS para validar sua posição na rota do Circular…';
  updateBeaconPowerUI();

  const useEco = beaconManualEco || batteryLow;
  beaconWatchId = navigator.geolocation.watchPosition(
    async pos => {
      const now = Date.now();
      const { latitude, longitude, accuracy } = pos.coords;
      lastUserCoords = { lat: latitude, lng: longitude };
      const minIntervalMs = getBeaconIntervalMs();
      if (now - lastBeaconSentAt < minIntervalMs) return;
      lastBeaconSentAt = now;

      const res = await sync.post('/api/beacon', { lat: latitude, lng: longitude, accuracy });
      els.beaconMessage.textContent = res.message || 'Atualizando localização…';
      updateBeaconPowerUI();
      if (res.xpEarned) renderProfile();
      if (res.status === 'paused' || res.status === 'off_route') {
        toast(res.message);
        openPostTripPrompt('Você desceu do Circular? Avalie em 1 toque:');
      }
    },
    err => {
      const msg = err.code === 1
        ? 'Permissão de localização negada. Use "Vi o Circular!" manualmente.'
        : 'Não foi possível ler o GPS agora. Tente perto da janela.';
      els.beaconMessage.textContent = msg;
      toast(msg, 'assertive');
      stopBeacon(true);
    },
    { enableHighAccuracy: !useEco, maximumAge: useEco ? 15000 : 5000, timeout: 15000 }
  );
}

function locateNearestStop() {
  if (!navigator.geolocation) {
    toast('GPS indisponível neste dispositivo.');
    return;
  }
  toast('Buscando a parada da UFRPE mais próxima…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude, longitude } = pos.coords;
      lastUserCoords = { lat: latitude, lng: longitude };
      const proj = projectToRoute(prepared, latitude, longitude);
      setMyStop(proj.nearestStop.id);
      if (map) {
        if (!userMarker) {
          userMarker = window.L.circleMarker([latitude, longitude], {
            radius: 7,
            color: '#ffffff',
            weight: 2,
            fillColor: '#0284c7',
            fillOpacity: 1
          }).addTo(map);
        } else {
          userMarker.setLatLng([latitude, longitude]);
        }
        map.panTo([proj.nearestStop.lat, proj.nearestStop.lng], { animate: !getA11yPrefs().reducedMotion });
      }
      if (proj.nearestStopDist > 1200) {
        toast(`Você está longe do campus (~${(proj.nearestStopDist / 1000).toFixed(1)} km). Parada mais próxima: ${proj.nearestStop.shortName}.`);
      } else {
        toast(`Você está perto de: ${proj.nearestStop.shortName} (${proj.nearestStopDist}m)!`);
      }
    },
    () => toast('Não foi possível acessar sua localização.'),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

// WhatsApp Share Bridge
function shareToWhatsApp() {
  if (!snapshot) return;
  const bus = snapshot.bus;
  const url = window.location.href;
  let text = '';

  if (snapshot.activeAlert) {
    const meta = alertMeta(snapshot.activeAlert.kind);
    text = `${meta.icon} *Circular UFRPE (Dois Irmãos)*\nAviso: *${meta.title}* (${snapshot.activeAlert.stopName})\nAcompanhe ao vivo: ${url}`;
  } else if (bus.source === 'gps' || bus.source === 'sighting') {
    const age = formatAge(bus.ageSec);
    const crowd = bus.crowding ? ` · Lotação: ${crowdAccessibleLabel(bus.crowding)}` : '';
    const ramp = bus.accessibility ? ` · ${rampAccessibilityLabel(bus.accessibility)}` : '';
    text = `🚌 *Circular UFRPE (Dois Irmãos)*\nVisto ${age} perto de *${bus.lastStop.shortName}* → indo para *${bus.nextStop.shortName}*${crowd}${ramp}\nVeja no mapa ao vivo: ${url}`;
  } else {
    const myStop = activeStops.find(s => s.id === myStopId);
    text = `❓ *Onde tá o Circular da UFRPE?*\nEstou aguardando em *${myStop?.shortName || 'Dois Irmãos'}*. Quem vir, marca em 1 toque aqui:\n${url}`;
  }

  const waUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
  window.open(waUrl, '_blank', 'noopener');
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
  toast('Mensagem pronta para o grupo do WhatsApp!');
}

// Report Modal Controls
function openReportModal(mode = 'sighting') {
  selectedModalStop = myStopId;
  els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
    const on = b.dataset.stop === selectedModalStop;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  setModalMode(mode);
  els.reportModal.classList.remove('hidden');
  reportTrap.activate();
}

function closeReportModal() {
  if (els.reportModal.classList.contains('hidden')) return;
  els.reportModal.classList.add('hidden');
  reportTrap.deactivate();
}

function setModalMode(mode) {
  const isSight = mode === 'sighting';
  els.modeSightingBtn.classList.toggle('active', isSight);
  els.modeAlertBtn.classList.toggle('active', !isSight);
  els.modeSightingBtn.setAttribute('aria-selected', String(isSight));
  els.modeAlertBtn.setAttribute('aria-selected', String(!isSight));
  els.sightingForm.classList.toggle('hidden', !isSight);
  els.alertForm.classList.toggle('hidden', isSight);
  els.modalTitle.textContent = isSight ? '👀 Vi o Circular!' : '⚠️ Aviso operacional';
}

// Accessibility Modal Controls
function openA11yModal() {
  syncA11yControlsUI();
  els.a11yModal.classList.remove('hidden');
  els.btnA11y.setAttribute('aria-expanded', 'true');
  a11yTrap.activate();
}

function closeA11yModal() {
  if (els.a11yModal.classList.contains('hidden')) return;
  els.a11yModal.classList.add('hidden');
  els.btnA11y.setAttribute('aria-expanded', 'false');
  a11yTrap.deactivate();
}

function syncServerUrlUI() {
  const saved = loadServerUrl();
  if (els.serverUrlInput) els.serverUrlInput.value = saved;
  if (els.serverUrlStatus) {
    els.serverUrlStatus.textContent = saved
      ? `Conectado a: ${saved}`
      : isAndroidBundledOrigin()
        ? 'Modo offline local no APK (cole a URL do servidor para sincronizar ao vivo)'
        : 'Usando o mesmo servidor do site atual';
  }
}

function openMenuModal() {
  syncServerUrlUI();
  els.menuModal.classList.remove('hidden');
  els.btnMenu.setAttribute('aria-expanded', 'true');
  menuTrap.activate();
}

function closeMenuModal() {
  if (els.menuModal.classList.contains('hidden')) return;
  els.menuModal.classList.add('hidden');
  els.btnMenu.setAttribute('aria-expanded', 'false');
  menuTrap.deactivate();
}

function activateTab(target) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const on = b.dataset.tab === target;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${target}`);
  });
}

function bindTablistArrows(selector, onActivate) {
  const buttons = [...document.querySelectorAll(selector)];
  buttons.forEach((btn, idx) => {
    btn.addEventListener('keydown', ev => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      ev.preventDefault();
      const nextIdx = (idx + (ev.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[nextIdx].focus();
      onActivate(buttons[nextIdx]);
    });
  });
}

function bindEvents() {
  els.modalStopGrid.addEventListener('click', ev => {
    const btn = ev.target.closest('.stop-pick-chip');
    if (!btn) return;
    selectedModalStop = btn.dataset.stop;
    els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  });

  // Shift switcher ('auto' | 'day' | 'night')
  document.querySelectorAll('.shift-pill').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.shift;
      const res = await sync.post('/api/shift', { mode });
      if (res.ok) {
        const msg = mode === 'night'
          ? 'Visualizando Rota Noturna (após 19h · sem Zootecnia e Pesca).'
          : mode === 'day'
            ? 'Visualizando Rota Diurna completa (07h–19h · com Zootecnia e Pesca).'
            : 'Modo automático ativado pelo horário de Recife.';
        toast(msg);
      }
    });
  });

  // Route & Stop Editor events
  els.btnEditRoute.addEventListener('click', () => {
    if (isEditingRoute) closeRouteEditor(false);
    else openRouteEditor();
  });
  els.btnCancelEdit.addEventListener('click', () => closeRouteEditor(false));
  els.btnClearDraft.addEventListener('click', () => {
    draftStops = [];
    renderDraftList();
    renderDraftMapLayers();
    toast('Rascunho limpo! Agora clique no mapa onde o Circular realmente para.');
  });
  els.btnPreviewRoute.addEventListener('click', previewDraftOnRoads);
  els.btnCopyDraft.addEventListener('click', copyDraftJson);
  els.btnSaveRoute.addEventListener('click', saveDraftRoute);

  els.btnTheme.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    toast(next === 'dark' ? 'Tema escuro ativado.' : 'Tema claro ativado.');
  });

  els.btnA11y.addEventListener('click', openA11yModal);
  els.btnCloseA11y.addEventListener('click', closeA11yModal);
  els.a11yModal.addEventListener('click', ev => {
    if (ev.target === els.a11yModal) closeA11yModal();
  });

  // Student Account Portal & Rewards Events
  els.btnAccount.addEventListener('click', () => openAccountModal(currentAccount ? 'score' : 'auth'));
  els.btnCloseAccount.addEventListener('click', closeAccountModal);
  els.accountModal.addEventListener('click', ev => {
    if (ev.target === els.accountModal) closeAccountModal();
  });
  els.btnOlheirosAccount?.addEventListener('click', () => openAccountModal(currentAccount ? 'score' : 'auth'));
  els.btnOlheirosRewards?.addEventListener('click', () => openAccountModal('rewards'));
  els.btnPortalGoRewards?.addEventListener('click', () => switchPortalTab('rewards'));
  els.btnPortalReplayTour?.addEventListener('click', () => {
    closeAccountModal();
    startTour(0);
  });

  document.querySelectorAll('.portal-tab').forEach(btn => {
    btn.addEventListener('click', () => switchPortalTab(btn.dataset.portalTab));
  });
  bindTablistArrows('.portal-tabs .portal-tab', btn => switchPortalTab(btn.dataset.portalTab));

  els.authModeRegisterBtn.addEventListener('click', () => setAuthFormMode('register'));
  els.authModeLoginBtn.addEventListener('click', () => setAuthFormMode('login'));

  els.regEmail.addEventListener('input', () => {
    const email = els.regEmail.value.trim();
    const derived = deriveInstitutionalName(email);
    if (derived) {
      els.regNick.value = derived;
      if (els.regNickHint) {
        els.regNickHint.textContent = `🎓 Nome pareado automaticamente com sua conta @ufrpe.br: "${derived}".`;
      }
    } else if (els.regNickHint) {
      els.regNickHint.textContent = 'Use seu nome real. Nomes esdrúxulos ou de baixo calão são bloqueados.';
    }
  });

  els.registerForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    els.authErrorBox.classList.add('hidden');
    const email = els.regEmail.value.trim();
    const rawNick = els.regNick.value.trim() || deriveInstitutionalName(email);
    const check = validateDisplayName(rawNick, { email });
    if (!check.ok) {
      if (check.suggestedName) els.regNick.value = check.suggestedName;
      showAuthError(check.error);
      return;
    }
    const res = await sync.post('/api/auth/register', {
      nickname: check.value,
      email,
      course: els.regCourse.value.trim(),
      password: els.regPassword.value
    });
    if (res.ok && res.token) {
      saveAuthToken(res.token);
      setAccountState(res.account);
      els.regPassword.value = '';
      renderProfile();
      if (res.needsVerification) {
        switchPortalTab('auth');
        toast(res.verificationEmailSent === false && sync.mode !== 'local'
          ? `🎓 Conta criada (+${res.welcomeBonus || 20} pts)! O envio de e-mail não está configurado neste servidor; peça o código à equipe.`
          : `🎓 Bem-vindo(a), ${res.account.nickname}! +${res.welcomeBonus || 20} pts. Confira seu e-mail para confirmar a conta.`);
      } else {
        switchPortalTab('score');
        toast(`🎓 Bem-vindo(a), ${res.account.nickname}! Você ganhou +${res.welcomeBonus || 20} pts de boas-vindas!`);
      }
    } else {
      if (res.suggestedName) els.regNick.value = res.suggestedName;
      showAuthError(res.error || 'Não foi possível criar sua conta.');
    }
  });

  els.loginForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    els.authErrorBox.classList.add('hidden');
    const res = await sync.post('/api/auth/login', {
      email: els.loginEmail.value.trim(),
      password: els.loginPassword.value
    });
    if (res.ok && res.token) {
      saveAuthToken(res.token);
      setAccountState(res.account);
      els.loginPassword.value = '';
      renderProfile();
      switchPortalTab('score');
      toast(`👋 Olá de volta, ${res.account.nickname}! Saldo: ${res.account.pointsBalance} pts.`);
    } else {
      showAuthError(res.error || 'E-mail ou senha inválidos.');
    }
  });

  els.btnLogout.addEventListener('click', async () => {
    await sync.post('/api/auth/logout', {});
    saveAuthToken('');
    setAccountState(null);
    switchPortalTab('auth');
    toast('Você saiu da conta. Pode continuar usando o mapa normalmente!');
  });

  els.verifyEmailBox?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const code = els.verifyCodeInput.value.replace(/\D/g, '');
    if (code.length !== 6) {
      toast('Digite os 6 dígitos do código.', 'assertive');
      return;
    }
    const res = await sync.post('/api/auth/verify', { code });
    if (res.ok && res.account) {
      els.verifyCodeInput.value = '';
      setAccountState(res.account);
      renderProfile();
      toast('✅ E-mail confirmado! Selo e vouchers liberados.');
    } else {
      toast(res.error || 'Código inválido.', 'assertive');
    }
  });

  els.btnResendCode?.addEventListener('click', async () => {
    const res = await sync.post('/api/auth/resend', {});
    toast(res.ok ? '📧 Novo código enviado para seu e-mail.' : res.error || 'Não foi possível reenviar agora.', res.ok ? undefined : 'assertive');
  });

  els.deleteAccountForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/account/delete', { password: els.deleteAccountPassword.value });
    if (res.ok) {
      els.deleteAccountPassword.value = '';
      els.deleteAccountBox.open = false;
      saveAuthToken('');
      setAccountState(null);
      switchPortalTab('auth');
      toast('Sua conta e os dados ligados a ela foram excluídos.');
    } else {
      toast(res.error || 'Não foi possível excluir a conta.', 'assertive');
    }
  });

  els.adminUnlockForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const key = els.adminKeyInput.value.trim();
    if (!key) return;
    const res = await sync.post('/api/admin/login', { adminKey: key });
    if (res.ok && res.account) {
      if (res.token) saveAuthToken(res.token);
      els.adminKeyInput.value = '';
      setAccountState(res.account);
      renderProfile();
      toast('🛡️ Modo Administrador ativado! Botão "🛡️ Editar paradas" liberado no mapa.');
    } else {
      toast(res.error || 'Chave de administrador inválida.', 'assertive');
    }
  });

  // Quick Menu Modal (☰) & Shift Chip
  els.btnMenu.addEventListener('click', openMenuModal);
  els.btnCloseMenu.addEventListener('click', closeMenuModal);
  els.menuModal.addEventListener('click', ev => {
    if (ev.target === els.menuModal) closeMenuModal();
  });
  els.btnShiftChip?.addEventListener('click', openMenuModal);

  els.serverUrlForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const raw = els.serverUrlInput.value.trim();
    const saved = saveServerUrl(raw);
    if (raw && !saved) {
      toast('Informe uma URL válida começando com https:// ou http://', 'assertive');
      return;
    }
    syncServerUrlUI();
    await sync.reconnect();
    toast(saved ? `Conectando ao servidor: ${saved}` : 'Restaurado para servidor padrão.');
  });

  els.btnClearServerUrl?.addEventListener('click', async () => {
    saveServerUrl('');
    syncServerUrlUI();
    await sync.reconnect();
    toast('Endereço de servidor restaurado para o padrão.');
  });

  // Guided Tour Events
  els.btnTour.addEventListener('click', () => {
    closeMenuModal();
    startTour(0);
  });
  els.btnTourSkip.addEventListener('click', () => {
    closeTour(true);
    toast('Tour pulado. Você pode reabrir pelo menu ☰ → Rever Tour Guiado!');
  });
  els.btnTourPrev.addEventListener('click', () => {
    if (tourStepIdx > 0) {
      tourStepIdx -= 1;
      renderTourStep();
    }
  });
  els.btnTourNext.addEventListener('click', () => {
    if (tourStepIdx < TOUR_STEPS.length - 1) {
      tourStepIdx += 1;
      renderTourStep();
    } else {
      closeTour(true);
      toast('🎉 Tudo pronto! Bom trajeto pela UFRPE!');
    }
  });
  window.addEventListener('resize', () => {
    if (tourActive) positionTourSpotlight(TOUR_STEPS[tourStepIdx]?.selector);
  });

  document.querySelectorAll('.scale-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const scale = Number(btn.dataset.scale);
      updateA11y({ fontScale: scale }, `Tamanho do texto ajustado para ${scale}%.`);
    });
  });

  els.swHighContrast.addEventListener('click', () => {
    const next = !getA11yPrefs().highContrast;
    updateA11y({ highContrast: next }, next ? 'Alto contraste WCAG AAA ativado.' : 'Alto contraste desativado.');
  });

  els.swColorblind.addEventListener('click', () => {
    const next = !getA11yPrefs().colorblindSafe;
    updateA11y({ colorblindSafe: next }, next ? 'Paleta para daltonismo ativada.' : 'Paleta padrão restaurada.');
  });

  els.swEasyRead.addEventListener('click', () => {
    const next = !getA11yPrefs().easyRead;
    updateA11y({ easyRead: next }, next ? 'Leitura facilitada (Atkinson Hyperlegible) ativada.' : 'Fonte padrão restaurada.');
  });

  els.swLargeTargets.addEventListener('click', () => {
    const next = !getA11yPrefs().largeTargets;
    updateA11y({ largeTargets: next }, next ? 'Botões grandes e modo foco ativados.' : 'Tamanho padrão de botões restaurado.');
  });

  els.swReducedMotion.addEventListener('click', () => {
    const next = !getA11yPrefs().reducedMotion;
    updateA11y({ reducedMotion: next }, next ? 'Animações reduzidas ativadas.' : 'Animações padrão ativadas.');
  });

  els.swAutoSpeak.addEventListener('click', () => {
    const next = !getA11yPrefs().autoSpeak;
    updateA11y({ autoSpeak: next }, next ? 'Anúncios automáticos em voz alta ativados.' : 'Anúncios automáticos em voz alta desativados.');
    if (next) speakPortuguese('Anúncios automáticos em voz alta ativados para o Circular da UFRPE.');
  });

  els.swVLibras.addEventListener('click', () => {
    const next = !getA11yPrefs().vlibras;
    updateA11y({ vlibras: next }, next ? 'Tradutor em Libras (VLibras) ativado no canto da tela.' : 'VLibras ocultado.');
  });

  els.btnA11ySpeakNow.addEventListener('click', speakCurrentStatus);
  els.btnSpeakStatus.addEventListener('click', speakCurrentStatus);

  els.btnA11ySwitchLine.addEventListener('click', () => {
    if (isEditingRoute) closeRouteEditor(true);
    switchView('line');
    closeA11yModal();
    toast('Modo Linha Rápida (texto acessível) aberto.');
  });

  els.btnA11yReset.addEventListener('click', () => {
    resetA11yPrefs();
    syncA11yControlsUI();
    toast('Preferências de acessibilidade restauradas para o padrão.');
  });

  // Global keyboard shortcuts (Alt+A, Alt+O, Alt+1, Alt+2)
  document.addEventListener('keydown', ev => {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const key = ev.key.toLowerCase();
    if (key === 'a') {
      ev.preventDefault();
      if (els.a11yModal.classList.contains('hidden')) openA11yModal();
      else closeA11yModal();
    } else if (key === 'o') {
      ev.preventDefault();
      speakCurrentStatus();
    } else if (key === '1') {
      ev.preventDefault();
      els.btnOnde.click();
    } else if (key === '2') {
      ev.preventDefault();
      openReportModal('sighting');
    }
  });

  els.btnDemo.addEventListener('click', async () => {
    const next = !snapshot?.demoActive;
    const res = await sync.post('/api/demo', { enabled: next });
    if (res.ok) {
      closeMenuModal();
      toast(next ? 'Simulação de teste iniciada na rota atual!' : 'Simulação encerrada.');
    }
  });

  els.viewMapBtn.addEventListener('click', () => switchView('map'));
  els.viewLineBtn.addEventListener('click', () => {
    if (isEditingRoute) closeRouteEditor(true);
    switchView('line');
  });
  bindTablistArrows('.map-float-seg .seg-btn', btn => switchView(btn.id === 'viewMapBtn' ? 'map' : 'line'));

  els.btnLocateMe.addEventListener('click', locateNearestStop);
  els.btnRecenter.addEventListener('click', () => {
    switchView('map');
    map?.setView(UFRPE_CAMPUS.center, UFRPE_CAMPUS.defaultZoom, { animate: !getA11yPrefs().reducedMotion });
  });

  els.myStopSelect.addEventListener('change', () => setMyStop(els.myStopSelect.value));

  els.btnOnde.addEventListener('click', async () => {
    const res = await sync.post('/api/onde', { stopId: myStopId });
    if (res.ok) {
      const st = activeStops.find(s => s.id === myStopId);
      toast(`"Onde?" enviado de ${st?.shortName}! Colegas próximos foram alertados.`);
      renderProfile();
    } else {
      toast(res.error || 'Aguarde um instante.');
    }
  });

  els.btnSawBus.addEventListener('click', () => openReportModal('sighting'));
  els.btnOnBoard.addEventListener('click', startBeacon);
  els.btnStopBeacon.addEventListener('click', () => stopBeacon(false));
  els.btnShareWhatsApp.addEventListener('click', shareToWhatsApp);

  els.btnConfirmLatest.addEventListener('click', async () => {
    const sid = els.btnConfirmLatest.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/confirm', { sightingId: sid });
    if (res.ok) {
      toast(`Obrigado! Confirmação aumentou a precisão (+${res.xpEarned || 8} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível confirmar.');
    }
  });

  els.btnDismissLatest.addEventListener('click', async () => {
    const sid = els.btnDismissLatest.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/dismiss', { sightingId: sid });
    if (res.ok) {
      toast(`Valeu! Mapa atualizado: Circular já saiu (+${res.xpEarned || 6} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível atualizar.');
    }
  });

  // Waze contextual proximity / stop prompt actions
  els.btnCloseWazePrompt.addEventListener('click', () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (sid) dismissedWazePrompts.add(sid);
    els.wazePromptCard.classList.add('hidden');
  });

  els.btnWazeYes.addEventListener('click', async () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/confirm', { sightingId: sid });
    if (res.ok) {
      toast(`Confirmado! Precisão aumentada (+${res.xpEarned || 8} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível confirmar.');
    }
  });

  els.btnWazeGone.addEventListener('click', async () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/dismiss', { sightingId: sid });
    if (res.ok) {
      toast(`Atualizado! Avisado que o Circular já saiu (+${res.xpEarned || 6} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível atualizar.');
    }
  });

  // Google Maps 1-tap Post-Trip feedback card actions
  els.postTripCard.querySelectorAll('.pt-crowd-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = postTripCrowd === btn.dataset.ptCrowd ? '' : btn.dataset.ptCrowd;
      postTripCrowd = next;
      els.postTripCard.querySelectorAll('.pt-crowd-chip').forEach(b => {
        const on = b.dataset.ptCrowd === next;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      els.btnSendPostTrip.disabled = !postTripCrowd && !postTripRamp;
    });
  });

  els.postTripCard.querySelectorAll('.pt-ramp-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = postTripRamp === btn.dataset.ptRamp ? '' : btn.dataset.ptRamp;
      postTripRamp = next;
      els.postTripCard.querySelectorAll('.pt-ramp-chip').forEach(b => {
        const on = b.dataset.ptRamp === next;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      els.btnSendPostTrip.disabled = !postTripCrowd && !postTripRamp;
    });
  });

  els.btnSendPostTrip.addEventListener('click', async () => {
    if (!postTripCrowd && !postTripRamp) return;
    const res = await sync.post('/api/feedback', {
      crowding: postTripCrowd || null,
      accessibility: postTripRamp || null
    });
    if (res.ok) {
      closePostTripPrompt();
      toast(`Obrigado! Histórico e status atualizados (+${res.xpEarned || 10} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível enviar o feedback.');
    }
  });

  els.btnSkipPostTrip.addEventListener('click', closePostTripPrompt);
  els.btnClosePostTrip.addEventListener('click', closePostTripPrompt);

  els.btnBeaconEco.addEventListener('click', () => {
    beaconManualEco = !beaconManualEco;
    updateBeaconPowerUI();
    toast(beaconManualEco
      ? 'Modo Economia de Bateria ativado no GPS (envio a cada 25s).'
      : 'GPS adaptativo padrão restaurado.');
  });

  els.btnAlertNormalized.addEventListener('click', async () => {
    const res = await sync.post('/api/alert', { kind: 'normalizou', stopId: myStopId });
    if (res.ok) toast('Aviso atualizado: Circular voltou a rodar!');
  });

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });
  bindTablistArrows('.tabs-bar .tab-btn', btn => activateTab(btn.dataset.tab));

  els.nickForm.addEventListener('submit', ev => {
    ev.preventDefault();
    if (currentAccount) {
      toast('Seu nome está pareado à sua conta cadastrada.');
      return;
    }
    const raw = els.nickInput.value.trim();
    const check = validateDisplayName(raw);
    if (!check.ok) {
      toast(check.error, 'assertive');
      return;
    }
    const p = loadProfile();
    p.nickname = check.value;
    saveProfile(p);
    toast(`Nome salvo: ${p.nickname}`);
    renderProfile();
  });

  els.btnCloseModal.addEventListener('click', closeReportModal);
  els.reportModal.addEventListener('click', ev => {
    if (ev.target === els.reportModal) closeReportModal();
  });
  els.modeSightingBtn.addEventListener('click', () => setModalMode('sighting'));
  els.modeAlertBtn.addEventListener('click', () => setModalMode('alert'));

  document.querySelectorAll('.choice-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedStatus = btn.dataset.status;
      document.querySelectorAll('.choice-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.crowd-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedCrowd = btn.dataset.crowd;
      document.querySelectorAll('.crowd-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.ramp-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedRamp = btn.dataset.ramp;
      document.querySelectorAll('.ramp-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.alert-kind-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedAlertKind = btn.dataset.kind;
      document.querySelectorAll('.alert-kind-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  els.sightingForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/sighting', {
      stopId: selectedModalStop,
      status: selectedStatus,
      crowding: selectedCrowd,
      accessibility: selectedRamp || null,
      note: els.sightingNote.value.trim()
    });
    if (res.ok) {
      els.sightingNote.value = '';
      closeReportModal();
      toast(`Avistamento publicado! (+${res.xpEarned || 15} XP)`);
      renderProfile();
    } else {
      toast(res.error || 'Erro ao enviar.');
    }
  });

  els.alertForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/alert', {
      kind: selectedAlertKind,
      stopId: els.alertStopSelect.value || null,
      note: els.alertNote.value.trim()
    });
    if (res.ok) {
      els.alertNote.value = '';
      closeReportModal();
      toast('Aviso operacional enviado para o campus!', 'assertive');
      renderProfile();
    } else {
      toast(res.error || 'Erro ao enviar aviso.');
    }
  });
}

// Register PWA Service Worker (skip inside Android bundled APK assets origin)
if ('serviceWorker' in navigator && !isAndroidBundledOrigin()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Boot
applyTheme(loadTheme());
applyA11yPrefs(getA11yPrefs());
syncA11yControlsUI();
initBatteryMonitor();
populateSelectors();
initMap();
bindEvents();
renderAccountHeader();
renderProfile();
sync.connect();
refreshAccountState();

// Automatically launch the guided tour once on first installation/visit (right after brand splash clears)
if (!loadTourDone()) {
  setTimeout(() => {
    const anyModalOpen =
      !els.reportModal.classList.contains('hidden') ||
      !els.a11yModal.classList.contains('hidden') ||
      !els.accountModal.classList.contains('hidden');
    if (!anyModalOpen && !loadTourDone()) {
      startTour(0);
    }
  }, 1500);
}

setInterval(() => {
  if (snapshot) {
    snapshot.now = Date.now();
    renderHero();
    renderFeed();
  }
}, 15000);
