// Circular Rural — UFRPE (Campus Dois Irmãos) PWA Client
// Clean-room interactive UI: Leaflet OpenStreetMap + Interactive Route/Stop Editor + Schematic Mode +
// 1-tap Crowdsourcing + Anti-Spoofing GPS Beacon + WhatsApp Bridge + Full WCAG Accessibility Suite

import { UFRPE_CAMPUS, UFRPE_STOPS, UFRPE_LOOP_POLYLINE } from '../shared/ufrpe-route.js';
import { prepareLoopRoute, projectToRoute, levelForXp } from '../shared/geo-engine.js';
import {
  CircularSyncClient,
  loadProfile,
  saveProfile,
  loadMyStop,
  saveMyStop,
  loadTheme,
  saveTheme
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
let viewMode = 'map'; // 'map' | 'line'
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

// Interactive Route & Stop Editor state
let isEditingRoute = false;
let draftStops = [];
let draftMarkers = [];
let draftLine = null;

// GPS beacon state
let beaconWatchId = null;
let lastBeaconSentAt = 0;

// DOM elements
const $ = id => document.getElementById(id);
const els = {
  connBadge: $('connBadge'),
  connLabel: $('connLabel'),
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
  confidenceBar: $('confidenceBar'),
  confidenceFill: $('confidenceFill'),
  confidenceText: $('confidenceText'),
  btnSpeakStatus: $('btnSpeakStatus'),
  btnConfirmLatest: $('btnConfirmLatest'),
  confirmCount: $('confirmCount'),
  btnShareWhatsApp: $('btnShareWhatsApp'),
  ondeStrip: $('ondeStrip'),
  ondeSummary: $('ondeSummary'),
  beaconPanel: $('beaconPanel'),
  beaconMessage: $('beaconMessage'),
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
  nickInput: $('nickInput'),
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
  toastStack: $('toastStack')
};

const reportTrap = createFocusTrap(els.reportModal, () => closeReportModal());
const a11yTrap = createFocusTrap(els.a11yModal, () => closeA11yModal());

const sync = new CircularSyncClient({
  onSnapshot: snap => {
    const prevSightingId = snapshot?.bus?.latestSighting?.id || null;
    snapshot = snap;
    syncRouteFromSnapshot(snap);
    renderAll();
    maybeAutoSpeak(prevSightingId, snap);
  },
  onConnectionChange: mode => {
    els.connBadge.className = 'pill';
    if (mode === 'live' || mode === 'poll') {
      els.connBadge.classList.add('pill-live');
      els.connLabel.textContent = mode === 'live' ? 'Ao vivo' : 'Conectado';
    } else if (mode === 'local') {
      els.connBadge.classList.add('pill-local');
      els.connLabel.textContent = 'Modo local';
    } else {
      els.connLabel.textContent = 'Conectando…';
    }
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
  if (prefs.highContrast) {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? '#69f0ae' : '#00441b';
  }
  return '#157347';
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
  els.btnTheme.textContent = theme === 'dark' ? '☀️' : '🌙';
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
    const etaStr = st.etaMin == null ? 'sem sinal' : st.etaMin === 0 ? 'aqui agora!' : `~${st.etaMin} min`;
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
    } else {
      busMarker.setLatLng([bus.lat, bus.lng]);
      busMarker.setIcon(window.L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] }));
      busMarker.setTooltipContent(tooltipText);
    }
  } else if (busMarker) {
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
  isEditingRoute = true;
  switchView('map');
  draftStops = allRouteStops.map(s => ({ ...s }));
  els.editorLoopMin.value = String(snapshot?.campus?.typicalLoopMinutes || UFRPE_CAMPUS.typicalLoopMinutes || 25);
  els.btnEditRoute.setAttribute('aria-pressed', 'true');
  els.btnEditRoute.textContent = '✓ Editando';
  els.editMapBanner.classList.remove('hidden');
  els.routeEditorCard.classList.remove('hidden');
  els.leafletMap.classList.add('editing-route');

  rebuildOfficialMapLayers();
  renderDraftList();
  renderDraftMapLayers();
  if (map) setTimeout(() => map.invalidateSize(), 60);
  toast('Modo edição ativado: clique no mapa para marcar ou arraste os pinos.');
}

function closeRouteEditor(silent = false) {
  isEditingRoute = false;
  clearDraftMapLayers();
  els.btnEditRoute.setAttribute('aria-pressed', 'false');
  els.btnEditRoute.textContent = '✏️ Editar paradas';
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
    const etaText = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `~${st.etaMin} min`;
    const waitChip = st.waiting > 0 ? `<span class="badge badge-sight">❓ ${st.waiting}</span>` : '';
    const busChip = st.isBusHere ? `<span class="badge badge-gps">🚌 Agora</span>` : '';
    const aria = `Parada ${st.order}, ${st.shortName}, ${st.etaMin == null ? 'sem estimativa' : st.etaMin === 0 ? 'Circular chegando agora' : `estimativa de ${st.etaMin} minutos`}${st.waiting > 0 ? `, ${st.waiting} aguardando` : ''}`;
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
  const modeNote = sched.mode === 'auto' ? ` · Agora ${snapshot.clock.hhmm}` : ' · Visualização manual';
  els.shiftLabel.textContent = `${sched.label}${modeNote}`;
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
  els.btnDemo.innerHTML = snapshot.demoActive
    ? '⏹ <span class="hide-xs">Parar teste</span>'
    : '▶ <span class="hide-xs">Simular</span>';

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
    if (bus.movementState === 'stopped') {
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
    els.heroSummary.innerHTML = `Ainda sem sinal do Circular nos últimos 35 min. Toque em <strong>"Onde?"</strong> ou <strong>"Vi o Circular!"</strong> para atualizar o campus.`;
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
  els.confidenceFill.style.width = `${pct}%`;
  els.confidenceBar.setAttribute('aria-valuenow', String(pct));
  els.confidenceText.textContent = pct > 0 ? `${pct}% confiança` : bus.confidenceLabel;

  const profile = loadProfile();
  if (bus.latestSighting && bus.latestSighting.deviceId !== profile.deviceId) {
    const already = (bus.latestSighting.confirmations || []).includes(profile.deviceId);
    els.btnConfirmLatest.classList.remove('hidden');
    els.btnConfirmLatest.disabled = already;
    els.confirmCount.textContent = `(${1 + (bus.latestSighting.confirmations || []).length})`;
    els.btnConfirmLatest.dataset.sightingId = bus.latestSighting.id;
  } else {
    els.btnConfirmLatest.classList.add('hidden');
  }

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

function renderStopsList() {
  if (!snapshot) return;
  els.stopsList.innerHTML = snapshot.stops.map(st => {
    const etaStr = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `~${st.etaMin}m`;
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
      const res = await sync.post('/api/sighting', { stopId: sid, status: 'passou' });
      if (res.ok) {
        const st = activeStops.find(x => x.id === sid);
        toast(`Avistamento enviado em ${st?.shortName || sid}! (+${res.xpEarned || 15} XP)`);
        renderProfile();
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
      const canConfirm = s.deviceId !== profile.deviceId && !(s.confirmations || []).includes(profile.deviceId);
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
            ${canConfirm
              ? `<button type="button" class="stop-quick-btn" data-confirm-id="${s.id}">✅ +1 (${confCount})</button>`
              : `<span class="badge badge-gps">✓ ${confCount} ${confCount === 1 ? 'relato' : 'confirmações'}</span>`}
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
    els.nickInput.value = profile.nickname || '';
  }

  if (!snapshot) return;
  const lb = snapshot.leaderboard || [];
  if (lb.length === 0) {
    els.leaderboardList.innerHTML = `<div class="empty-state">Seja o primeiro Olheiro da Rural no ranking hoje!</div>`;
    return;
  }
  els.leaderboardList.innerHTML = lb.map(item => `
    <div class="lb-row">
      <div><strong>#${item.rank}</strong> ${item.level.badge} ${escapeHtml(item.nickname)}</div>
      <div class="xp-pill">${item.xp} XP</div>
    </div>`).join('');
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
  viewMode = mode;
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

// Voluntary GPS Beacon ("Estou no Circular")
function stopBeacon(silent = false) {
  if (beaconWatchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(beaconWatchId);
    beaconWatchId = null;
  }
  els.beaconPanel.classList.add('hidden');
  els.btnOnBoard.classList.remove('is-active');
  els.btnOnBoard.setAttribute('aria-pressed', 'false');
  sync.post('/api/beacon/stop', {});
  if (!silent) toast('Transmissão GPS encerrada. Obrigado por ajudar a Rural!');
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

  els.beaconPanel.classList.remove('hidden');
  els.btnOnBoard.classList.add('is-active');
  els.btnOnBoard.setAttribute('aria-pressed', 'true');
  els.beaconMessage.textContent = 'Obtendo permissão de GPS para validar sua posição na rota do Circular…';

  beaconWatchId = navigator.geolocation.watchPosition(
    async pos => {
      const now = Date.now();
      if (now - lastBeaconSentAt < 6000) return;
      lastBeaconSentAt = now;

      const { latitude, longitude, accuracy } = pos.coords;
      const res = await sync.post('/api/beacon', { lat: latitude, lng: longitude, accuracy });
      els.beaconMessage.textContent = res.message || 'Atualizando localização…';
      if (res.xpEarned) renderProfile();
      if (res.status === 'paused' || res.status === 'off_route') {
        toast(res.message);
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
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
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
      toast(next ? 'Simulação de teste iniciada na rota atual!' : 'Simulação encerrada.');
    }
  });

  els.viewMapBtn.addEventListener('click', () => switchView('map'));
  els.viewLineBtn.addEventListener('click', () => {
    if (isEditingRoute) closeRouteEditor(true);
    switchView('line');
  });
  bindTablistArrows('.map-toolbar .seg-btn', btn => switchView(btn.id === 'viewMapBtn' ? 'map' : 'line'));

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
    const p = loadProfile();
    p.nickname = els.nickInput.value.trim().slice(0, 24) || 'Estudante Rural';
    saveProfile(p);
    toast(`Apelido salvo: ${p.nickname}`);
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

// Register PWA Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Boot
applyTheme(loadTheme());
applyA11yPrefs(getA11yPrefs());
syncA11yControlsUI();
populateSelectors();
initMap();
bindEvents();
renderProfile();
sync.connect();

setInterval(() => {
  if (snapshot) {
    snapshot.now = Date.now();
    renderHero();
    renderFeed();
  }
}, 15000);
