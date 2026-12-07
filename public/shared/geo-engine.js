// Shared geospatial, route-matching, anti-spoofing, and crowdsourced fusion engine
// Clean-room implementation for Circular Rural (UFRPE - Campus Dois Irmãos)
// Used identically on the Node/Netlify backend and the PWA offline fallback.

import { UFRPE_CAMPUS, UFRPE_STOPS, UFRPE_LOOP_POLYLINE } from './ufrpe-route.js';

const DEG_TO_RAD = Math.PI / 180;

export const LIMITS = {
  MAX_GPS_ACCURACY_M: 80,
  MAX_OFF_ROUTE_M: 110,
  MAX_SPEED_KMH: 85,
  MIN_VERIFY_SPEED_KMH: 4,
  MIN_VERIFY_PROGRESS_M: 90,
  STALL_RADIUS_M: 20,
  STALL_MAX_MS: 5 * 60 * 1000,
  STOP_WAIT_STALL_MAX_MS: 12 * 60 * 1000, // Circular often waits ~10 min at each stop!
  DEFAULT_STOP_WAIT_MIN: 10,
  CONSENSUS_AGREE_M: 480,
  MAX_BEACON_SLOTS: 3,
  BEACON_TTL_MS: 55 * 1000,
  SIGHTING_TTL_MS: 35 * 60 * 1000,
  ONDE_TTL_MS: 12 * 60 * 1000,
  ALERT_TTL_MS: 40 * 60 * 1000,
  CONFIRM_WINDOW_MS: 10 * 60 * 1000
};

export const XP_RULES = {
  sighting: 15,
  confirm: 8,
  onde: 3,
  alert: 12,
  beacon_tick: 5,
  whatsapp_share: 5
};

export const LEVELS = [
  { minXp: 0, title: 'Calouro Atento', badge: '🌱' },
  { minXp: 40, title: 'Olheiro da Rural', badge: '👀' },
  { minXp: 120, title: 'Guia do CEGOE', badge: '🧭' },
  { minXp: 250, title: 'Guardião da Transrural', badge: '🚌' },
  { minXp: 500, title: 'Lenda do Circular', badge: '🏆' }
];

export function levelForXp(xp = 0) {
  let current = LEVELS[0];
  let next = LEVELS[1] || null;
  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i].minXp) {
      current = LEVELS[i];
      next = LEVELS[i + 1] || null;
    }
  }
  const progress = next
    ? Math.min(1, (xp - current.minXp) / (next.minXp - current.minXp))
    : 1;
  return { ...current, xp, next, progress };
}

export function haversineMetres(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

export function forwardLoopDistance(length, fromS, toS) {
  return (((toS - fromS) % length) + length) % length;
}

export function shortestLoopDelta(length, sA, sB) {
  const fwd = forwardLoopDistance(length, sA, sB);
  const bwd = length - fwd;
  return Math.min(fwd, bwd);
}

/**
 * Precomputes metric local projection for the closed UFRPE campus loop.
 */
export function prepareLoopRoute(polyline = UFRPE_LOOP_POLYLINE, stops = UFRPE_STOPS) {
  const [lat0, lng0] = polyline[0];
  const kx = 111320 * Math.cos(lat0 * DEG_TO_RAD);
  const ky = 110574;
  const toXY = (lat, lng) => [(lng - lng0) * kx, (lat - lat0) * ky];

  const xy = polyline.map(([lat, lng]) => toXY(lat, lng));
  const cum = [0];
  for (let i = 1; i < xy.length; i++) {
    const seg = Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    cum.push(cum[i - 1] + seg);
  }
  const length = cum[cum.length - 1] || 1;

  // Project each stop onto the polyline in increasing loop order
  let minAllowedS = 0;
  const enrichedStops = stops.map((stop, idx) => {
    const [px, py] = toXY(stop.lat, stop.lng);
    let best = { dist: Infinity, s: minAllowedS };
    for (let i = 1; i < xy.length; i++) {
      const [ax, ay] = xy[i - 1];
      const [bx, by] = xy[i];
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      const candidateS = cum[i - 1] + t * Math.sqrt(l2);
      if (idx > 0 && candidateS < minAllowedS - 40) continue;
      const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
      if (d < best.dist) {
        best = { dist: d, s: candidateS };
      }
    }
    const s = idx === 0 ? 0 : Math.max(minAllowedS, best.s);
    minAllowedS = s;
    return { ...stop, s: Math.round(s) };
  });

  return {
    polyline,
    xy,
    cum,
    length,
    stops: enrichedStops,
    toXY
  };
}

export function pointAtDistance(prepared, rawS) {
  const { polyline, cum, length } = prepared;
  const s = ((rawS % length) + length) % length;
  for (let i = 1; i < cum.length; i++) {
    if (s <= cum[i] || i === cum.length - 1) {
      const span = cum[i] - cum[i - 1] || 1;
      const t = Math.max(0, Math.min(1, (s - cum[i - 1]) / span));
      const [latA, lngA] = polyline[i - 1];
      const [latB, lngB] = polyline[i];
      const lat = latA + (latB - latA) * t;
      const lng = lngA + (lngB - lngA) * t;
      const heading = (Math.atan2(lngB - lngA, latB - latA) * 180) / Math.PI;
      return { lat: +lat.toFixed(6), lng: +lng.toFixed(6), s: Math.round(s), heading: Math.round((heading + 360) % 360) };
    }
  }
  const [lat, lng] = polyline[0];
  return { lat, lng, s: 0, heading: 0 };
}

export function projectToRoute(prepared, lat, lng) {
  const { polyline, xy, cum, stops, toXY } = prepared;
  const [px, py] = toXY(lat, lng);
  let best = { dist: Infinity, s: 0, snappedLat: polyline[0][0], snappedLng: polyline[0][1] };

  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1];
    const [bx, by] = xy[i];
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
    if (d < best.dist) {
      const [latA, lngA] = polyline[i - 1];
      const [latB, lngB] = polyline[i];
      best = {
        dist: d,
        s: cum[i - 1] + t * Math.sqrt(l2),
        snappedLat: latA + (latB - latA) * t,
        snappedLng: lngA + (lngB - lngA) * t
      };
    }
  }

  let nearestStop = stops[0];
  let nearestStopDist = Infinity;
  for (const st of stops) {
    const d = haversineMetres(lat, lng, st.lat, st.lng);
    if (d < nearestStopDist) {
      nearestStopDist = d;
      nearestStop = st;
    }
  }

  return {
    s: Math.round(best.s),
    dist: Math.round(best.dist),
    snappedLat: +best.snappedLat.toFixed(6),
    snappedLng: +best.snappedLng.toFixed(6),
    nearestStop,
    nearestStopDist: Math.round(nearestStopDist)
  };
}

export function findNextStop(prepared, s) {
  const { stops, length } = prepared;
  let best = stops[0];
  let bestDist = Infinity;
  for (const st of stops) {
    const fwd = forwardLoopDistance(length, s, st.s);
    const effective = fwd < 35 ? length + fwd : fwd;
    if (effective < bestDist) {
      bestDist = effective;
      best = st;
    }
  }
  return { stop: best, distM: Math.round(bestDist % length) };
}

export function findLastStop(prepared, s) {
  const { stops, length } = prepared;
  let best = stops[0];
  let bestBack = Infinity;
  for (const st of stops) {
    const back = forwardLoopDistance(length, st.s, s);
    if (back < bestBack) {
      bestBack = back;
      best = st;
    }
  }
  return { stop: best, distM: Math.round(bestBack) };
}

/**
 * Recife local time (UTC-3) operating shift (day 07:00-19:00 vs night after 19:00) & traffic multiplier.
 */
export function recifeClock(nowMs = Date.now()) {
  const local = new Date(nowMs + UFRPE_CAMPUS.timezoneOffsetHours * 3600 * 1000);
  const hour = local.getUTCHours();
  const minute = local.getUTCMinutes();
  const day = local.getUTCDay(); // 0=Sun, 6=Sat
  const totalMin = hour * 60 + minute;
  const {
    startHour = 7,
    startMin = 0,
    dayRouteEndHour = 19,
    dayRouteEndMin = 0,
    endHour = 22,
    endMin = 30
  } = UFRPE_CAMPUS.operatingHours;
  const isWeekday = day >= 1 && day <= 5;
  const startTotal = startHour * 60 + startMin;
  const dayEndTotal = dayRouteEndHour * 60 + dayRouteEndMin;
  const endTotal = endHour * 60 + endMin;
  const inHours = totalMin >= startTotal && totalMin <= endTotal;

  // Day route (includes Zootecnia & Pesca): 07:00 until 19:00; Night route (without Zootecnia & Pesca): from 19:00 onward
  const autoShift = totalMin >= dayEndTotal ? 'night' : 'day';

  let factor = 1.0;
  if ((totalMin >= 450 && totalMin <= 525) || (totalMin >= 690 && totalMin <= 810) || (totalMin >= 1020 && totalMin <= 1140)) {
    factor = 1.2; // Horário de pico (entrada, almoço no RU, saída)
  } else if (totalMin >= dayEndTotal) {
    factor = 0.88; // Noturno mais fluido (sem Zootecnia e Pesca)
  }

  return {
    hour,
    minute,
    day,
    totalMin,
    isWeekday,
    inOperatingWindow: isWeekday && inHours,
    autoShift,
    factor,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

/**
 * Splits full stop list into active vs closed stops for the selected shift ('day' | 'night').
 */
export function partitionStopsByShift(allStops, shift = 'day') {
  if (shift !== 'night') {
    return {
      activeStops: allStops.map((s, idx) => ({ ...s, order: idx + 1 })),
      closedStops: []
    };
  }
  const active = allStops.filter(s => !s.dayOnly);
  const closed = allStops.filter(s => Boolean(s.dayOnly));
  // Safety: never leave fewer than 2 active stops
  if (active.length < 2) {
    return { activeStops: allStops.map((s, idx) => ({ ...s, order: idx + 1 })), closedStops: [] };
  }
  return {
    activeStops: active.map((s, idx) => ({ ...s, order: idx + 1 })),
    closedStops: closed
  };
}

/**
 * Anti-spoofing validator for voluntary "Estou no Circular" GPS beacon fixes.
 */
export function validateBeaconFix(prepared, prevSession, fix, otherActiveBeacons = [], nowMs = Date.now()) {
  const { lat, lng, accuracy = 25, demo = false } = fix;
  if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
    return { accepted: false, status: 'invalid', message: 'Coordenadas GPS inválidas.' };
  }

  if (!demo && accuracy > LIMITS.MAX_GPS_ACCURACY_M) {
    return {
      accepted: false,
      status: 'weak_gps',
      message: `Sinal GPS fraco (±${Math.round(accuracy)}m). Aproxime-se da janela do ônibus.`
    };
  }

  const proj = projectToRoute(prepared, lat, lng);
  if (!demo && proj.dist > LIMITS.MAX_OFF_ROUTE_M) {
    return {
      accepted: false,
      status: 'off_route',
      distOffRoute: proj.dist,
      message: `Você está a ${proj.dist}m da rota do Circular. O GPS só transmite dentro do trajeto da UFRPE.`
    };
  }

  // Check impossible teleport jumps against previous fix
  let speedKmh = 0;
  let progressM = prevSession?.progressM || 0;
  let lastMovedAt = prevSession?.lastMovedAt || nowMs;

  if (prevSession && prevSession.lastTs && nowMs > prevSession.lastTs) {
    const dtSec = Math.max(1, (nowMs - prevSession.lastTs) / 1000);
    const rawJumpM = haversineMetres(prevSession.lat, prevSession.lng, lat, lng);
    speedKmh = (rawJumpM / dtSec) * 3.6;

    if (!demo && speedKmh > LIMITS.MAX_SPEED_KMH && rawJumpM > 80) {
      return {
        accepted: false,
        status: 'jump',
        message: 'Salto de GPS irreal detectado e ignorado para proteger o mapa.'
      };
    }

    const fwdM = forwardLoopDistance(prepared.length, prevSession.s, proj.s);
    // Forward movement along loop (ignore small jitter or wraparound > half loop)
    if (fwdM > 5 && fwdM < prepared.length * 0.45) {
      progressM += fwdM;
    }
    if (rawJumpM >= LIMITS.STALL_RADIUS_M) {
      lastMovedAt = nowMs;
    }
  }

  // Auto-pause if stalled: allow up to 12 min while parked at a UFRPE stop (since the Circular waits ~10 min),
  // and 5 min if stalled far from any stop (student likely got off)
  const atAnyStop = proj.nearestStopDist <= 75;
  const allowedStallMs = atAnyStop ? LIMITS.STOP_WAIT_STALL_MAX_MS : LIMITS.STALL_MAX_MS;
  if (!demo && nowMs - lastMovedAt > allowedStallMs) {
    return {
      accepted: false,
      status: 'paused',
      message: atAnyStop
        ? 'Transmissão pausada: mais de 12 min parado no ponto. Retome quando o Circular sair!'
        : 'Transmissão pausada: sem movimento fora da parada há mais de 5 min. Desceu do Circular?'
    };
  }

  // Consensus with already verified live beacons
  const liveVerifiedPeers = otherActiveBeacons.filter(
    b => b.status === 'verified' && !b.demo && nowMs - b.lastTs <= LIMITS.BEACON_TTL_MS
  );
  if (!demo && liveVerifiedPeers.length > 0) {
    const agrees = liveVerifiedPeers.some(
      peer => shortestLoopDelta(prepared.length, peer.s, proj.s) <= LIMITS.CONSENSUS_AGREE_M
    );
    if (!agrees) {
      return {
        accepted: false,
        status: 'disagree',
        message: 'Outro colaborador verificado já está transmitindo o Circular em outro ponto do campus.'
      };
    }
  }

  // Determine verification status
  let status = prevSession?.status === 'verified' ? 'verified' : 'checking';
  if (demo) {
    status = 'verified';
  } else if (
    progressM >= LIMITS.MIN_VERIFY_PROGRESS_M &&
    (speedKmh >= LIMITS.MIN_VERIFY_SPEED_KMH || (prevSession?.fixes || 0) >= 2)
  ) {
    status = 'verified';
  } else if (liveVerifiedPeers.length > 0) {
    // Immediate corroboration with an already-verified rider on the same bus!
    status = 'verified';
  }

  const nextSession = {
    deviceId: fix.deviceId,
    nickname: fix.nickname || 'Estudante',
    lat: proj.snappedLat,
    lng: proj.snappedLng,
    rawLat: lat,
    rawLng: lng,
    s: proj.s,
    accuracy: Math.round(accuracy),
    speedKmh: Math.round(speedKmh),
    progressM: Math.round(progressM),
    fixes: (prevSession?.fixes || 0) + 1,
    startedAt: prevSession?.startedAt || nowMs,
    lastTs: nowMs,
    lastMovedAt,
    status,
    demo: Boolean(demo),
    isStopped: Boolean(fix.isStopped ?? (speedKmh < LIMITS.MIN_VERIFY_SPEED_KMH && atAnyStop)),
    dwellRemainingSec: fix.dwellRemainingSec != null ? Math.max(0, Math.round(fix.dwellRemainingSec)) : null,
    nearestStopId: proj.nearestStop.id
  };

  return {
    accepted: true,
    status,
    session: nextSession,
    message: demo
      ? (nextSession.isStopped
          ? `Simulação: parado em ${proj.nearestStop.shortName} (espera típica ~10 min).`
          : `Simulação: em deslocamento para a próxima parada.`)
      : status === 'verified'
        ? (nextSession.isStopped
            ? `Verificado: aguardando saída em ${proj.nearestStop.shortName} (tolerância de até 12 min no ponto).`
            : 'Verificado na rota! Sua localização anônima está ajudando a Rural ao vivo.')
        : `Verificando movimento na rota (${Math.min(100, Math.round((progressM / LIMITS.MIN_VERIFY_PROGRESS_M) * 100))}%)...`
  };
}

/**
 * Estimates travel minutes forward along the loop from sFrom to sTo, accounting for UFRPE's ~10 min stop waits.
 */
export function estimateTravelMinutes(
  prepared,
  sFrom,
  sTo,
  factor = 1.0,
  typicalLoopMinutes = UFRPE_CAMPUS.typicalLoopMinutes,
  extraWaitMin = 0
) {
  const { length, stops } = prepared;
  const distM = forwardLoopDistance(length, sFrom, sTo);
  if (distM < 30) return Math.max(0, Math.round(extraWaitMin));

  // Typical rolling speed on internal campus roads (~15 km/h = 250 m/min) + realistic stop dwell
  const rollingSpeedMPerMin = 250 / factor;
  let minutes = distM / rollingSpeedMPerMin + Math.max(0, extraWaitMin);

  // Count intermediate stops strictly between current position and destination stop
  const avgPerStopWait = Math.max(
    2.5,
    Math.min(
      LIMITS.DEFAULT_STOP_WAIT_MIN,
      ((typicalLoopMinutes || 45) - length / rollingSpeedMPerMin) / Math.max(1, stops.length)
    )
  );
  for (const st of stops) {
    const dToStop = forwardLoopDistance(length, sFrom, st.s);
    if (dToStop > 35 && dToStop < distM - 25) {
      minutes += (st.longStop ? Math.max(avgPerStopWait, 5) : avgPerStopWait) * factor;
    }
  }
  return Math.max(1, Math.round(minutes));
}

/**
 * Fuses live GPS beacons, crowdsourced sightings, peer confirmations, "Onde?" pings, and alerts
 * into one authoritative snapshot for the UI.
 */
export function computeBusSnapshot(prepared, rawState, nowMs = Date.now(), campusOverride = null, scheduleMeta = null) {
  const campus = campusOverride ? { ...UFRPE_CAMPUS, ...campusOverride } : UFRPE_CAMPUS;
  const clock = recifeClock(nowMs);
  const effectiveShift = scheduleMeta?.shift || clock.autoShift;
  const activeLoopMinutes =
    effectiveShift === 'night'
      ? (campus.nightLoopMinutes || Math.max(10, Math.round((campus.typicalLoopMinutes || 25) * 0.72)))
      : (campus.typicalLoopMinutes || 25);
  const sightings = (rawState.sightings || [])
    .filter(s => nowMs - s.ts <= LIMITS.SIGHTING_TTL_MS)
    .sort((a, b) => b.ts - a.ts);

  const beacons = (rawState.beacons || [])
    .filter(b => nowMs - b.lastTs <= LIMITS.BEACON_TTL_MS);

  const verifiedRealBeacons = beacons.filter(b => b.status === 'verified' && !b.demo);
  const demoBeacons = beacons.filter(b => b.status === 'verified' && b.demo);

  const ondePings = (rawState.ondePings || [])
    .filter(p => nowMs - p.ts <= LIMITS.ONDE_TTL_MS);

  const alerts = (rawState.alerts || [])
    .filter(a => nowMs - a.ts <= LIMITS.ALERT_TTL_MS)
    .sort((a, b) => b.ts - a.ts);

  const activeAlert = alerts.length && alerts[0].kind !== 'normalizou' ? alerts[0] : null;

  // Waiting count per stop from recent "Onde?" pings (unique devices per stop)
  const waitingByStop = {};
  const seenOnde = new Set();
  for (const p of ondePings) {
    const key = `${p.stopId}:${p.deviceId}`;
    if (!seenOnde.has(key)) {
      seenOnde.add(key);
      waitingByStop[p.stopId] = (waitingByStop[p.stopId] || 0) + 1;
    }
  }
  const totalWaiting = Object.values(waitingByStop).reduce((a, b) => a + b, 0);

  // Latest crowding & physical accessibility (wheelchair ramp/lift) reports within 25 min
  const crowdingReport = sightings.find(s => s.crowding && nowMs - s.ts <= 20 * 60 * 1000);
  const crowding = crowdingReport?.crowding || null;
  const rampReport = sightings.find(s => s.accessibility && nowMs - s.ts <= 35 * 60 * 1000);
  const busAccessibility = rampReport?.accessibility || null; // 'rampa_ok' | 'rampa_indisponivel' | null

  let bus = null;

  const stopWaitMin = campus.defaultStopWaitMinutes || LIMITS.DEFAULT_STOP_WAIT_MIN;

  // Priority 1: Real verified student GPS beacon(s)
  if (verifiedRealBeacons.length > 0) {
    const primary = verifiedRealBeacons[0];
    const pt = pointAtDistance(prepared, primary.s);
    const next = findNextStop(prepared, primary.s);
    const last = findLastStop(prepared, primary.s);
    const isStopped = Boolean(primary.isStopped || (primary.speedKmh || 0) < LIMITS.MIN_VERIFY_SPEED_KMH);
    bus = {
      source: 'gps',
      isDemo: false,
      movementState: isStopped ? 'stopped' : 'moving',
      movementLabel: isStopped ? '🅿️ Parado no ponto' : '💨 Em movimento',
      estWaitLeftMin: isStopped ? Math.max(1, Math.round(stopWaitMin / 2)) : 0,
      lat: pt.lat,
      lng: pt.lng,
      s: primary.s,
      heading: pt.heading,
      confidence: Math.min(0.99, 0.92 + (verifiedRealBeacons.length - 1) * 0.03),
      confidenceLabel: isStopped ? 'Ao vivo via GPS (parado no ponto)' : 'Ao vivo via GPS (em deslocamento)',
      ageSec: Math.max(0, Math.round((nowMs - primary.lastTs) / 1000)),
      activeBeacons: verifiedRealBeacons.length,
      lastStop: last.stop,
      nextStop: next.stop,
      nextStopDistM: next.distM,
      crowding,
      accessibility: busAccessibility,
      latestSighting: sightings[0] || null
    };
  }
  // Priority 2: Fresh crowdsourced student sighting ("Vi o Circular aqui!")
  // Because the Circular tends to wait ~10 min at each stop, DO NOT prematurely animate/slide it away!
  else if (sightings.length > 0) {
    const latest = sightings[0];
    const stop = prepared.stops.find(st => st.id === latest.stopId) || prepared.stops[0];
    const ageMs = Math.max(0, nowMs - latest.ts);
    const ageMin = ageMs / 60000;

    let movementState = 'stopped';
    let estS = stop.s;
    let estWaitLeftMin = 0;

    if (activeAlert && activeAlert.kind !== 'bloqueio') {
      movementState = 'stopped';
      estS = stop.s;
    } else if (latest.status === 'parado') {
      // Anchored strictly at the reported stop during the ~10-min dwell window!
      if (ageMin <= stopWaitMin) {
        movementState = 'stopped';
        estS = stop.s;
        estWaitLeftMin = Math.max(1, Math.round(stopWaitMin - ageMin));
      } else {
        movementState = 'uncertain';
        // Only gentle bounded advance after the 10-min hold expires, never claiming live movement
        const movedAfterWaitMin = ageMin - stopWaitMin;
        const avgLoopMPerMin = prepared.length / (activeLoopMinutes * clock.factor);
        estS = Math.round((stop.s + Math.min(prepared.length * 0.35, movedAfterWaitMin * avgLoopMPerMin)) % prepared.length);
      }
    } else {
      // Reported "Passou agora": fresh (< 3 min) is gently moving toward next stop, then settles conservatively
      if (ageMin <= 3) {
        movementState = 'moving';
        const rollingMPerMin = 220 / clock.factor;
        const nextLeg = findNextStop(prepared, stop.s);
        // Never overshoot past the next stop without confirmation (it usually waits ~10 min there!)
        const cappedAdvance = Math.min(Math.max(40, nextLeg.distM - 15), ageMin * rollingMPerMin);
        estS = Math.round((stop.s + cappedAdvance) % prepared.length);
      } else if (ageMin <= stopWaitMin + 3) {
        // Likely arrived and waiting at the next stop (~10 min dwell)
        movementState = 'stopped';
        const nextLeg = findNextStop(prepared, stop.s);
        estS = nextLeg.stop.s;
        estWaitLeftMin = Math.max(1, Math.round(stopWaitMin + 3 - ageMin));
      } else {
        movementState = 'uncertain';
        const nextLeg = findNextStop(prepared, stop.s);
        estS = nextLeg.stop.s;
      }
    }

    const pt = pointAtDistance(prepared, estS);
    const next = findNextStop(prepared, estS);
    const currentAnchorStop = movementState === 'stopped' ? findLastStop(prepared, estS).stop : stop;
    const confirmations = (latest.confirmations || []).length;

    const baseConf = Math.min(0.92, 0.72 + confirmations * 0.12);
    const decay = Math.max(0.25, 1 - ageMin / 32);
    const confidence = +Math.max(0.2, Math.min(0.95, baseConf * decay)).toFixed(2);

    bus = {
      source: 'sighting',
      isDemo: false,
      movementState,
      movementLabel:
        movementState === 'stopped'
          ? `🅿️ Parado no ponto (espera ~${stopWaitMin} min)`
          : movementState === 'moving'
            ? '💨 Passou há pouco'
            : '⏳ Última posição registrada',
      estWaitLeftMin,
      lat: pt.lat,
      lng: pt.lng,
      s: estS,
      heading: pt.heading,
      confidence,
      confidenceLabel:
        movementState === 'stopped'
          ? `Parado em ${currentAnchorStop.shortName} (espera típica ~${stopWaitMin} min)`
          : confidence >= 0.7
            ? 'Relato recente em deslocamento'
            : 'Relato antigo — confirme se vir!',
      ageSec: Math.round(ageMs / 1000),
      activeBeacons: 0,
      lastStop: currentAnchorStop,
      nextStop: next.stop,
      nextStopDistM: next.distM,
      crowding: latest.crowding || crowding,
      accessibility: latest.accessibility || busAccessibility,
      confirmations,
      latestSighting: latest
    };
  }
  // Priority 3: Pilot Demo simulator (alternates between moving and stationary dwell at stops)
  else if (demoBeacons.length > 0) {
    const demo = demoBeacons[0];
    const pt = pointAtDistance(prepared, demo.s);
    const next = findNextStop(prepared, demo.s);
    const last = findLastStop(prepared, demo.s);
    const isStopped = Boolean(demo.isStopped);
    bus = {
      source: 'demo',
      isDemo: true,
      movementState: isStopped ? 'stopped' : 'moving',
      movementLabel: isStopped ? '🅿️ Parado no ponto (simulando ~10 min)' : '💨 Em deslocamento (teste)',
      estWaitLeftMin: isStopped ? Math.max(1, Math.ceil((demo.dwellRemainingSec || 10) / 2)) : 0,
      lat: pt.lat,
      lng: pt.lng,
      s: demo.s,
      heading: pt.heading,
      confidence: 0.9,
      confidenceLabel: isStopped
        ? `Simulação: parado em ${last.stop.shortName} (espera de ~${stopWaitMin} min)`
        : 'Modo Simulação: em deslocamento',
      ageSec: 0,
      activeBeacons: 1,
      lastStop: last.stop,
      nextStop: next.stop,
      nextStopDistM: next.distM,
      crowding: 'tranquilo',
      accessibility: 'rampa_ok',
      latestSighting: null
    };
  }
  // Priority 4: Cold start
  else {
    bus = {
      source: 'unknown',
      isDemo: false,
      movementState: 'unknown',
      movementLabel: 'Sem sinal',
      estWaitLeftMin: 0,
      lat: null,
      lng: null,
      s: null,
      heading: 0,
      confidence: 0,
      confidenceLabel: clock.inOperatingWindow
        ? 'Sem relato recente — seja o primeiro a avisar!'
        : 'Fora do horário padrão (07:00–22:30)',
      ageSec: null,
      activeBeacons: 0,
      lastStop: null,
      nextStop: null,
      nextStopDistM: null,
      crowding: null,
      accessibility: null,
      latestSighting: null
    };
  }

  // Per-stop ETAs around the loop (including estimated remaining wait when bus is stopped!)
  const extraWaitMin = bus.movementState === 'stopped' ? (bus.estWaitLeftMin || 0) : 0;
  const stopEtas = prepared.stops.map(st => {
    const waiting = waitingByStop[st.id] || 0;
    if (bus.s == null) {
      return {
        ...st,
        waiting,
        etaMin: null,
        distanceM: null,
        isBusHere: false
      };
    }
    const distM = Math.round(forwardLoopDistance(prepared.length, bus.s, st.s));
    const isBusHere = distM <= 55 || prepared.length - distM <= 45;
    const etaMin = isBusHere
      ? 0
      : estimateTravelMinutes(prepared, bus.s, st.s, clock.factor, activeLoopMinutes, extraWaitMin);
    return {
      ...st,
      waiting,
      etaMin,
      distanceM: isBusHere ? 0 : distM,
      isBusHere
    };
  });

  // Top weekly contributors ("Olheiros da Rural")
  const leaderboard = Object.values(rawState.contributors || {})
    .sort((a, b) => (b.xp || 0) - (a.xp || 0))
    .slice(0, 10)
    .map((c, idx) => ({
      rank: idx + 1,
      nickname: c.nickname || 'Olheiro Anônimo',
      xp: c.xp || 0,
      reports: c.reports || 0,
      level: levelForXp(c.xp || 0)
    }));

  const closedStops = scheduleMeta?.closedStops || [];
  const allStops = scheduleMeta?.allStops || prepared.stops;

  return {
    now: nowMs,
    clock,
    campus: { ...campus, loopDistanceMeters: Math.round(prepared.length), activeLoopMinutes },
    schedule: {
      shift: effectiveShift,
      autoShift: clock.autoShift,
      mode: scheduleMeta?.mode || 'auto',
      dayWindow: '07:00–19:00',
      nightWindow: '19:00–22:30',
      label:
        effectiveShift === 'night'
          ? '🌙 Rota Noturna (19h–22h30 · Zootecnia e Pesca fechadas)'
          : '☀️ Rota Diurna (07h–19h · com Zootecnia e Pesca)',
      closedStops
    },
    route: {
      polyline: prepared.polyline,
      loopDistanceMeters: Math.round(prepared.length),
      typicalLoopMinutes: activeLoopMinutes,
      internalOnly: true
    },
    allStops,
    bus,
    stops: stopEtas,
    activeAlert,
    alerts: alerts.slice(0, 8),
    sightings: sightings.slice(0, 12),
    onde: {
      totalWaiting,
      byStop: waitingByStop,
      recent: ondePings.slice(-8).reverse()
    },
    leaderboard,
    demoActive: Boolean(rawState.demoActive)
  };
}
