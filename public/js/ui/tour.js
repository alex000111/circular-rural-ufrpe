// Onde? — Circular UFRPE · First-run guided tour
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { announceSR } from '../a11y.js';
import { saveMyStop, saveTourDone } from '../sync.js';
import { tourTrap } from './context.js';
import { els } from './dom.js';
import { updateMap } from './map.js';
import { renderFeed, renderHero, renderProfile, renderSchematic, renderStopsList } from './render.js';
import { S } from './state.js';

// =========================================================================
// Interactive First-Install Guided Tour (6 Accessible Steps + Spotlight)
// =========================================================================
export const TOUR_STEPS = [
  {
    selector: null,
    title: '🚌 Bem-vindo ao Onde? — Circular UFRPE!',
    body: 'Agora com as cores oficiais da UFRPE (Azul & Ouro), este app mostra onde está o Circular no Campus Dois Irmãos com ajuda dos próprios estudantes — sem depender de Arduino. Vamos fazer um tour rápido de 30 segundos!'
  },
  {
    selector: '.map-panel',
    title: '🗺️ Rota 100% Interna & Turnos Automáticos',
    body: 'O mapa segue as vias internas da UFRPE: 11 paradas das 07h às 18h, 10 paradas das 18h às 19h (Pesca fecha às 18h) e 9 paradas das 19h às 22h30 (sem Pesca e Zootecnia). Se o 4G estiver fraco, alterne para ⚡ Lista!'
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

export function positionTourSpotlight(selector) {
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

export function renderTourStep() {
  const step = TOUR_STEPS[S.tourStepIdx];
  if (!step) return;
  els.tourStepPill.textContent = `🧭 Passo ${S.tourStepIdx + 1} de ${TOUR_STEPS.length}`;
  els.tourTitle.textContent = step.title;
  els.tourBody.textContent = step.body;
  els.tourDots.innerHTML = TOUR_STEPS.map((_, i) => `<span class="tour-dot ${i === S.tourStepIdx ? 'active' : ''}"></span>`).join('');
  els.btnTourPrev.style.visibility = S.tourStepIdx === 0 ? 'hidden' : 'visible';
  els.btnTourNext.textContent = S.tourStepIdx === TOUR_STEPS.length - 1 ? 'Começar a usar! ✓' : 'Próximo →';
  positionTourSpotlight(step.selector);
  announceSR(`${step.title}. ${step.body}`, 'polite');
}

export function startTour(startAt = 0) {
  S.tourStepIdx = Math.max(0, Math.min(TOUR_STEPS.length - 1, startAt));
  S.tourActive = true;
  els.tourOverlay.classList.remove('hidden');
  renderTourStep();
  tourTrap.activate();
}

export function closeTour(markDone = true) {
  if (!S.tourActive && els.tourOverlay.classList.contains('hidden')) return;
  S.tourActive = false;
  if (markDone) saveTourDone(true);
  els.tourOverlay.classList.add('hidden');
  els.tourOverlay.classList.remove('has-spotlight');
  els.tourSpotlight.classList.add('hidden');
  tourTrap.deactivate();
}

export function renderAll() {
  renderHero();
  renderStopsList();
  renderFeed();
  renderProfile();
  renderSchematic();
  updateMap();
}

export function setMyStop(stopId) {
  S.myStopId = stopId;
  S.selectedModalStop = stopId;
  saveMyStop(stopId);
  els.myStopSelect.value = stopId;
  els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
    const on = b.dataset.stop === stopId;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  renderAll();
}

export function switchView(mode) {
  S._viewMode = mode;
  els.viewMapBtn.classList.toggle('active', mode === 'map');
  els.viewLineBtn.classList.toggle('active', mode === 'line');
  els.viewMapBtn.setAttribute('aria-selected', String(mode === 'map'));
  els.viewLineBtn.setAttribute('aria-selected', String(mode === 'line'));
  els.leafletMap.classList.toggle('hidden', mode !== 'map');
  els.schematicView.classList.toggle('hidden', mode !== 'line');
  els.mapContainer?.classList.toggle('is-list-mode', mode === 'line');
  if (mode === 'map' && S.map) {
    setTimeout(() => S.map.invalidateSize(), 60);
  }
}
