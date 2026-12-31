// Onde? — Circular UFRPE · Leaflet map: route, stops, bus marker and user location
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { forwardLoopDistance, pointAtDistance, stopClosingHour } from '../../shared/geo-engine.js';
import { UFRPE_CAMPUS } from '../../shared/ufrpe-route.js';
import { getA11yPrefs } from '../a11y.js';
import { escapeHtml, getRouteStrokeColor, toast } from './helpers.js';
import { addDraftStop } from './route-editor.js';
import { S } from './state.js';
import { setMyStop, switchView } from './tour.js';

// Initialize Leaflet Map
export function initMap() {
  if (typeof window.L === 'undefined') {
    switchView('line');
    return;
  }

  S.map = window.L.map('leafletMap', {
    center: UFRPE_CAMPUS.center,
    zoom: UFRPE_CAMPUS.defaultZoom,
    zoomControl: true
  });

  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(S.map);

  S.map.on('click', ev => {
    if (!S.isEditingRoute) return;
    addDraftStop(ev.latlng.lat, ev.latlng.lng);
  });

  rebuildOfficialMapLayers();
}

export function rebuildOfficialMapLayers() {
  if (!S.map) return;

  if (S.routeHaloLine) S.map.removeLayer(S.routeHaloLine);
  if (S.routeMainLine) S.map.removeLayer(S.routeMainLine);
  for (const m of S.stopMarkers.values()) S.map.removeLayer(m);
  S.stopMarkers.clear();
  for (const cm of S.closedMarkers) S.map.removeLayer(cm);
  S.closedMarkers = [];

  const stroke = getRouteStrokeColor();
  S.routeHaloLine = window.L.polyline(S.activePolyline, {
    color: stroke,
    weight: 8,
    opacity: S.isEditingRoute ? 0.1 : 0.25
  }).addTo(S.map);

  S.routeMainLine = window.L.polyline(S.activePolyline, {
    color: stroke,
    weight: 4.5,
    opacity: S.isEditingRoute ? 0.25 : 0.94
  }).addTo(S.map);

  if (!S.isEditingRoute) {
    for (const st of S.activeStops) {
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="stop-pin" data-pin="${escapeHtml(st.id)}">${Number(st.order) || 0}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      const m = window.L.marker([st.lat, st.lng], { icon, alt: `Parada ${st.order}: ${st.shortName}` }).addTo(S.map);
      m.bindTooltip(`${Number(st.order) || 0}. ${escapeHtml(st.shortName)}`, { direction: 'top', offset: [0, -10] });
      m.on('click', () => {
        if (S.isEditingRoute) return;
        setMyStop(st.id);
        toast(`Minha parada definida: ${st.shortName}`);
      });
      S.stopMarkers.set(st.id, m);
    }

    // Show closed departments (Pesca after 18h, Zootecnia after 19h) with clear lock marker
    for (const st of S.closedRouteStops) {
      const closeH = stopClosingHour(st) || 19;
      const icon = window.L.divIcon({
        className: '',
        html: `<div class="stop-pin is-closed" title="Fechado após ${closeH}h">🔒</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
      const cm = window.L.marker([st.lat, st.lng], {
        icon,
        alt: `${st.shortName}: fechado após ${closeH}h`
      }).addTo(S.map);
      cm.bindTooltip(`${escapeHtml(st.shortName)} — 🔒 Fechado após ${closeH}h (atendido 07h–${closeH}h)`, { direction: 'top', offset: [0, -10] });
      cm.on('click', () => {
        toast(`${st.shortName} não é atendido após as ${closeH}h (departamento fechado).`);
      });
      S.closedMarkers.push(cm);
    }
  }
}

export function cancelBusGlide() {
  if (S.busGlideRaf != null) {
    cancelAnimationFrame(S.busGlideRaf);
    S.busGlideRaf = null;
  }
}

export function glideBusMarker(targetS, targetLat, targetLng, movementState) {
  if (!S.busMarker) return;
  cancelBusGlide();

  const reduced = getA11yPrefs().reducedMotion;
  if (movementState !== 'moving' || reduced || S.busVisualS == null || targetS == null) {
    S.busVisualS = targetS;
    S.busMarker.setLatLng([targetLat, targetLng]);
    return;
  }

  const fwd = forwardLoopDistance(S.prepared.length, S.busVisualS, targetS);
  if (fwd < 2 || fwd > 500) {
    S.busVisualS = targetS;
    S.busMarker.setLatLng([targetLat, targetLng]);
    return;
  }

  const startS = S.busVisualS;
  const durationMs = 1550;
  const started = performance.now();

  const step = nowTs => {
    if (!S.busMarker) {
      S.busGlideRaf = null;
      return;
    }
    const t = Math.min(1, (nowTs - started) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3); // smooth cubic ease-out along road curve
    const curS = (startS + fwd * eased) % S.prepared.length;
    S.busVisualS = curS;
    const pt = pointAtDistance(S.prepared, curS);
    S.busMarker.setLatLng([pt.lat, pt.lng]);
    if (t < 1) {
      S.busGlideRaf = requestAnimationFrame(step);
    } else {
      S.busVisualS = targetS;
      S.busMarker.setLatLng([targetLat, targetLng]);
      S.busGlideRaf = null;
    }
  };
  S.busGlideRaf = requestAnimationFrame(step);
}

export function updateMap() {
  if (!S.map || !S.snapshot || S.isEditingRoute) return;

  for (const st of S.snapshot.stops) {
    const m = S.stopMarkers.get(st.id);
    if (!m) continue;
    const el = m.getElement()?.querySelector('.stop-pin');
    if (el) {
      el.classList.toggle('is-mine', st.id === S.myStopId);
      el.classList.toggle('has-onde', st.waiting > 0);
    }
    const etaStr = st.etaMin == null ? 'sem sinal' : st.etaMin === 0 ? 'aqui agora!' : `~${st.etaRangeLabel || st.etaMin} min`;
    const waitStr = st.waiting > 0 ? ` · ❓${st.waiting}` : '';
    m.setTooltipContent(`${Number(st.order) || 0}. ${escapeHtml(st.shortName)} (${escapeHtml(etaStr)}${escapeHtml(waitStr)})`);
  }

  const bus = S.snapshot.bus;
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
    const tooltipHtml = escapeHtml(tooltipText);

    if (!S.busMarker) {
      S.busMarker = window.L.marker([bus.lat, bus.lng], {
        zIndexOffset: 900,
        alt: tooltipText,
        icon: window.L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] })
      }).addTo(S.map);
      S.busMarker.bindTooltip(tooltipHtml, { direction: 'top', offset: [0, -18] });
      S.busVisualS = bus.s;
    } else {
      S.busMarker.setIcon(window.L.divIcon({ className: '', html, iconSize: [44, 44], iconAnchor: [22, 22] }));
      S.busMarker.setTooltipContent(tooltipHtml);
      glideBusMarker(bus.s, bus.lat, bus.lng, mState);
    }
  } else if (S.busMarker) {
    cancelBusGlide();
    S.busVisualS = null;
    S.map.removeLayer(S.busMarker);
    S.busMarker = null;
  }
}
