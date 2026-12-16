// Onde? — Circular UFRPE · WhatsApp share, report modal and accessibility modal controls
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { crowdAccessibleLabel, rampAccessibilityLabel } from '../a11y.js';
import { isAndroidBundledOrigin, loadServerUrl } from '../sync.js';
import { a11yTrap, menuTrap, reportTrap } from './context.js';
import { els } from './dom.js';
import { alertMeta, formatAge, syncA11yControlsUI, toast } from './helpers.js';
import { S } from './state.js';

// WhatsApp Share Bridge
export function shareToWhatsApp() {
  if (!S.snapshot) return;
  const bus = S.snapshot.bus;
  const url = window.location.href;
  let text = '';

  if (S.snapshot.activeAlert) {
    const meta = alertMeta(S.snapshot.activeAlert.kind);
    text = `${meta.icon} *Circular UFRPE (Dois Irmãos)*\nAviso: *${meta.title}* (${S.snapshot.activeAlert.stopName})\nAcompanhe ao vivo: ${url}`;
  } else if (bus.source === 'gps' || bus.source === 'sighting') {
    const age = formatAge(bus.ageSec);
    const crowd = bus.crowding ? ` · Lotação: ${crowdAccessibleLabel(bus.crowding)}` : '';
    const ramp = bus.accessibility ? ` · ${rampAccessibilityLabel(bus.accessibility)}` : '';
    text = `🚌 *Circular UFRPE (Dois Irmãos)*\nVisto ${age} perto de *${bus.lastStop.shortName}* → indo para *${bus.nextStop.shortName}*${crowd}${ramp}\nVeja no mapa ao vivo: ${url}`;
  } else {
    const myStop = S.activeStops.find(s => s.id === S.myStopId);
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
export function openReportModal(mode = 'sighting') {
  S.selectedModalStop = S.myStopId;
  els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
    const on = b.dataset.stop === S.selectedModalStop;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  setModalMode(mode);
  els.reportModal.classList.remove('hidden');
  reportTrap.activate();
}

export function closeReportModal() {
  if (els.reportModal.classList.contains('hidden')) return;
  els.reportModal.classList.add('hidden');
  reportTrap.deactivate();
}

export function setModalMode(mode) {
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
export function openA11yModal() {
  syncA11yControlsUI();
  els.a11yModal.classList.remove('hidden');
  els.btnA11y.setAttribute('aria-expanded', 'true');
  a11yTrap.activate();
}

export function closeA11yModal() {
  if (els.a11yModal.classList.contains('hidden')) return;
  els.a11yModal.classList.add('hidden');
  els.btnA11y.setAttribute('aria-expanded', 'false');
  a11yTrap.deactivate();
}

export function syncServerUrlUI() {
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

export function openMenuModal() {
  syncServerUrlUI();
  els.menuModal.classList.remove('hidden');
  els.btnMenu.setAttribute('aria-expanded', 'true');
  menuTrap.activate();
}

export function closeMenuModal() {
  if (els.menuModal.classList.contains('hidden')) return;
  els.menuModal.classList.add('hidden');
  els.btnMenu.setAttribute('aria-expanded', 'false');
  menuTrap.deactivate();
}

export function activateTab(target) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    const on = b.dataset.tab === target;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${target}`);
  });
}

export function bindTablistArrows(selector, onActivate) {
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
