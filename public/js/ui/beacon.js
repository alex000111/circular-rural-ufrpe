// Onde? — Circular UFRPE · Voluntary GPS beacon ("Estou nele") and post-trip feedback
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { projectToRoute } from '../../shared/geo-engine.js';
import { getA11yPrefs } from '../a11y.js';
import { sync } from './context.js';
import { els } from './dom.js';
import { toast } from './helpers.js';
import { getBeaconIntervalMs, openPostTripPrompt, renderProfile, updateBeaconPowerUI } from './render.js';
import { S } from './state.js';
import { setMyStop } from './tour.js';
import { keepScreenOn, notifyNative, wakeLockSupported, isAndroidShell } from '../native.js';

const KEEPALIVE_TEXT = isAndroidShell()
  ? 'A tela fica ligada enquanto você transmite e aparece um aviso na barra de notificações. Mantenha o Onde? aberto: se você sair do app, a transmissão pausa.'
  : wakeLockSupported()
    ? 'A tela fica ligada enquanto você transmite. Mantenha esta página aberta: se o celular bloquear ou você trocar de app, a transmissão pausa.'
    : 'Mantenha esta página aberta e a tela ligada: se o celular bloquear ou você trocar de app, a transmissão pausa.';

let hiddenWhileBeaconAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (S.beaconWatchId == null) return;
    if (document.hidden) {
      hiddenWhileBeaconAt = Date.now();
      notifyNative('beacon:paused');
    } else {
      notifyNative('beacon:resumed');
      if (hiddenWhileBeaconAt && Date.now() - hiddenWhileBeaconAt > 15_000) {
        toast('📡 A transmissão ficou pausada enquanto o app estava fechado. Já voltou a enviar!');
      }
      hiddenWhileBeaconAt = 0;
    }
  });
}

// Voluntary GPS Beacon ("Estou no Circular") with Adaptive Battery Saver + Post-Trip 1-Tap Feedback
// Lets the Android notification's "Parar" button stop the broadcast.
if (typeof window !== 'undefined') window.ondeStopBeacon = () => stopBeacon();

export function stopBeacon(silent = false) {
  const hadTrip = S.beaconStartedAt > 0;
  S.beaconStartedAt = 0;
  S.lastBeaconSentAt = 0;
  if (S.beaconWatchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(S.beaconWatchId);
    S.beaconWatchId = null;
  }
  els.beaconPanel.classList.add('hidden');
  keepScreenOn(false);
  notifyNative('beacon:stop');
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

export function initBatteryMonitor() {
  if (!navigator.getBattery) return;
  navigator.getBattery().then(batt => {
    const refresh = () => {
      S.batteryLevelPct = Math.round(batt.level * 100);
      S.batteryLow = !batt.charging && batt.level <= 0.2;
      updateBeaconPowerUI();
    };
    refresh();
    batt.addEventListener('levelchange', refresh);
    batt.addEventListener('chargingchange', refresh);
  }).catch(() => {});
}

function beginBeaconWatch() {
  if (!navigator.geolocation) return;
  if (S.beaconWatchId != null) {
    navigator.geolocation.clearWatch(S.beaconWatchId);
    S.beaconWatchId = null;
  }
  const useEco = S.beaconManualEco || S.batteryLow;
  S.beaconWatchId = navigator.geolocation.watchPosition(
    async pos => {
      const now = Date.now();
      const { latitude, longitude, accuracy } = pos.coords;
      S.lastUserCoords = { lat: latitude, lng: longitude };
      const minIntervalMs = getBeaconIntervalMs();
      if (now - S.lastBeaconSentAt < minIntervalMs) return;
      S.lastBeaconSentAt = now;

      const res = await sync.post('/api/beacon', { lat: latitude, lng: longitude, accuracy });
      els.beaconMessage.textContent = res.message || 'Atualizando localização…';
      updateBeaconPowerUI();
      if (res.xpEarned) renderProfile();
      if (res.status === 'paused' || res.status === 'off_route') {
        stopBeacon(true);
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

export function restartBeaconWatch() {
  if (S.beaconWatchId == null) return;
  beginBeaconWatch();
}

export function startBeacon() {
  if (!navigator.geolocation) {
    toast('Seu navegador não suporta GPS. Use o avistamento em 1 toque!');
    return;
  }
  if (S.beaconWatchId != null) {
    stopBeacon();
    return;
  }

  S.beaconStartedAt = Date.now();
  S.lastBeaconSentAt = 0;
  els.beaconPanel.classList.remove('hidden');
  els.btnOnBoard.classList.add('is-active');
  els.btnOnBoard.setAttribute('aria-pressed', 'true');
  els.beaconMessage.textContent = 'Obtendo permissão de GPS para validar sua posição na rota do Circular…';
  if (els.beaconKeepalive) els.beaconKeepalive.textContent = KEEPALIVE_TEXT;
  keepScreenOn(true);
  notifyNative('beacon:start');
  updateBeaconPowerUI();
  beginBeaconWatch();
}

export function locateNearestStop() {
  if (!navigator.geolocation) {
    toast('GPS indisponível neste dispositivo.');
    return;
  }
  toast('Buscando a parada da UFRPE mais próxima…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude, longitude } = pos.coords;
      S.lastUserCoords = { lat: latitude, lng: longitude };
      const proj = projectToRoute(S.prepared, latitude, longitude);
      setMyStop(proj.nearestStop.id);
      if (S.map) {
        if (!S.userMarker) {
          S.userMarker = window.L.circleMarker([latitude, longitude], {
            radius: 7,
            color: '#ffffff',
            weight: 2,
            fillColor: '#0284c7',
            fillOpacity: 1
          }).addTo(S.map);
        } else {
          S.userMarker.setLatLng([latitude, longitude]);
        }
        S.map.panTo([proj.nearestStop.lat, proj.nearestStop.lng], { animate: !getA11yPrefs().reducedMotion });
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
