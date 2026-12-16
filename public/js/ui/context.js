// Onde? — Circular UFRPE · Focus traps and the realtime sync client
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { createFocusTrap } from '../a11y.js';
import { CircularSyncClient } from '../sync.js';
import { closeAccountModal, renderAccountHeader, setAccountState } from './account.js';
import { closeA11yModal, closeMenuModal, closeReportModal } from './actions.js';
import { els } from './dom.js';
import { maybeAutoSpeak, syncRouteFromSnapshot } from './helpers.js';
import { S } from './state.js';
import { closeTour, renderAll } from './tour.js';

export const reportTrap = createFocusTrap(els.reportModal, () => closeReportModal());
export const a11yTrap = createFocusTrap(els.a11yModal, () => closeA11yModal());
export const accountTrap = createFocusTrap(els.accountModal, () => closeAccountModal());
export const menuTrap = createFocusTrap(els.menuModal, () => closeMenuModal());
export const tourTrap = createFocusTrap(els.tourOverlay, () => closeTour(true));

export const sync = new CircularSyncClient({
  onSnapshot: snap => {
    const prevSightingId = S.snapshot?.bus?.latestSighting?.id || null;
    S.snapshot = snap;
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
