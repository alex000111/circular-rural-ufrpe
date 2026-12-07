import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  UFRPE_STOPS,
  UFRPE_LOOP_POLYLINE,
  UFRPE_NIGHT_POLYLINE
} from '../public/shared/ufrpe-route.js';
import {
  prepareLoopRoute,
  projectToRoute,
  pointAtDistance,
  recifeClock,
  partitionStopsByShift,
  validateBeaconFix,
  computeBusSnapshot
} from '../public/shared/geo-engine.js';
import { routeInternalCampusLoop } from '../public/shared/internal-router.js';
import { createCircularServer } from '../server.mjs';

test('UFRPE internal route has 10 day stops (with Stop 10 Prefeitura) and 8 night stops, straight CEGOE, Agricultora aligned, Pesca loop, and DLCH return', () => {
  const preparedDay = prepareLoopRoute(UFRPE_LOOP_POLYLINE, UFRPE_STOPS);
  assert.equal(preparedDay.stops.length, 10);
  assert.equal(preparedDay.stops[9].id, 'prefeitura', 'Stop 10 must be Prefeitura do Campus');
  assert.ok(preparedDay.length > 4200 && preparedDay.length < 5100, `Unexpected day length: ${preparedDay.length}`);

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

  // 4. Night shift keeps 8 stops (including Prefeitura) and drops Zootecnia & Pesca
  const nightPart = partitionStopsByShift(UFRPE_STOPS, 'night');
  assert.equal(nightPart.activeStops.length, 8);
  assert.equal(nightPart.activeStops[7].id, 'prefeitura');
  assert.equal(nightPart.closedStops.length, 2);
  assert.deepEqual(nightPart.closedStops.map(s => s.id).sort(), ['pesca', 'zootecnia']);

  // 5. Night return Prefeitura -> CEGOE follows the west-of-DLCH / P / CENAPESQ red line (passes west of -34.9500 around DLCH lat -8.0190)
  const nightFollowsDlch = UFRPE_NIGHT_POLYLINE.some(([lat, lng]) => lat < -8.0182 && lat > -8.0203 && lng < -34.9498);
  assert.equal(nightFollowsDlch, true, 'Night return Prefeitura -> CEGOE must follow Rua Esperança -> Transrural -> west of DLCH -> P -> CEGOE');

  const preparedNight = prepareLoopRoute(UFRPE_NIGHT_POLYLINE, nightPart.activeStops);
  assert.ok(preparedNight.length < preparedDay.length, 'Night loop must be shorter without Zootecnia & Pesca');

  const reRoutedDay = routeInternalCampusLoop(UFRPE_STOPS);
  assert.equal(reRoutedDay.snapped, true);
  assert.equal(reRoutedDay.polyline.some(([lat, lng]) => lat < -8.0195 && lng > -34.9437), true);
});

test('Recife clock operates 07:00-22:30 and switches automatically from day to night at 19:00', () => {
  const at0700 = Date.UTC(2026, 11, 7, 10, 0, 0);
  assert.equal(recifeClock(at0700).inOperatingWindow, true);
  assert.equal(recifeClock(at0700).autoShift, 'day');

  const at1859 = Date.UTC(2026, 11, 7, 21, 59, 0);
  assert.equal(recifeClock(at1859).inOperatingWindow, true);
  assert.equal(recifeClock(at1859).autoShift, 'day');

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

    // Night shift (19h-22h30): 8 active stops (keeps Prefeitura!), Zootecnia & Pesca closed
    const nightRes = await fetch(`${base}/api/shift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'night' })
    }).then(r => r.json());
    assert.equal(nightRes.ok, true);
    assert.equal(nightRes.snapshot.schedule.shift, 'night');
    assert.equal(nightRes.snapshot.stops.length, 8);
    assert.equal(nightRes.snapshot.stops[7].id, 'prefeitura');
    assert.equal(nightRes.snapshot.schedule.closedStops.length, 2);

    // Day shift (07h-19h): 10 active stops, 0 closed
    const dayRes = await fetch(`${base}/api/shift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'day' })
    }).then(r => r.json());
    assert.equal(dayRes.snapshot.schedule.shift, 'day');
    assert.equal(dayRes.snapshot.stops.length, 10);
    assert.equal(dayRes.snapshot.stops[9].id, 'prefeitura');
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
  } finally {
    await app.stop();
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});
