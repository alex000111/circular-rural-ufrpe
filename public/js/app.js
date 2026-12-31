// Circular Rural — UFRPE (Campus Dois Irmãos) PWA Client
// Clean-room interactive UI: Leaflet OpenStreetMap + Interactive Route/Stop Editor + Schematic Mode +
// 1-tap Crowdsourcing + Anti-Spoofing GPS Beacon + WhatsApp Bridge + Full WCAG Accessibility Suite
//
// Entry point. The UI lives in ./ui/*.js (one module per feature); this file only fixes the module
// evaluation order and boots the app.

import './ui/state.js';
import './ui/dom.js';
import './ui/context.js';
import './ui/helpers.js';
import './ui/map.js';
import './ui/route-editor.js';
import './ui/render.js';
import './ui/account.js';
import './ui/tour.js';
import './ui/beacon.js';
import './ui/actions.js';
import './ui/events.js';
import { applyA11yPrefs, getA11yPrefs } from './a11y.js';
import { isAndroidBundledOrigin, loadTheme, loadTourDone } from './sync.js';
import { refreshAccountState, renderAccountHeader } from './ui/account.js';
import { initBatteryMonitor } from './ui/beacon.js';
import { sync } from './ui/context.js';
import { els } from './ui/dom.js';
import { bindEvents } from './ui/events.js';
import { applyTheme, populateSelectors, syncA11yControlsUI } from './ui/helpers.js';
import { initMap } from './ui/map.js';
import { renderFeed, renderHero, renderProfile } from './ui/render.js';
import { S } from './ui/state.js';
import { startTour } from './ui/tour.js';

// Register PWA Service Worker (skip inside Android bundled APK assets origin)
if ('serviceWorker' in navigator && !isAndroidBundledOrigin()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

import { initInstallGuide } from './ui/install.js';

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
initInstallGuide({
  isBusy: () =>
    S.tourActive ||
    !els.reportModal.classList.contains('hidden') ||
    !els.a11yModal.classList.contains('hidden') ||
    !els.accountModal.classList.contains('hidden') ||
    !els.menuModal.classList.contains('hidden')
});

// Automatically launch the guided tour once on first installation/visit (right after brand splash clears)
if (!loadTourDone()) {
  setTimeout(() => {
    const anyModalOpen =
      !els.reportModal.classList.contains('hidden') ||
      !els.a11yModal.classList.contains('hidden') ||
      !els.accountModal.classList.contains('hidden') ||
      !els.menuModal.classList.contains('hidden');
    if (!anyModalOpen && !loadTourDone()) {
      startTour(0);
    }
  }, 1500);
}

setInterval(() => {
  if (S.snapshot) {
    S.snapshot.now = Date.now();
    renderHero();
    renderFeed();
  }
}, 15000);
