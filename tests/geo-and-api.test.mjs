import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_EVENING_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../public/shared/ufrpe-route.js';
import {
  prepareLoopRoute,
  pointAtDistance,
  recifeClock,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot,
  kalmanStep1D,
  computeTrustScore,
  validateDisplayName,
  deriveInstitutionalName
} from '../public/shared/geo-engine.js';
import { routeInternalCampusLoop } from '../public/shared/internal-router.js';
import { createCircularServer } from '../server.mjs';

test('UFRPE internal route has 11 day stops (including Ciência Florestal & Prefeitura), 10 evening stops, and 9 night stops, straight CEGOE, Agricultora aligned, Pesca loop, and DLCH return', () => {
  const preparedDay = prepareLoopRoute(UFRPE_LOOP_POLYLINE, UFRPE_STOPS);
  assert.equal(preparedDay.stops.length, 11);
  assert.equal(preparedDay.stops[9].id, 'ciencia_florestal', 'Stop 10 must be Próximo Departamento de Ciência Florestal');
  assert.equal(preparedDay.stops[10].id, 'prefeitura', 'Stop 11 must be Prefeitura do Campus');
  assert.ok(preparedDay.length > 4400 && preparedDay.length < 5300, `Unexpected day length: ${preparedDay.length}`);

  // 1. Pesca back-loop contour present (east of -34.9437)
  const contoursBehindPesca = UFRPE_LOOP_POLYLINE.some(([lat, lng]) => lat < -8.0195 && lng > -34.9437);
  assert.equal(contoursBehindPesca, true, 'Day route must contour around the back of Departamento de Pesca');

  // 2. Straight through Praça do CEGOE (609330680) without north triangle curve (-8.016685, -34.950387)
  const usesStraightCegoe = UFRPE_LOOP_POLYLINE.some(([lat, lng]) => Math.abs(lat - (-8.016927)) < 0.00002 && Math.abs(lng - (-34.950522)) < 0.00002);
  const usesNorthDetour = UFRPE_LOOP_POLYLINE.some(([lat, lng]) => Math.abs(lat - (-8.016685)) < 0.00002 && Math.abs(lng - (-34.950387)) < 0.00002);
  assert.equal(usesStraightCegoe, true, 'Route from CEGOE to Física/Matemática must go straight through Praça do CEGOE');
  assert.equal(usesNorthDetour, false, 'Route must NOT use the north triangle detour around Praça do CEGOE');

  // 3. Agricultora stretch aligned on Rua Manuel de Medeiros centerline (-8.01428, -34.94803)
  const alignedAtAgricultora = UFRPE_LOOP_POLYLINE.some(([lat, lng]) => Math.abs(lat - (-8.01428)) < 0.00002 && Math.abs(lng - (-34.94803)) < 0.00002);
  assert.equal(alignedAtAgricultora, true, 'Route at Agricultora must align with Rua Manuel de Medeiros centerline');

  for (let i = 1; i < preparedDay.stops.length; i++) {
    assert.ok(
      preparedDay.stops[i].s >= preparedDay.stops[i - 1].s,
      `Stop ${preparedDay.stops[i].id} s=${preparedDay.stops[i].s} should be >= ${preparedDay.stops[i - 1].s}`
    );
  }

  // 4. Evening transition (18:00-19:00): drops Pesca at 18:00, keeps Zootecnia, Ciência Florestal & Prefeitura (10 stops)
  const eveningPart = partitionStopsByShift(UFRPE_STOPS, 'evening');
  assert.equal(eveningPart.activeStops.length, 10);
  assert.equal(eveningPart.activeStops[0].id, 'zootecnia', 'Zootecnia must stay active between 18:00 and 19:00');
  assert.equal(eveningPart.activeStops[8].id, 'ciencia_florestal');
  assert.equal(eveningPart.activeStops[9].id, 'prefeitura');
  assert.deepEqual(eveningPart.closedStops.map(s => s.id), ['pesca']);
  const eveningContoursBehindPesca = UFRPE_EVENING_POLYLINE.some(([lat, lng]) => lat < -8.0195 && lng > -34.9437);
  assert.equal(eveningContoursBehindPesca, false, 'Evening route (18:00-19:00) must skip the Pesca back-loop');
  const preparedEvening = prepareLoopRoute(UFRPE_EVENING_POLYLINE, eveningPart.activeStops);
  assert.ok(preparedEvening.length < preparedDay.length, 'Evening loop must be shorter without Pesca');

  // 5. Night shift (19:00-22:30): keeps 9 stops (including Ciência Florestal & Prefeitura) and drops Zootecnia & Pesca
  const nightPart = partitionStopsByShift(UFRPE_STOPS, 'night');
  assert.equal(nightPart.activeStops.length, 9);
  assert.equal(nightPart.activeStops[7].id, 'ciencia_florestal');
  assert.equal(nightPart.activeStops[8].id, 'prefeitura');
  assert.equal(nightPart.closedStops.length, 2);
  assert.deepEqual(nightPart.closedStops.map(s => s.id).sort(), ['pesca', 'zootecnia']);

  // 6. Night return Prefeitura -> CEGOE follows the west-of-DLCH / P / CENAPESQ red line (passes west of -34.9500 around DLCH lat -8.0190)
  const nightFollowsDlch = UFRPE_NIGHT_POLYLINE.some(([lat, lng]) => lat < -8.0182 && lat > -8.0203 && lng < -34.9498);
  assert.equal(nightFollowsDlch, true, 'Night return Prefeitura -> CEGOE must follow Rua Esperança -> Transrural -> west of DLCH -> P -> CEGOE');

  const preparedNight = prepareLoopRoute(UFRPE_NIGHT_POLYLINE, nightPart.activeStops);
  assert.ok(preparedNight.length < preparedEvening.length, 'Night loop must be shorter without Zootecnia & Pesca');

  const reRoutedDay = routeInternalCampusLoop(UFRPE_STOPS);
  assert.equal(reRoutedDay.snapped, true);
  assert.equal(reRoutedDay.polyline.some(([lat, lng]) => lat < -8.0195 && lng > -34.9437), true);
});

test('Recife clock operates 07:00-22:30 and switches automatically at 18:00 (Pesca closes) and 19:00 (Zootecnia closes)', () => {
  const at0700 = Date.UTC(2026, 11, 7, 10, 0, 0);
  assert.equal(recifeClock(at0700).inOperatingWindow, true);
  assert.equal(recifeClock(at0700).autoShift, 'day');

  const at1759 = Date.UTC(2026, 11, 7, 20, 59, 0);
  assert.equal(recifeClock(at1759).inOperatingWindow, true);
  assert.equal(recifeClock(at1759).autoShift, 'day');

  const at1800 = Date.UTC(2026, 11, 7, 21, 0, 0);
  assert.equal(recifeClock(at1800).inOperatingWindow, true);
  assert.equal(recifeClock(at1800).autoShift, 'evening');

  const at1859 = Date.UTC(2026, 11, 7, 21, 59, 0);
  assert.equal(recifeClock(at1859).inOperatingWindow, true);
  assert.equal(recifeClock(at1859).autoShift, 'evening');

  const at1900 = Date.UTC(2026, 11, 7, 22, 0, 0);
  assert.equal(recifeClock(at1900).inOperatingWindow, true);
  assert.equal(recifeClock(at1900).autoShift, 'night');

  const at2225 = Date.UTC(2026, 11, 8, 1, 25, 0);
  assert.equal(recifeClock(at2225).inOperatingWindow, true);
  assert.equal(recifeClock(at2225).autoShift, 'night');

  const at2235 = Date.UTC(2026, 11, 8, 1, 35, 0);
  assert.equal(recifeClock(at2235).inOperatingWindow, false);
});

test('Anti-spoofing rejects off-route home GPS, weak accuracy, and impossible teleport jumps', () => {
  const prepared = prepareLoopRoute();
  const now = Date.now();

  const offRoute = validateBeaconFix(
    prepared,
    null,
    { deviceId: 'troll1', lat: -8.1201, lng: -34.9012, accuracy: 15 },
    [],
    now
  );
  assert.equal(offRoute.accepted, false);
  assert.equal(offRoute.status, 'off_route');

  const weak = validateBeaconFix(
    prepared,
    null,
    { deviceId: 'user1', lat: -8.017458, lng: -34.950208, accuracy: 150 },
    [],
    now
  );
  assert.equal(weak.accepted, false);
  assert.equal(weak.status, 'weak_gps');

  const p1 = pointAtDistance(prepared, 300);
  const r1 = validateBeaconFix(
    prepared,
    null,
    { deviceId: 'rider1', lat: p1.lat, lng: p1.lng, accuracy: 12 },
    [],
    now
  );
  assert.equal(r1.accepted, true);
  assert.equal(r1.status, 'checking');

  const p2 = pointAtDistance(prepared, 420);
  const r2 = validateBeaconFix(
    prepared,
    r1.session,
    { deviceId: 'rider1', lat: p2.lat, lng: p2.lng, accuracy: 12 },
    [],
    now + 20_000
  );
  assert.equal(r2.accepted, true);
  assert.equal(r2.status, 'verified');

  const pJump = pointAtDistance(prepared, 2400);
  const rJump = validateBeaconFix(
    prepared,
    r2.session,
    { deviceId: 'rider1', lat: pJump.lat, lng: pJump.lng, accuracy: 10 },
    [],
    now + 22_000
  );
  assert.equal(rJump.accepted, false);
  assert.equal(rJump.status, 'jump');
});

test('Peer confirmations boost sighting confidence and compute ETAs around loop', () => {
  const prepared = prepareLoopRoute();
  const now = Date.now();
  const snap1 = computeBusSnapshot(
    prepared,
    {
      sightings: [
        { id: 'sg1', stopId: 'cegoe', stopName: 'CEGOE', status: 'passou', crowding: 'tranquilo', deviceId: 'a', nickname: 'Ana', ts: now - 60_000, confirmations: [] }
      ],
      beacons: [],
      ondePings: [{ id: 'o1', stopId: 'prefeitura', stopName: 'Prefeitura do Campus', deviceId: 'b', nickname: 'Beto', ts: now - 30_000 }],
      alerts: [],
      contributors: {}
    },
    now
  );
  const snap2 = computeBusSnapshot(
    prepared,
    {
      sightings: [
        { id: 'sg1', stopId: 'cegoe', stopName: 'CEGOE', status: 'passou', crowding: 'tranquilo', deviceId: 'a', nickname: 'Ana', ts: now - 60_000, confirmations: ['b', 'c'] }
      ],
      beacons: [],
      ondePings: [],
      alerts: [],
      contributors: {}
    },
    now
  );

  assert.equal(snap1.bus.source, 'sighting');
  assert.equal(snap1.bus.movementState, 'moving');
  assert.ok(snap2.bus.confidence > snap1.bus.confidence, 'Confirmations must increase confidence');
  assert.equal(snap1.onde.totalWaiting, 1);
  const prefStop = snap1.stops.find(s => s.id === 'prefeitura');
  assert.ok(prefStop.etaMin >= 1 && prefStop.etaMin <= 60, `Expected realistic ETA <= 60 min, got ${prefStop.etaMin}`);
});

test('10-minute stop dwell anchors "parado" sightings without false movement and tolerates stop waits in GPS beacon', () => {
  const prepared = prepareLoopRoute();
  const cegoe = prepared.stops.find(s => s.id === 'cegoe');
  const now = Date.now();

  // 1. Sighting "parado" at 4 min stays strictly anchored at CEGOE with movementState = 'stopped'
  const snapStopped = computeBusSnapshot(
    prepared,
    {
      sightings: [
        { id: 'sg_stop', stopId: 'cegoe', stopName: 'CEGOE', status: 'parado', crowding: 'tranquilo', deviceId: 'u1', nickname: 'Ana', ts: now - 4 * 60_000, confirmations: [] }
      ],
      beacons: [],
      ondePings: [],
      alerts: [],
      contributors: {}
    },
    now
  );
  assert.equal(snapStopped.bus.movementState, 'stopped');
  assert.equal(snapStopped.bus.s, cegoe.s, 'Stopped bus must remain strictly anchored at the reported stop');
  assert.equal(snapStopped.bus.estWaitLeftMin, 6);

  // 2. After 11 min (> 10 min default stop wait), transitions to 'uncertain' instead of pretending to be live moving
  const snapUncertain = computeBusSnapshot(
    prepared,
    {
      sightings: [
        { id: 'sg_old', stopId: 'cegoe', stopName: 'CEGOE', status: 'parado', crowding: 'tranquilo', deviceId: 'u1', nickname: 'Ana', ts: now - 11 * 60_000, confirmations: [] }
      ],
      beacons: [],
      ondePings: [],
      alerts: [],
      contributors: {}
    },
    now
  );
  assert.equal(snapUncertain.bus.movementState, 'uncertain');

  // 3. GPS beacon parked at a stop is accepted up to 12 min (e.g., 8 min wait) and paused past 12 min (13 min)
  const firstFix = validateBeaconFix(
    prepared,
    null,
    { deviceId: 'rider_wait', lat: cegoe.lat, lng: cegoe.lng, accuracy: 10 },
    [],
    now
  );
  assert.equal(firstFix.accepted, true);
  assert.equal(firstFix.session.isStopped, true);

  const wait8Min = validateBeaconFix(
    prepared,
    firstFix.session,
    { deviceId: 'rider_wait', lat: cegoe.lat, lng: cegoe.lng, accuracy: 10 },
    [],
    now + 8 * 60_000
  );
  assert.equal(wait8Min.accepted, true, '8-minute wait at a stop must be accepted');
  assert.equal(wait8Min.session.isStopped, true);

  const wait13Min = validateBeaconFix(
    prepared,
    wait8Min.session,
    { deviceId: 'rider_wait', lat: cegoe.lat, lng: cegoe.lng, accuracy: 10 },
    [],
    now + 13 * 60_000
  );
  assert.equal(wait13Min.accepted, false, '13-minute stall at a stop must pause transmission');
  assert.equal(wait13Min.status, 'paused');
});

test('End-to-end HTTP API handles sighting, ramp status, shift switching (10 day / 8 night), and internal route editor', async () => {
  const tmpFile = path.join(os.tmpdir(), `circular-ufrpe-test-${Date.now()}.json`);
  const app = createCircularServer({ dataFile: tmpFile, persistRouteFile: false, port: 0 });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const h = await fetch(`${base}/api/health`).then(r => r.json());
    assert.equal(h.ok, true);

    // Changing the shift for EVERYONE is an admin action (students preview it locally via GET ?shift=)
    const anonShift = await fetch(`${base}/api/shift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'night' })
    });
    assert.equal(anonShift.status, 403);
    const preview = await fetch(`${base}/api/state?shift=night`).then(r => r.json());
    assert.equal(preview.schedule.shift, 'night');

    // Night shift (19h-22h30): 9 active stops (keeps Ciência Florestal & Prefeitura!), Zootecnia & Pesca closed
    const nightRes = await fetch(`${base}/api/shift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'night', adminKey: app.adminKey })
    }).then(r => r.json());
    assert.equal(nightRes.ok, true);
    assert.equal(nightRes.snapshot.schedule.shift, 'night');
    assert.equal(nightRes.snapshot.stops.length, 9);
    assert.equal(nightRes.snapshot.stops[8].id, 'prefeitura');
    assert.equal(nightRes.snapshot.schedule.closedStops.length, 2);

    // Evening transition (18h-19h): 10 active stops (Zootecnia, Ciência Florestal & Prefeitura stay open; Pesca closes at 18h)
    const eveningPreview = await fetch(`${base}/api/state?shift=evening`).then(r => r.json());
    assert.equal(eveningPreview.schedule.shift, 'evening');
    assert.equal(eveningPreview.stops.length, 10);
    assert.equal(eveningPreview.stops[0].id, 'zootecnia');
    assert.deepEqual(eveningPreview.schedule.closedStops.map(s => s.id), ['pesca']);

    // Legacy saved route migration: Pesca without closesAtHour still closes at 18h after migrateState
    const { createApiCore } = await import('../lib/core.mjs');
    const core = createApiCore();
    const legacyStops = UFRPE_STOPS.map(({ closesAtHour: _ignored, ...s }) => ({ ...s }));
    const migrated = core.migrateState({
      route: { campus: {}, stops: legacyStops, dayPolyline: UFRPE_LOOP_POLYLINE, nightPolyline: UFRPE_NIGHT_POLYLINE }
    });
    const migratedEvening = core.snapshot(migrated, Date.now(), 'evening');
    assert.deepEqual(migratedEvening.schedule.closedStops.map(s => s.id), ['pesca']);
    assert.equal(migratedEvening.stops.length, 10);

    // Day shift (07h-18h): 11 active stops, 0 closed
    const dayRes = await fetch(`${base}/api/shift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'day', adminKey: app.adminKey })
    }).then(r => r.json());
    assert.equal(dayRes.snapshot.schedule.shift, 'day');
    assert.equal(dayRes.snapshot.stops.length, 11);
    assert.equal(dayRes.snapshot.stops[10].id, 'prefeitura');
    assert.equal(dayRes.snapshot.schedule.closedStops.length, 0);

    // Sighting with wheelchair ramp status
    const sightRes = await fetch(`${base}/api/sighting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_joao',
        nickname: 'João RU',
        stopId: 'reitoria',
        status: 'passou',
        crowding: 'enchendo',
        accessibility: 'rampa_ok'
      })
    }).then(r => r.json());
    assert.equal(sightRes.ok, true);
    assert.equal(sightRes.snapshot.bus.accessibility, 'rampa_ok');

    // Confirm sighting
    const confRes = await fetch(`${base}/api/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_ana', nickname: 'Ana BCC', sightingId: sightRes.sighting.id })
    }).then(r => r.json());
    assert.equal(confRes.ok, true);
    assert.equal(confRes.confirmations, 1);

    // Waze bilateral dismiss ("Já saiu") on a parked sighting
    const parkRes = await fetch(`${base}/api/sighting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_lucas',
        nickname: 'Lucas Agro',
        stopId: 'cegoe',
        status: 'parado',
        crowding: 'tranquilo'
      })
    }).then(r => r.json());
    assert.equal(parkRes.snapshot.bus.movementState, 'stopped');

    const dismRes = await fetch(`${base}/api/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_maria', nickname: 'Maria Vet', sightingId: parkRes.sighting.id })
    }).then(r => r.json());
    assert.equal(dismRes.ok, true);
    assert.equal(dismRes.dismissals, 1);
    assert.equal(dismRes.snapshot.bus.departedByPeers, true);
    assert.equal(dismRes.snapshot.bus.movementState, 'moving');
    assert.ok(dismRes.snapshot.bus.confidence < parkRes.snapshot.bus.confidence, 'Dismissal must decay confidence');

    // Google Maps 1-tap post-trip feedback updates live crowding/ramp & anonymous history
    const fbRes = await fetch(`${base}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_bia',
        nickname: 'Bia Zootecnia',
        crowding: 'lotado',
        accessibility: 'rampa_indisponivel'
      })
    }).then(r => r.json());
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.xpEarned, 10);
    assert.equal(fbRes.snapshot.bus.crowding, 'lotado');
    assert.equal(fbRes.snapshot.bus.accessibility, 'rampa_indisponivel');
    assert.ok(fbRes.snapshot.historical.observedSamples >= 1);
  } finally {
    await app.stop();
    for (const f of [tmpFile, ...['.db', '.db-wal', '.db-shm'].map(x => tmpFile.replace(/\.json$/, x))]) fs.rmSync(f, { force: true });
  }
});

test('Uber Kalman 1D smooths GPS jitter, computes ETA confidence ranges, and Waze Trust Score weights reporters', () => {
  const prepared = prepareLoopRoute();
  // 1. Kalman 1D reduces noisy ±30m GPS jitter along the campus loop
  let kf = kalmanStep1D(null, 500, 0, 25, prepared.length);
  const noisyOffsets = [28, -26, 24, -22, 18, -15];
  let rawErrSum = 0;
  let kfErrSum = 0;
  for (let i = 1; i <= noisyOffsets.length; i++) {
    const trueS = 500 + i * 24; // steady 4 m/s (14.4 km/h) every 6s
    const measS = trueS + noisyOffsets[i - 1];
    kf = kalmanStep1D(kf, measS, 6, 28, prepared.length);
    rawErrSum += Math.abs(measS - trueS);
    kfErrSum += Math.abs(kf.s - trueS);
  }
  assert.ok(kfErrSum < rawErrSum, `Kalman error (${kfErrSum.toFixed(1)}) should be lower than raw jitter (${rawErrSum.toFixed(1)})`);
  assert.ok(kf.v > 1.5 && kf.v < 8, `Expected realistic smoothed velocity m/s, got ${kf.v}`);

  // 2. Waze silent Trust Score rewards reliable peers and dampens repeatedly contradicted accounts
  const trusted = computeTrustScore({ confirmedCount: 6, dismissedCount: 0 });
  const neutral = computeTrustScore(null);
  const unreliable = computeTrustScore({ confirmedCount: 0, dismissedCount: 5 });
  assert.ok(trusted > neutral && neutral === 1.0 && unreliable < 0.65);

  // 3. Cold-start snapshot carries Google Maps historical pattern without faking live bus, and ETA range on active bus
  const now = Date.UTC(2026, 11, 10, 15, 10, 0); // Thursday 12:10 Recife (RU lunch peak!)
  const coldSnap = computeBusSnapshot(prepared, { sightings: [], beacons: [], ondePings: [], alerts: [], contributors: {} }, now);
  assert.equal(coldSnap.bus.source, 'unknown');
  assert.equal(coldSnap.historical.typicalCrowding, 'lotado');
  assert.match(coldSnap.historical.summary, /almoço|RU/i);

  const liveSnap = computeBusSnapshot(
    prepared,
    {
      sightings: [
        { id: 'sg_rng', stopId: 'cegoe', stopName: 'CEGOE', status: 'parado', crowding: 'enchendo', deviceId: 'ok1', nickname: 'Pedro', ts: now - 60_000, confirmations: [], dismissals: [] }
      ],
      beacons: [],
      ondePings: [],
      alerts: [],
      contributors: {}
    },
    now
  );
  const reitoria = liveSnap.stops.find(s => s.id === 'reitoria');
  assert.ok(reitoria.etaMinLow >= 1 && reitoria.etaMinLow <= reitoria.etaMin && reitoria.etaMinHigh >= reitoria.etaMin);
  assert.match(reitoria.etaRangeLabel, /^\d+–\d+$/);
});

test('Optional UFRPE student account migrates guest points, tracks Score, and redeems rewards with verifiable vouchers without lowering XP', async () => {
  const tmpFile = path.join(os.tmpdir(), `circular-ufrpe-auth-test-${Date.now()}.json`);
  const app = createCircularServer({ dataFile: tmpFile, port: 0, exposeDevCodes: true, logger: { log() {}, error() {} } });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Earn guest points before creating an account (15 + 10 = 25 pts)
    await fetch(`${base}/api/sighting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_guest_ufrpe', nickname: 'Visitante', stopId: 'cegoe', status: 'parado' })
    });
    await fetch(`${base}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_guest_ufrpe', nickname: 'Visitante', crowding: 'tranquilo' })
    });

    // 2. Register @ufrpe.br account -> migrates 25 guest pts + 20 welcome bonus = 45 pts (badge only after e-mail check)
    const reg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'dev_guest_ufrpe',
        nickname: 'Ana Rural',
        email: 'ana.silva@ufrpe.br',
        course: 'Ciência da Computação',
        password: 'segredo123'
      })
    }).then(r => r.json());
    assert.equal(reg.ok, true);
    assert.ok(reg.token);
    assert.equal(reg.needsVerification, true);
    assert.equal(reg.account.isUfrpeEmail, false, 'Unverified e-mail must NOT get the UFRPE seal');
    assert.ok(!reg.account.badges.includes('🎓 UFRPE'));
    assert.equal(reg.account.xp, 45);
    assert.equal(reg.account.pointsBalance, 45);

    const wrongCode = await fetch(`${base}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: reg.token, code: reg.devCode === '000000' ? '111111' : '000000' })
    });
    assert.equal(wrongCode.status, 400);
    const verified = await fetch(`${base}/api/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: reg.token, code: reg.devCode })
    }).then(r => r.json());
    assert.equal(verified.ok, true);
    assert.equal(verified.account.isUfrpeEmail, true);
    assert.ok(verified.account.badges.includes('🎓 UFRPE'));

    // 3. Wrong password rejected, valid login accepted
    const badLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ana.silva@ufrpe.br', password: 'errada' })
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_other_phone', email: 'ana.silva@ufrpe.br', password: 'segredo123' })
    }).then(r => r.json());
    assert.equal(goodLogin.ok, true);
    const token = goodLogin.token;

    // 4. Insufficient balance blocked before reaching 80 pts
    const failRedeem = await fetch(`${base}/api/rewards/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, rewardId: 'selo_transrural' })
    });
    assert.equal(failRedeem.status, 400);

    // 5. Earn enough points (alert +12, onde +3, plus 2 different devices/actions -> reach >= 80 pts)
    for (const dev of ['dev_other_phone', 'dev_guest_ufrpe']) {
      await fetch(`${base}/api/alert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: dev, accountToken: token, kind: 'normalizou', stopId: 'cegoe' })
      });
    }
    await fetch(`${base}/api/sighting`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_other_phone', accountToken: token, stopId: 'reitoria', status: 'parado' })
    });
    const meBefore = await fetch(`${base}/api/account/me`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token })
    }).then(r => r.json());
    assert.ok(meBefore.account.pointsBalance >= 80, `Expected >= 80 pts, got ${meBefore.account.pointsBalance}`);
    const xpBefore = meBefore.account.xp;
    const balBefore = meBefore.account.pointsBalance;

    // 6. Redeem 80-pt badge -> balance drops by 80, lifetime XP stays unchanged, verifiable voucher emitted!
    const red = await fetch(`${base}/api/rewards/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, rewardId: 'selo_transrural' })
    }).then(r => r.json());
    assert.equal(red.ok, true);
    assert.match(red.redemption.code, /^ONDE-UFRPE-[A-F0-9]{4}-[A-F0-9]{4}$/);
    assert.equal(red.account.xp, xpBefore, 'Redeeming rewards must never reduce lifetime XP!');
    assert.equal(red.account.pointsBalance, balBefore - 80);
    assert.ok(red.account.badges.includes('🏅 Embaixador'));

    // 7. Route editing MUST be 403 Forbidden for guests and regular students, and allowed ONLY for Admins!
    const sampleStops = UFRPE_STOPS.slice(0, 3);
    const guestRouteResp = await fetch(`${base}/api/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stops: sampleStops })
    });
    assert.equal(guestRouteResp.status, 403, 'Guests must receive 403 on POST /api/route');

    const studentRouteResp = await fetch(`${base}/api/route/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, stops: sampleStops })
    });
    assert.equal(studentRouteResp.status, 403, 'Regular students must receive 403 on POST /api/route/preview');

    const wrongKeyResp = await fetch(`${base}/api/admin/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, adminKey: 'CHAVE-ERRADA' })
    });
    assert.equal(wrongKeyResp.status, 403, 'Wrong admin key must be rejected with 403');

    const unlockRes = await fetch(`${base}/api/admin/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, adminKey: app.adminKey })
    }).then(r => r.json());
    assert.equal(unlockRes.ok, true);
    assert.equal(unlockRes.account.isAdmin, true);

    const adminPreviewRes = await fetch(`${base}/api/route/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: token, stops: sampleStops })
    }).then(r => r.json());
    assert.equal(adminPreviewRes.ok, true, 'Verified Admin must be able to preview/edit routes');

    // 8. Direct Admin login works even while logged out (no student account needed!)
    const directAdmin = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'dev_coord', adminKey: app.adminKey })
    }).then(r => r.json());
    assert.equal(directAdmin.ok, true);
    assert.ok(directAdmin.token);
    assert.equal(directAdmin.account.isAdmin, true);

    // 9. Registration rejects profanity, absurd gibberish, and mismatched @ufrpe.br names
    const badProfane = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'Cuzão 123', email: 'teste@gmail.com', password: 'password123' })
    });
    assert.equal(badProfane.status, 400);

    const badMismatch = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'Zezinho Maluco', email: 'joao.silva@ufrpe.br', password: 'password123' })
    }).then(r => r.json());
    assert.ok(badMismatch.error && badMismatch.suggestedName === 'Joao Silva');
  } finally {
    await app.stop();
    const keyFile = path.join(path.dirname(tmpFile), 'admin.key');
    for (const f of [tmpFile, ...['.db', '.db-wal', '.db-shm'].map(x => tmpFile.replace(/\.json$/, x))]) fs.rmSync(f, { force: true });
    if (fs.existsSync(keyFile)) fs.unlinkSync(keyFile);
  }
});

test('Name moderation blocks profanity/obfuscation/impersonation while allowing real Brazilian & UFRPE names', () => {
  // Real Brazilian names & UFRPE departments (zero false positives!)
  for (const okName of ['Igor Santos', 'Ana · Computação', 'Paula Cunha', 'João - Aquicultura', 'Lucas Zootecnia', 'Maria Clara']) {
    assert.equal(validateDisplayName(okName).ok, true, `Should allow legitimate name: ${okName}`);
  }

  // Profanity, leetspeak, spaced tricks, gibberish & impersonation (must block!)
  for (const badName of ['Porra', 'p0rr4', 'c u z a o', 'Caralho', 'asdfghj', 'aaaaaaa', 'Reitoria', 'Admin Oficial', 'http://spam.com', 'FDP']) {
    assert.equal(validateDisplayName(badName).ok, false, `Should reject inappropriate/absurd name: ${badName}`);
  }

  // Institutional @ufrpe.br pairing
  assert.equal(deriveInstitutionalName('igor.santos@ufrpe.br'), 'Igor Santos');
  assert.equal(validateDisplayName('Igor Santos', { email: 'igor.santos@ufrpe.br' }).ok, true);
  assert.equal(validateDisplayName('Zoeira Total', { email: 'igor.santos@ufrpe.br' }).ok, false);
});
