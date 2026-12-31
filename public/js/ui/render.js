// Onde? — Circular UFRPE · Rendering of status card, stops, feed, leaderboard and prompts
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { haversineMetres, levelForXp, stopClosingHour } from '../../shared/geo-engine.js';
import { crowdAccessibleLabel, getA11yPrefs, rampAccessibilityLabel } from '../a11y.js';
import { loadProfile } from '../sync.js';
import { renderAccountPortal } from './account.js';
import { sync } from './context.js';
import { els } from './dom.js';
import { alertMeta, escapeHtml, formatAge, myPublicId, toast } from './helpers.js';
import { S, dismissedWazePrompts } from './state.js';
import { setMyStop } from './tour.js';

// Skip redundant innerHTML updates (preserving keyboard/screen-reader focus across 8–15 s polls)
// and restore focus to the matching interactive element when content actually changes.
const FOCUS_ATTRS = ['data-sch-stop', 'data-select-stop', 'data-quick-saw', 'data-confirm-id', 'data-dismiss-id'];
function updateHtmlPreservingFocus(container, html) {
  if (!container || container.dataset.lastHtml === html) return false;
  let focusKey = null;
  const active = document.activeElement;
  if (active && container.contains(active)) {
    for (const attr of FOCUS_ATTRS) {
      const val = active.getAttribute(attr);
      if (val != null) {
        focusKey = { attr, val };
        break;
      }
    }
  }
  container.innerHTML = html;
  container.dataset.lastHtml = html;
  if (focusKey) {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(focusKey.val) : focusKey.val.replace(/"/g, '\\"');
    const match = container.querySelector(`[${focusKey.attr}="${escaped}"]`);
    if (match) match.focus({ preventScroll: true });
  }
  return true;
}

// =========================================================================
// Rendering Views
// =========================================================================
export function renderSchematic() {
  if (!S.snapshot) return;
  const rows = S.snapshot.stops.map(st => {
    const etaText = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `${st.etaRangeLabel || '~' + st.etaMin} min`;
    const waitChip = st.waiting > 0 ? `<span class="badge badge-sight">❓ ${st.waiting}</span>` : '';
    const busChip = st.isBusHere ? `<span class="badge badge-gps">🚌 Agora</span>` : '';
    const aria = `Parada ${st.order}, ${st.shortName}, ${st.etaMin == null ? 'sem estimativa' : st.etaMin === 0 ? 'Circular chegando agora' : `estimativa entre ${st.etaMinLow} e ${st.etaMinHigh} minutos`}${st.waiting > 0 ? `, ${st.waiting} aguardando` : ''}`;
    return `
      <button type="button" class="sch-node ${st.id === S.myStopId ? 'is-mine' : ''} ${st.isBusHere ? 'is-bus' : ''}" data-sch-stop="${escapeHtml(st.id)}" aria-label="${escapeHtml(aria)}" aria-pressed="${st.id === S.myStopId}">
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
  const closedTitle = S.snapshot?.schedule?.shift === 'evening'
    ? '🔒 Sem atendimento após 18h (Pesca fecha às 18h · Zootecnia às 19h)'
    : '🔒 Sem atendimento agora (Pesca fecha às 18h · Zootecnia às 19h)';
  const closedHtml = S.closedRouteStops.length > 0
    ? `<div class="closed-stops-box">
        <div class="closed-stops-title">${closedTitle}</div>
        ${S.closedRouteStops.map(st => {
          const closeH = stopClosingHour(st) || 19;
          return `<div class="closed-stop-item"><span>${escapeHtml(st.shortName)}</span><span class="badge badge-neutral">07h–${closeH}h</span></div>`;
        }).join('')}
      </div>`
    : '';
  const html = `<div class="schematic-track">${rows}</div>${closedHtml}`;
  if (!updateHtmlPreservingFocus(els.schematicView, html)) return;
  els.schematicView.querySelectorAll('.sch-node').forEach(node => {
    node.addEventListener('click', () => {
      setMyStop(node.dataset.schStop);
      const st = S.activeStops.find(x => x.id === S.myStopId);
      toast(`Minha parada definida: ${st?.shortName || S.myStopId}`);
    });
  });
}

export function renderShiftBar() {
  if (!S.snapshot?.schedule) return;
  const sched = S.snapshot.schedule;
  const isNight = sched.shift === 'night';
  const isEvening = sched.shift === 'evening';
  els.shiftBar.classList.toggle('is-night', isNight);
  els.shiftBar.classList.toggle('is-evening', isEvening);
  const modeNote = sched.mode === 'auto' ? ` · Agora ${S.snapshot.clock.hhmm}` : ' · Manual';
  els.shiftLabel.textContent = `${sched.label}${modeNote}`;
  if (els.shiftChipText) {
    els.shiftChipText.textContent = isNight ? '🌙 19h–22h30' : isEvening ? '🌆 18h–19h' : '☀️ 07h–18h';
  }
  els.btnShiftChip?.classList.toggle('is-night', isNight);
  els.btnShiftChip?.classList.toggle('is-evening', isEvening);
  document.querySelectorAll('.shift-pill').forEach(btn => {
    const active = btn.dataset.shift === (sched.mode || 'auto');
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

export function renderHero() {
  if (!S.snapshot) return;
  renderShiftBar();
  const bus = S.snapshot.bus;
  const myStop = S.snapshot.stops.find(s => s.id === S.myStopId) || S.snapshot.stops[0];
  if (!myStop) return;

  els.btnDemo.classList.toggle('active-demo', Boolean(S.snapshot.demoActive));
  els.btnDemo.setAttribute('aria-pressed', String(Boolean(S.snapshot.demoActive)));
  if (els.demoMenuTitle) {
    els.demoMenuTitle.textContent = S.snapshot.demoActive
      ? '⏹ Parar simulação em andamento'
      : 'Simular o Circular (modo teste)';
  }

  if (S.snapshot.activeAlert) {
    const meta = alertMeta(S.snapshot.activeAlert.kind);
    els.alertBanner.classList.remove('hidden');
    els.alertBannerTitle.textContent = `${meta.icon} ${meta.title}`;
    els.alertBannerText.textContent = `(${S.snapshot.activeAlert.stopName}, ${formatAge(Math.round((S.snapshot.now - S.snapshot.activeAlert.ts) / 1000))})${S.snapshot.activeAlert.note ? ' — ' + S.snapshot.activeAlert.note : ''}`;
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
  } else if (myStop.etaMinLow != null && myStop.etaMinHigh > myStop.etaMinLow) {
    els.heroEtaValue.textContent = `${myStop.etaMinLow}–${myStop.etaMinHigh}`;
    els.heroEtaUnit.textContent = 'min p/ você';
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
    if (bus.departedByPeers) {
      els.heroSummary.innerHTML = `Colegas avisaram que o Circular <strong>já saiu de ${escapeHtml(bus.lastStop.shortName)}</strong>, seguindo para <strong>${escapeHtml(bus.nextStop.shortName)}</strong>.`;
    } else if (bus.movementState === 'stopped') {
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
    els.sourceBadge.textContent = S.snapshot.clock.inOperatingWindow ? '⏳ Sem relato recente' : '🌙 Fora do expediente';
    els.heroSummary.innerHTML = `Ainda sem sinal do Circular nos últimos 35 min. Toque em <strong>"Onde?"</strong> ou <strong>"Vi o Circular!"</strong> para ativar a rede.`;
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
  els.confidenceWrap?.classList.toggle('hidden', pct === 0);
  els.confidenceFill.style.width = `${pct}%`;
  els.confidenceBar.setAttribute('aria-valuenow', String(pct));
  els.confidenceText.textContent = pct > 0 ? `${pct}% confiança` : '';

  // Waze-style bilateral validation buttons ("👍 Ainda está lá" + "💨 Já saiu")
  const profile = loadProfile();
  if (bus.latestSighting) {
    const ls = bus.latestSighting;
    const isAuthor = ls.authorId === myPublicId(profile);
    const alreadyConf = (ls.confirmations || []).includes(myPublicId(profile));
    const alreadyDism = (ls.dismissals || []).includes(myPublicId(profile));

    if (!isAuthor) {
      els.btnConfirmLatest.classList.remove('hidden');
      els.btnConfirmLatest.disabled = alreadyConf;
      els.confirmCount.textContent = `(${1 + (ls.confirmations || []).length})`;
      els.btnConfirmLatest.dataset.sightingId = ls.id;
    } else {
      els.btnConfirmLatest.classList.add('hidden');
    }

    els.btnDismissLatest.classList.remove('hidden');
    els.btnDismissLatest.disabled = alreadyDism;
    const dCount = (ls.dismissals || []).length;
    els.dismissCount.textContent = dCount > 0 ? `(${dCount})` : '';
    els.btnDismissLatest.dataset.sightingId = ls.id;
  } else {
    els.btnConfirmLatest.classList.add('hidden');
    els.btnDismissLatest.classList.add('hidden');
  }

  // Google Maps-inspired Historical Campus Pattern Strip (prominent on cold start, transparent always)
  if (S.snapshot.historical?.summary) {
    const isCold = bus.source === 'unknown';
    els.historicalStrip.classList.remove('hidden');
    els.historicalStrip.classList.toggle('is-coldstart', isCold);
    els.historicalBadge.textContent = isCold
      ? '📊 Padrão histórico (não é ao vivo)'
      : S.snapshot.historical.isObserved
        ? `📊 Histórico (${S.snapshot.historical.observedSamples} amostras)`
        : '📊 Histórico do horário';
    els.historicalText.textContent = S.snapshot.historical.summary;
  } else {
    els.historicalStrip.classList.add('hidden');
  }

  renderWazePrompt();
  updateBeaconPowerUI();

  const totalWait = S.snapshot.onde.totalWaiting;
  els.ondeStrip.classList.toggle('active', totalWait > 0);
  if (totalWait === 0) {
    els.ondeSummary.textContent = 'Ninguém perguntou "onde?" agora. Toque no botão abaixo se estiver esperando.';
  } else {
    const topStops = Object.entries(S.snapshot.onde.byStop)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([sid, count]) => {
        const s = S.activeStops.find(x => x.id === sid);
        return `${s ? s.shortName : sid} (${count})`;
      })
      .join(', ');
    els.ondeSummary.textContent = `${totalWait} ${totalWait === 1 ? 'estudante perguntando' : 'estudantes perguntando'} "onde?" agora: ${topStops}`;
  }
}

export function renderWazePrompt() {
  if (!S.snapshot?.bus || S.snapshot.bus.source !== 'sighting' || !S.snapshot.bus.latestSighting) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }
  const latest = S.snapshot.bus.latestSighting;
  const ageSec = S.snapshot.bus.ageSec ?? 9999;
  const profile = loadProfile();
  const alreadyVoted =
    (latest.confirmations || []).includes(myPublicId(profile)) ||
    (latest.dismissals || []).includes(myPublicId(profile));

  if (ageSec > 12 * 60 || alreadyVoted || dismissedWazePrompts.has(latest.id)) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  const stop = S.activeStops.find(s => s.id === latest.stopId);
  if (!stop) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  let nearViaGps = false;
  let distM = null;
  if (S.lastUserCoords) {
    distM = Math.round(haversineMetres(S.lastUserCoords.lat, S.lastUserCoords.lng, stop.lat, stop.lng));
    nearViaGps = distM <= 120;
  }
  const atSelectedStop = S.myStopId === stop.id;
  if (!nearViaGps && !atSelectedStop) {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  const isAuthor = latest.authorId === myPublicId(profile);
  if (isAuthor && latest.status !== 'parado') {
    els.wazePromptCard.classList.add('hidden');
    return;
  }

  els.wazePromptCard.classList.remove('hidden');
  els.wazePromptCard.dataset.sightingId = latest.id;
  els.wazePromptTag.textContent = nearViaGps
    ? `📍 Você está a ${distM}m de ${stop.shortName}`
    : `📍 Sua parada: ${stop.shortName}`;

  if (isAuthor) {
    els.wazePromptTitle.textContent = `O Circular já saiu de ${stop.shortName}?`;
    els.wazePromptSub.textContent = 'Se ele partiu antes dos 10 min habituais, avise em 1 toque para atualizar o mapa.';
    els.btnWazeYes.classList.add('hidden');
    els.btnWazeGone.classList.remove('hidden');
  } else {
    els.wazePromptTitle.textContent = `O Circular ainda está em ${stop.shortName}?`;
    els.wazePromptSub.textContent = `Relatado ${formatAge(ageSec)} por ${latest.nickname}. Sua validação ajuda todo o campus.`;
    els.btnWazeYes.classList.remove('hidden');
    els.btnWazeGone.classList.remove('hidden');
  }
}

export function openPostTripPrompt(titleText = 'Como estava o Circular agora?') {
  S.postTripCrowd = '';
  S.postTripRamp = '';
  els.postTripTitle.textContent = titleText;
  els.postTripCard.querySelectorAll('.pt-crowd-chip, .pt-ramp-chip').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
  els.btnSendPostTrip.disabled = true;
  els.postTripCard.classList.remove('hidden');
}

export function closePostTripPrompt() {
  els.postTripCard.classList.add('hidden');
}

export function getBeaconIntervalMs() {
  if (S.beaconManualEco || S.batteryLow) return 25_000;
  if (S.snapshot?.bus?.movementState === 'stopped') return 20_000;
  return 6_000;
}

export function updateBeaconPowerUI() {
  if (!els.beaconPowerBadge) return;
  const intervalSec = Math.round(getBeaconIntervalMs() / 1000);
  const battNote = S.batteryLevelPct != null ? ` · ${S.batteryLevelPct}%` : '';
  if (S.beaconManualEco || S.batteryLow) {
    els.beaconPowerBadge.textContent = `🔋 Economia de bateria · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-sight';
  } else if (S.snapshot?.bus?.movementState === 'stopped') {
    els.beaconPowerBadge.textContent = `🔋 Parado no ponto · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-eco';
  } else {
    els.beaconPowerBadge.textContent = `🔋 GPS adaptativo · ${intervalSec}s${battNote}`;
    els.beaconPowerBadge.className = 'badge badge-eco';
  }
  els.btnBeaconEco.classList.toggle('active', S.beaconManualEco);
  els.btnBeaconEco.setAttribute('aria-pressed', String(S.beaconManualEco));
}

export function renderStopsList() {
  if (!S.snapshot) return;
  const html = S.snapshot.stops.map(st => {
    const etaStr = st.etaMin == null ? '--' : st.etaMin === 0 ? 'AQUI' : `${st.etaRangeLabel || '~' + st.etaMin}m`;
    const closeH = stopClosingHour(st);
    const badges = [
      st.isBusHere ? '<span class="badge badge-gps">🚌 Agora</span>' : '',
      closeH ? `<span class="badge badge-neutral">☀️ 07h–${closeH}h</span>` : '',
      st.longStop ? '<span class="badge badge-neutral">Parada longa</span>' : '',
      st.waiting > 0 ? `<span class="badge badge-sight">❓ ${st.waiting}</span>` : ''
    ].filter(Boolean).join('');

    return `
      <div class="stop-row ${st.id === S.myStopId ? 'is-mine' : ''} ${st.isBusHere ? 'is-bus' : ''}">
        <button type="button" class="stop-left" data-select-stop="${escapeHtml(st.id)}" aria-pressed="${st.id === S.myStopId}" aria-label="Selecionar ${escapeHtml(st.shortName)} como minha parada">
          <div class="stop-num" aria-hidden="true">${st.order}</div>
          <div class="stop-meta">
            <div class="stop-name">${escapeHtml(st.shortName)} ${badges}</div>
            <div class="stop-sector">${escapeHtml(st.sector)}</div>
          </div>
        </button>
        <div class="stop-right">
          <span class="stop-eta">${etaStr}</span>
          <button type="button" class="stop-quick-btn" data-quick-saw="${escapeHtml(st.id)}" aria-label="Marcar que vi o Circular em ${escapeHtml(st.shortName)}">Vi aqui</button>
        </div>
      </div>`;
  }).join('') + (S.closedRouteStops.length > 0
    ? `<div class="closed-stops-box">
        <div class="closed-stops-title">${S.snapshot?.schedule?.shift === 'evening' ? '🔒 Departamento fechado a partir das 18h (Zootecnia segue até 19h)' : '🔒 Departamentos fechados à noite (Pesca 18h · Zootecnia 19h)'}</div>
        ${S.closedRouteStops.map(st => {
          const closeH = stopClosingHour(st) || 19;
          return `<div class="closed-stop-item"><span>${escapeHtml(st.shortName)}</span><span class="badge badge-neutral">Atendido 07h–${closeH}h</span></div>`;
        }).join('')}
      </div>`
    : '');

  if (!updateHtmlPreservingFocus(els.stopsList, html)) return;

  els.stopsList.querySelectorAll('[data-select-stop]').forEach(el => {
    el.addEventListener('click', () => {
      setMyStop(el.dataset.selectStop);
      const st = S.activeStops.find(x => x.id === S.myStopId);
      if (S.map && st) {
        S.map.panTo([st.lat, st.lng], { animate: !getA11yPrefs().reducedMotion });
      }
      toast(`Minha parada: ${st?.shortName || S.myStopId}`);
    });
  });

  els.stopsList.querySelectorAll('[data-quick-saw]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.quickSaw;
      const res = await sync.post('/api/sighting', { stopId: sid, status: 'parado' });
      if (res.ok) {
        const st = S.activeStops.find(x => x.id === sid);
        toast(`Avistamento enviado em ${st?.shortName || sid}! (+${res.xpEarned || 15} XP)`);
        renderProfile();
        openPostTripPrompt(`Como estava o Circular em ${st?.shortName || 'essa parada'}?`);
      } else {
        toast(res.error || 'Não foi possível enviar.');
      }
    });
  });
}

export function renderFeed() {
  if (!S.snapshot) return;
  const profile = loadProfile();
  const items = [
    ...S.snapshot.sightings.map(s => ({ type: 'sighting', ts: s.ts, data: s })),
    ...S.snapshot.alerts.map(a => ({ type: 'alert', ts: a.ts, data: a })),
    ...S.snapshot.onde.recent.map(o => ({ type: 'onde', ts: o.ts, data: o }))
  ].sort((a, b) => b.ts - a.ts).slice(0, 18);

  els.feedCount.textContent = String(items.length);

  if (items.length === 0) {
    updateHtmlPreservingFocus(
      els.feedList,
      `<div class="empty-state">Nenhum evento nos últimos minutos.<br/>Use <strong>"Vi o Circular!"</strong> ou <strong>"Simular"</strong> no topo para testar o fluxo completo.</div>`
    );
    return;
  }

  const html = items.map(item => {
    const age = formatAge(Math.round((S.snapshot.now - item.ts) / 1000));
    if (item.type === 'sighting') {
      const s = item.data;
      const confCount = 1 + (s.confirmations || []).length;
      const dismCount = (s.dismissals || []).length;
      const canConfirm = s.authorId !== myPublicId(profile) && !(s.confirmations || []).includes(myPublicId(profile));
      const canDismiss = !(s.dismissals || []).includes(myPublicId(profile));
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
            <div class="feed-vote-btns">
              ${canConfirm
                ? `<button type="button" class="stop-quick-btn" data-confirm-id="${escapeHtml(s.id)}">👍 ${confCount}</button>`
                : `<span class="badge badge-gps">✓ ${confCount}</span>`}
              ${canDismiss
                ? `<button type="button" class="stop-quick-btn btn-mini-dismiss" data-dismiss-id="${escapeHtml(s.id)}">💨 Já saiu${dismCount ? ` (${dismCount})` : ''}</button>`
                : `<span class="badge badge-sight">💨 ${dismCount}</span>`}
            </div>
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
  }).join('');

  if (!updateHtmlPreservingFocus(els.feedList, html)) return;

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

  els.feedList.querySelectorAll('[data-dismiss-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const res = await sync.post('/api/dismiss', { sightingId: btn.dataset.dismissId });
      if (res.ok) {
        toast(`Atualizado: avisado que o Circular já saiu! (+${res.xpEarned || 6} XP)`);
        renderProfile();
      } else {
        toast(res.error || 'Não foi possível atualizar.');
      }
    });
  });
}

export function renderProfile() {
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
    els.nickInput.value = S.currentAccount ? S.currentAccount.nickname : (profile.nickname || '');
  }
  const lockedByAccount = Boolean(S.currentAccount);
  els.nickInput.disabled = lockedByAccount;
  if (els.nickSubmitBtn) els.nickSubmitBtn.disabled = lockedByAccount;
  if (els.nickFormLabel) {
    els.nickFormLabel.textContent = lockedByAccount
      ? (S.currentAccount.isUfrpeEmail
          ? '🎓 Nome pareado à sua conta institucional UFRPE'
          : '👤 Nome vinculado à sua conta cadastrada')
      : 'Seu nome no ranking (nomes reais; termos impróprios são bloqueados)';
  }

  if (!S.snapshot) return;
  const lb = S.snapshot.leaderboard || [];
  const lbHtml = lb.length === 0
    ? `<div class="empty-state">Seja o primeiro Olheiro da Rural no ranking hoje!</div>`
    : lb.map(item => {
        const badgesStr = (item.badges || []).length
          ? ` <span class="muted-meta">${item.badges.map(b => escapeHtml(b)).join(' ')}</span>`
          : '';
        return `
          <div class="lb-row">
            <div><strong>#${item.rank}</strong> ${item.level.badge} ${escapeHtml(item.nickname)}${badgesStr}</div>
            <div class="xp-pill">${item.xp} XP</div>
          </div>`;
      }).join('');
  updateHtmlPreservingFocus(els.leaderboardList, lbHtml);

  // Only re-render the Account portal when its modal is actually open (avoids unnecessary DOM churn)
  if (!els.accountModal?.classList.contains('hidden')) {
    renderAccountPortal();
  }
}
