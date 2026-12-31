// Onde? — Circular UFRPE · Admin route & stop editor
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { stopClosingHour } from '../../shared/geo-engine.js';
import { UFRPE_CAMPUS } from '../../shared/ufrpe-route.js';
import { closeMenuModal } from './actions.js';
import { sync } from './context.js';
import { els } from './dom.js';
import { escapeHtml, toast } from './helpers.js';
import { rebuildOfficialMapLayers, updateMap } from './map.js';
import { S } from './state.js';
import { switchView } from './tour.js';

// =========================================================================
// Interactive Map Route & Stop Editor (click to add, drag to move, save!)
// =========================================================================
export function clearDraftMapLayers() {
  for (const m of S.draftMarkers) S.map?.removeLayer(m);
  S.draftMarkers = [];
  if (S.draftLine) {
    S.map?.removeLayer(S.draftLine);
    S.draftLine = null;
  }
}

export function renderDraftMapLayers(customPreviewPolyline = null) {
  if (!S.map || !S.isEditingRoute) return;
  clearDraftMapLayers();

  const poly = customPreviewPolyline || (
    S.draftStops.length >= 2
      ? [...S.draftStops.map(s => [s.lat, s.lng]), [S.draftStops[0].lat, S.draftStops[0].lng]]
      : []
  );

  if (poly.length >= 2) {
    S.draftLine = window.L.polyline(poly, {
      color: '#f59e0b',
      weight: 5,
      opacity: 0.95,
      dashArray: customPreviewPolyline ? null : '8 8'
    }).addTo(S.map);
  }

  S.draftStops.forEach((st, idx) => {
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
    }).addTo(S.map);
    m.bindTooltip(`${idx + 1}. ${escapeHtml(st.shortName)} (arraste para ajustar)`, { direction: 'top', offset: [0, -10] });
    m.on('dragend', () => {
      const pos = m.getLatLng();
      S.draftStops[idx].lat = +pos.lat.toFixed(6);
      S.draftStops[idx].lng = +pos.lng.toFixed(6);
      renderDraftList();
      renderDraftMapLayers();
      toast(`Parada ${idx + 1} (${S.draftStops[idx].shortName}) reposicionada.`);
    });
    S.draftMarkers.push(m);
  });
}

export function renderDraftList() {
  els.editorStopCounter.textContent = `${S.draftStops.length} ${S.draftStops.length === 1 ? 'parada' : 'paradas'}`;
  els.btnSaveRoute.disabled = S.draftStops.length < 2;

  if (S.draftStops.length === 0) {
    els.draftStopsList.innerHTML = `<div class="empty-state">Nenhuma parada marcada ainda.<br/><strong>Clique diretamente no mapa da UFRPE</strong> na ordem em que o Circular passa!</div>`;
    return;
  }

  els.draftStopsList.innerHTML = S.draftStops.map((st, idx) => {
    const closeH = stopClosingHour(st);
    const closeLabel = closeH === 18 ? '🌆18h' : closeH === 19 ? '☀️19h' : '☀️19h';
    const closeTitle = closeH === 18
      ? 'Atendido das 07h às 18h (clique para liberar o dia todo)'
      : closeH === 19
        ? 'Atendido das 07h às 19h (clique para mudar para 18h)'
        : 'Atendido em todos os turnos (clique para fechar às 19h)';
    return `
    <div class="draft-row" data-draft-idx="${idx}">
      <span class="draft-num" aria-hidden="true">${idx + 1}</span>
      <div class="draft-inputs">
        <input type="text" class="draft-name-input" data-draft-name="${idx}" value="${escapeHtml(st.shortName)}" maxlength="42" aria-label="Nome da parada ${idx + 1}" />
        <span class="draft-coords">${st.lat.toFixed(5)}, ${st.lng.toFixed(5)}</span>
      </div>
      <div class="draft-btns">
        <button type="button" class="draft-mini-btn ${closeH ? 'active' : ''}" data-draft-dayonly="${idx}" title="${closeTitle}" aria-pressed="${Boolean(closeH)}">${closeLabel}</button>
        <button type="button" class="draft-mini-btn ${st.longStop ? 'active' : ''}" data-draft-long="${idx}" title="Marcar como parada longa" aria-pressed="${Boolean(st.longStop)}">⏱️</button>
        <button type="button" class="draft-mini-btn" data-draft-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Subir parada ${idx + 1}">↑</button>
        <button type="button" class="draft-mini-btn" data-draft-down="${idx}" ${idx === S.draftStops.length - 1 ? 'disabled' : ''} aria-label="Descer parada ${idx + 1}">↓</button>
        <button type="button" class="draft-mini-btn danger" data-draft-del="${idx}" aria-label="Remover parada ${idx + 1}">🗑️</button>
      </div>
    </div>`;
  }).join('');

  els.draftStopsList.querySelectorAll('[data-draft-name]').forEach(inp => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.draftName);
      S.draftStops[i].shortName = inp.value;
      S.draftStops[i].name = inp.value;
      S.draftMarkers[i]?.setTooltipContent(`${i + 1}. ${escapeHtml(inp.value || `Parada ${i + 1}`)} (arraste para ajustar)`);
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-dayonly]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDayonly);
      const cur = stopClosingHour(S.draftStops[i]);
      if (!cur) {
        S.draftStops[i].dayOnly = true;
        S.draftStops[i].closesAtHour = 19;
      } else if (cur === 19) {
        S.draftStops[i].dayOnly = true;
        S.draftStops[i].closesAtHour = 18;
      } else {
        S.draftStops[i].dayOnly = false;
        delete S.draftStops[i].closesAtHour;
      }
      renderDraftList();
      const next = stopClosingHour(S.draftStops[i]);
      toast(next
        ? `${S.draftStops[i].shortName}: atendido apenas das 07h às ${next}h.`
        : `${S.draftStops[i].shortName}: atendido em todos os turnos.`);
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-long]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftLong);
      S.draftStops[i].longStop = !S.draftStops[i].longStop;
      S.draftStops[i].dwellMin = S.draftStops[i].longStop ? 3.0 : 1.5;
      renderDraftList();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-up]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftUp);
      if (i <= 0) return;
      [S.draftStops[i - 1], S.draftStops[i]] = [S.draftStops[i], S.draftStops[i - 1]];
      renderDraftList();
      renderDraftMapLayers();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-down]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDown);
      if (i >= S.draftStops.length - 1) return;
      [S.draftStops[i], S.draftStops[i + 1]] = [S.draftStops[i + 1], S.draftStops[i]];
      renderDraftList();
      renderDraftMapLayers();
    });
  });

  els.draftStopsList.querySelectorAll('[data-draft-del]').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.draftDel);
      const removed = S.draftStops.splice(i, 1)[0];
      renderDraftList();
      renderDraftMapLayers();
      toast(`Parada "${removed?.shortName || i + 1}" removida do rascunho.`);
    });
  });
}

export function addDraftStop(lat, lng) {
  const num = S.draftStops.length + 1;
  S.draftStops.push({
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
  const lastInput = els.draftStopsList.querySelector(`[data-draft-name="${S.draftStops.length - 1}"]`);
  if (lastInput) {
    lastInput.focus();
    lastInput.select();
  }
  toast(`Parada ${num} adicionada no mapa! Digite o nome ao lado.`);
}

export function openRouteEditor() {
  if (!S.currentAccount?.isAdmin) {
    toast('Acesso restrito: apenas administradores podem editar as paradas oficiais.', 'assertive');
    return;
  }
  S.isEditingRoute = true;
  switchView('map');
  S.draftStops = S.allRouteStops.map(s => ({ ...s }));
  els.editorLoopMin.value = String(S.snapshot?.campus?.typicalLoopMinutes || UFRPE_CAMPUS.typicalLoopMinutes || 25);
  els.btnEditRoute.setAttribute('aria-pressed', 'true');
  if (els.editMenuTitle) els.editMenuTitle.textContent = '✓ Sair da edição de paradas';
  closeMenuModal();
  els.editMapBanner.classList.remove('hidden');
  els.routeEditorCard.classList.remove('hidden');
  els.leafletMap.classList.add('editing-route');

  rebuildOfficialMapLayers();
  renderDraftList();
  renderDraftMapLayers();
  if (S.map) setTimeout(() => S.map.invalidateSize(), 60);
  toast('Modo edição (Admin) ativado: clique no mapa para marcar ou arraste os pinos.');
}

export function closeRouteEditor(silent = false) {
  S.isEditingRoute = false;
  clearDraftMapLayers();
  els.btnEditRoute.setAttribute('aria-pressed', 'false');
  if (els.editMenuTitle) els.editMenuTitle.textContent = 'Editar paradas oficiais (Admin)';
  els.editMapBanner.classList.add('hidden');
  els.routeEditorCard.classList.add('hidden');
  els.leafletMap.classList.remove('editing-route');

  rebuildOfficialMapLayers();
  updateMap();
  if (S.map) setTimeout(() => S.map.invalidateSize(), 60);
  if (!silent) toast('Edição de paradas cancelada.');
}

export async function previewDraftOnRoads() {
  if (S.draftStops.length < 2) {
    toast('Marque pelo menos 2 paradas no mapa para traçar a rota.');
    return;
  }
  els.btnPreviewRoute.disabled = true;
  els.btnPreviewRoute.textContent = '⏳ Calculando…';
  const res = await sync.post('/api/route/preview', { stops: S.draftStops, snapToRoads: true });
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

export async function saveDraftRoute() {
  if (S.draftStops.length < 2) {
    toast('Marque pelo menos 2 paradas antes de salvar.');
    return;
  }
  els.btnSaveRoute.disabled = true;
  els.btnSaveRoute.textContent = '⏳ Salvando e ajustando nas ruas…';
  const loopMin = Number(els.editorLoopMin.value) || 20;
  const res = await sync.post('/api/route', {
    stops: S.draftStops,
    typicalLoopMinutes: loopMin,
    snapToRoads: true
  });
  els.btnSaveRoute.disabled = false;
  els.btnSaveRoute.textContent = '💾 Salvar rota oficial na UFRPE';

  if (res.ok) {
    closeRouteEditor(true);
    const km = ((res.loopDistanceMeters || S.prepared.length) / 1000).toFixed(2).replace('.', ',');
    toast(`✅ Rota salva com ${res.stopsCount || S.draftStops.length} paradas (${km} km)!`);
  } else {
    toast(res.error || 'Erro ao salvar a rota.');
  }
}

export function copyDraftJson() {
  const clean = S.draftStops.map((s, idx) => ({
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
