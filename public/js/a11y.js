// Accessibility Manager for Circular Rural — UFRPE
// Implements WCAG 2.1 AA/AAA visual preferences, Web Speech API (pt-BR), ARIA live announcements,
// modal focus-trapping, and on-demand Brazilian Federal Government VLibras widget.

import { loadA11y, saveA11y, DEFAULT_A11Y } from './sync.js';

let vlibrasLoaded = false;
let currentPrefs = loadA11y();

export function getA11yPrefs() {
  return { ...currentPrefs };
}

export function applyA11yPrefs(nextPrefs) {
  currentPrefs = { ...DEFAULT_A11Y, ...nextPrefs };
  saveA11y(currentPrefs);

  const root = document.documentElement;
  root.style.fontSize = `${currentPrefs.fontScale || 100}%`;
  root.setAttribute('data-contrast', currentPrefs.highContrast ? 'high' : 'normal');
  root.setAttribute('data-colorblind', currentPrefs.colorblindSafe ? 'true' : 'false');
  root.setAttribute('data-easy-read', currentPrefs.easyRead ? 'true' : 'false');
  root.setAttribute('data-reduced-motion', currentPrefs.reducedMotion ? 'true' : 'false');
  root.setAttribute('data-large-targets', currentPrefs.largeTargets ? 'true' : 'false');

  toggleVLibras(Boolean(currentPrefs.vlibras));
  return currentPrefs;
}

export function countActiveA11y(prefs = currentPrefs) {
  let count = 0;
  if (prefs.fontScale && prefs.fontScale !== 100) count++;
  if (prefs.highContrast) count++;
  if (prefs.colorblindSafe) count++;
  if (prefs.easyRead) count++;
  if (prefs.reducedMotion) count++;
  if (prefs.largeTargets) count++;
  if (prefs.autoSpeak) count++;
  if (prefs.vlibras) count++;
  return count;
}

export function resetA11yPrefs() {
  return applyA11yPrefs({ ...DEFAULT_A11Y });
}

/**
 * Announces status updates cleanly to screen readers (NVDA, TalkBack, VoiceOver).
 */
export function announceSR(message, priority = 'polite') {
  const id = priority === 'assertive' ? 'srLiveAssertive' : 'srLivePolite';
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = '';
  // Force screen reader re-announcement even for repeated phrases
  setTimeout(() => {
    el.textContent = message;
  }, 40);
}

/**
 * Web Speech API (pt-BR) reader for low-vision / blind / hands-free students.
 */
export function supportsSpeech() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function stopSpeaking() {
  if (supportsSpeech()) {
    window.speechSynthesis.cancel();
  }
}

export function speakPortuguese(text, { interrupt = true } = {}) {
  if (!supportsSpeech()) return false;
  if (interrupt) window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'pt-BR';
  utterance.rate = currentPrefs.easyRead ? 0.92 : 1.02;
  utterance.pitch = 1.0;

  const voices = window.speechSynthesis.getVoices?.() || [];
  const ptVoice = voices.find(v => /pt[-_]BR/i.test(v.lang)) || voices.find(v => /^pt/i.test(v.lang));
  if (ptVoice) utterance.voice = ptVoice;

  window.speechSynthesis.speak(utterance);
  return true;
}

export function rampAccessibilityLabel(code) {
  if (code === 'rampa_ok') return '♿ Rampa/Elevador OK';
  if (code === 'rampa_indisponivel') return '⚠️ Rampa indisponível';
  return '';
}

export function crowdAccessibleLabel(code) {
  if (code === 'tranquilo') return '● Tranquilo';
  if (code === 'enchendo') return '▲ Enchendo';
  if (code === 'lotado') return '■ Lotado';
  return '';
}

/**
 * Builds a clear, natural Brazilian Portuguese spoken report of the live Circular bus state.
 */
export function buildSpokenStatus(snapshot, myStopId) {
  if (!snapshot) return 'Carregando informações do Circular da UFRPE.';

  const parts = [];
  const bus = snapshot.bus;
  const myStop = snapshot.stops.find(s => s.id === myStopId) || snapshot.stops[0];

  if (snapshot.schedule?.shift === 'night') {
    const closedNames = (snapshot.schedule.closedStops || []).map(s => s.shortName).join(' e ');
    parts.push(
      closedNames
        ? `Rota noturna ativa após 19 horas: ${closedNames} fechados.`
        : 'Rota noturna ativa após 19 horas.'
    );
  } else if (snapshot.schedule?.shift === 'evening') {
    const closedNames = (snapshot.schedule.closedStops || []).map(s => s.shortName).join(' e ');
    parts.push(
      closedNames
        ? `Rota de transição entre 18 e 19 horas: ${closedNames} fechado a partir das 18 horas; Zootecnia segue ativa até 19 horas.`
        : 'Rota de transição entre 18 e 19 horas.'
    );
  }

  if (snapshot.activeAlert) {
    const mapKind = {
      quebrou: 'Atenção: aviso de ônibus quebrado',
      bloqueio: 'Atenção: via bloqueada no campus',
      sem_circular: 'Atenção: relato de campus sem circular rodando'
    };
    parts.push(`${mapKind[snapshot.activeAlert.kind] || 'Aviso operacional'} perto de ${snapshot.activeAlert.stopName}.`);
  }

  if (bus.source === 'gps') {
    parts.push(
      bus.movementState === 'stopped'
        ? `Circular ao vivo via GPS parado em ${bus.lastStop.shortName}, com espera média de 10 minutos.`
        : `Circular ao vivo via GPS em movimento perto de ${bus.lastStop.shortName}, seguindo para ${bus.nextStop.shortName}.`
    );
  } else if (bus.source === 'sighting') {
    const min = bus.ageSec < 45 ? 'agora mesmo' : `há ${Math.max(1, Math.round(bus.ageSec / 60))} minutos`;
    parts.push(
      bus.departedByPeers
        ? `Estudantes avisaram que o Circular já saiu de ${bus.lastStop.shortName}, seguindo para ${bus.nextStop.shortName}.`
        : bus.movementState === 'stopped'
          ? `Circular parado em ${bus.lastStop.shortName} ${min}, com espera média de 10 minutos na parada.`
          : `Circular avistado em deslocamento ${min} em ${bus.lastStop.shortName}, sentido ${bus.nextStop.shortName}.`
    );
  } else if (bus.source === 'demo') {
    parts.push(
      bus.movementState === 'stopped'
        ? `Modo simulação: ônibus parado em ${bus.lastStop.shortName}, simulando espera de 10 minutos.`
        : `Modo simulação: ônibus em movimento saindo de ${bus.lastStop.shortName}, seguindo para ${bus.nextStop.shortName}.`
    );
  } else {
    parts.push('Ainda não há relato recente do Circular da UFRPE nos últimos minutos.');
    if (snapshot.historical?.summary) {
      parts.push(snapshot.historical.summary);
    }
  }

  if (myStop && myStop.etaMin != null) {
    if (myStop.etaMin === 0) {
      parts.push(`O Circular está chegando agora na sua parada, ${myStop.shortName}.`);
    } else if (myStop.etaMinLow != null && myStop.etaMinHigh > myStop.etaMinLow) {
      parts.push(`Estimativa entre ${myStop.etaMinLow} e ${myStop.etaMinHigh} minutos até sua parada, ${myStop.shortName}.`);
    } else {
      parts.push(`Estimativa de ${myStop.etaMin} ${myStop.etaMin === 1 ? 'minuto' : 'minutos'} até sua parada, ${myStop.shortName}.`);
    }
  }

  if (bus.crowding) {
    const crowdWords = { tranquilo: 'tranquila', enchendo: 'enchendo', lotado: 'lotada' };
    parts.push(`Lotação ${crowdWords[bus.crowding] || bus.crowding}.`);
  }

  if (bus.accessibility === 'rampa_ok') {
    parts.push('Rampa e elevador de acessibilidade funcionando.');
  } else if (bus.accessibility === 'rampa_indisponivel') {
    parts.push('Atenção: relato de rampa ou elevador indisponível neste veículo.');
  }

  if (snapshot.onde.totalWaiting > 0) {
    const n = snapshot.onde.totalWaiting;
    parts.push(`${n} ${n === 1 ? 'estudante perguntando onde' : 'estudantes perguntando onde'} agora.`);
  }

  return parts.join(' ');
}

/**
 * Loads or hides the official Brazilian Government VLibras widget on demand.
 */
export function toggleVLibras(enabled) {
  const host = document.getElementById('vlibrasHost');
  if (!host) return;
  if (!enabled) {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  if (vlibrasLoaded) return;
  vlibrasLoaded = true;

  const script = document.createElement('script');
  script.src = 'https://vlibras.gov.br/app/vlibras-plugin.js';
  script.async = true;
  script.onload = () => {
    try {
      if (window.VLibras?.Widget) {
        new window.VLibras.Widget('https://vlibras.gov.br/app');
      }
    } catch { /* ignore if blocked offline */ }
  };
  document.body.appendChild(script);
}

let openModalDepth = 0;

function setBackgroundInert(isInert) {
  const shell = document.querySelector('.app-shell');
  if (!shell) return;
  if ('inert' in shell) shell.inert = isInert;
  if (isInert) shell.setAttribute('aria-hidden', 'true');
  else shell.removeAttribute('aria-hidden');
}

/**
 * Accessible Focus Trap for dialogs/bottom sheets (Tab/Shift+Tab cycling + Escape + inert background + focus restore).
 */
export function createFocusTrap(modalEl, onClose) {
  let previousFocus = null;
  let active = false;
  const focusableSelector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function getFocusable() {
    return [...modalEl.querySelectorAll(focusableSelector)].filter(
      el => el.offsetParent !== null && !el.closest('.hidden')
    );
  }

  function onKeyDown(ev) {
    if (modalEl.classList.contains('hidden')) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      onClose();
      return;
    }
    if (ev.key !== 'Tab') return;
    const list = getFocusable();
    if (list.length === 0) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  }

  document.addEventListener('keydown', onKeyDown);

  return {
    activate() {
      if (!active) {
        active = true;
        openModalDepth += 1;
        setBackgroundInert(true);
      }
      previousFocus = document.activeElement;
      requestAnimationFrame(() => {
        const list = getFocusable();
        if (list[0]) list[0].focus();
      });
    },
    deactivate() {
      if (active) {
        active = false;
        openModalDepth = Math.max(0, openModalDepth - 1);
        if (openModalDepth === 0) setBackgroundInert(false);
      }
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
      previousFocus = null;
    }
  };
}
