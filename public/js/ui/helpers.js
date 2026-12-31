// Onde? — Circular UFRPE · Small helpers, route sync, theme, accessibility sync and stop selectors
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { prepareLoopRoute, publicIdFor } from '../../shared/geo-engine.js';
import { announceSR, applyA11yPrefs, buildSpokenStatus, countActiveA11y, getA11yPrefs, speakPortuguese, supportsSpeech } from '../a11y.js';
import { loadProfile, saveMyStop, saveTheme } from '../sync.js';
import { els } from './dom.js';
import { rebuildOfficialMapLayers } from './map.js';
import { S } from './state.js';

// Helpers
export function toast(message, opts = {}) {
  const priority = typeof opts === 'string' ? opts : (opts.priority || 'polite');
  const announce = typeof opts === 'object' && opts.announce === false ? false : true;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  els.toastStack.appendChild(el);
  if (announce) announceSR(message, priority);
  setTimeout(() => el.remove(), 3800);
}

export function formatAge(sec) {
  if (sec == null) return '';
  if (sec < 45) return 'agora mesmo';
  const min = Math.round(sec / 60);
  return min === 1 ? 'há 1 min' : `há ${min} min`;
}

export function alertMeta(kind) {
  switch (kind) {
    case 'quebrou': return { icon: '🔧', title: 'Circular quebrou / parado' };
    case 'bloqueio': return { icon: '🚗', title: 'Via obstruída no campus' };
    case 'sem_circular': return { icon: '⛔', title: 'Sem circular rodando' };
    default: return { icon: '✅', title: 'Operação normalizada' };
  }
}

// Reports in public snapshots carry only pseudonymous IDs (never the private device ID).
export const publicIdCache = new Map();
export function myPublicId(profile = loadProfile()) {
  const id = profile?.deviceId || '';
  if (!publicIdCache.has(id)) publicIdCache.set(id, publicIdFor(id));
  return publicIdCache.get(id);
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getRouteStrokeColor() {
  const prefs = getA11yPrefs();
  if (prefs.colorblindSafe) return '#0072b2';
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (prefs.highContrast) {
    return isDark ? '#90c2ff' : '#0d1b36';
  }
  return isDark ? '#3b82f6' : '#1b2d4f';
}

export function refreshMapColors() {
  const color = getRouteStrokeColor();
  S.routeHaloLine?.setStyle({ color });
  S.routeMainLine?.setStyle({ color });
}

// Keep active stops & polyline synchronized when route is updated live
export function computeRouteSignature(stops, poly, closed, shift) {
  const stSig = (stops || []).map(s => `${s.id}:${s.shortName}:${s.lat}:${s.lng}:${s.longStop}:${s.dayOnly}:${s.closesAtHour || ''}`).join('|');
  const clSig = (closed || []).map(s => s.id).join(',');
  const pLen = poly?.length || 0;
  return `${shift || 'day'}@${stSig}#${pLen}#${clSig}`;
}

export function syncRouteFromSnapshot(snap) {
  if (!snap?.stops?.length) return;
  const poly = snap.route?.polyline?.length >= 2 ? snap.route.polyline : S.activePolyline;
  const closed = snap.schedule?.closedStops || [];
  const shift = snap.schedule?.shift || 'day';
  const sig = computeRouteSignature(snap.stops, poly, closed, shift);
  if (snap.allStops?.length) {
    S.allRouteStops = snap.allStops.map(s => ({ ...s }));
  }
  if (sig === S.activeRouteSignature) return;

  S.activeRouteSignature = sig;
  S.closedRouteStops = closed.map(s => ({ ...s }));
  S.activeStops = snap.stops.map(s => ({
    id: s.id,
    order: s.order,
    shortName: s.shortName,
    name: s.name || s.shortName,
    sector: s.sector || 'Campus Dois Irmãos · UFRPE',
    lat: s.lat,
    lng: s.lng,
    dwellMin: s.dwellMin || (s.longStop ? 2.5 : 1.3),
    longStop: Boolean(s.longStop),
    dayOnly: Boolean(s.dayOnly),
    ...(s.closesAtHour != null ? { closesAtHour: Number(s.closesAtHour) } : {})
  }));
  S.activePolyline = poly.map(p => [...p]);
  S.prepared = prepareLoopRoute(S.activePolyline, S.activeStops);

  if (!S.activeStops.some(s => s.id === S.myStopId)) {
    S.myStopId = S.activeStops[0].id;
    saveMyStop(S.myStopId);
  }
  if (!S.activeStops.some(s => s.id === S.selectedModalStop)) {
    S.selectedModalStop = S.myStopId;
  }

  populateSelectors();
  rebuildOfficialMapLayers();
}

// Theme
export function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  if (els.themeMenuIcon) els.themeMenuIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
  if (els.themeMenuTitle) els.themeMenuTitle.textContent = theme === 'dark' ? 'Mudar para tema Claro' : 'Mudar para tema Escuro';
  els.btnTheme.setAttribute('aria-pressed', String(theme === 'dark'));
  saveTheme(theme);
  refreshMapColors();
}

// Accessibility Drawer UI Sync
export function syncA11yControlsUI() {
  const prefs = getA11yPrefs();
  const activeCount = countActiveA11y(prefs);
  els.a11yCountBadge.textContent = String(activeCount);
  els.a11yCountBadge.setAttribute(
    'aria-label',
    `${activeCount} ${activeCount === 1 ? 'opção de acessibilidade ativa' : 'opções de acessibilidade ativas'}`
  );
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

export function updateA11y(partial, feedbackMsg) {
  const next = applyA11yPrefs({ ...getA11yPrefs(), ...partial });
  syncA11yControlsUI();
  if (feedbackMsg) toast(feedbackMsg);
  return next;
}

export function maybeAutoSpeak(prevSightingId, snap) {
  const prefs = getA11yPrefs();
  if (!prefs.autoSpeak || !supportsSpeech()) return;

  const newSightingId = snap?.bus?.latestSighting?.id || null;
  if (newSightingId && newSightingId !== prevSightingId && newSightingId !== S.lastAnnouncedSightingId) {
    S.lastAnnouncedSightingId = newSightingId;
    speakPortuguese(buildSpokenStatus(snap, S.myStopId), { interrupt: true });
    return;
  }

  const myStop = snap.stops?.find(s => s.id === S.myStopId);
  const now = Date.now();
  if (myStop && myStop.etaMin != null && myStop.etaMin <= 3 && now - S.lastApproachingAnnouncedAt > 90_000) {
    S.lastApproachingAnnouncedAt = now;
    const msg = myStop.etaMin === 0
      ? `Atenção: o Circular da UFRPE está chegando agora em ${myStop.shortName}.`
      : `Atenção: o Circular está a cerca de ${myStop.etaMin} minutos da sua parada, ${myStop.shortName}.`;
    speakPortuguese(msg, { interrupt: false });
  }
}

export function speakCurrentStatus() {
  const text = buildSpokenStatus(S.snapshot, S.myStopId);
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
export function populateSelectors() {
  els.stopsTabCount.textContent = String(S.activeStops.length);
  const km = (S.prepared.length / 1000).toFixed(1).replace('.', ',');
  els.legendRouteDist.textContent = `Rota Circular (${km} km)`;

  els.myStopSelect.innerHTML = S.activeStops.map(
    st => `<option value="${escapeHtml(st.id)}">${st.order}. ${escapeHtml(st.shortName)}</option>`
  ).join('');
  els.myStopSelect.value = S.myStopId;

  els.alertStopSelect.innerHTML =
    `<option value="">Todo o campus (Dois Irmãos)</option>` +
    S.activeStops.map(st => `<option value="${escapeHtml(st.id)}">${st.order}. ${escapeHtml(st.shortName)}</option>`).join('');

  els.modalStopGrid.innerHTML = S.activeStops.map(
    st => `<button type="button" class="stop-pick-chip ${st.id === S.selectedModalStop ? 'active' : ''}" data-stop="${escapeHtml(st.id)}" aria-pressed="${st.id === S.selectedModalStop}">${st.order}. ${escapeHtml(st.shortName)}</button>`
  ).join('');
}
