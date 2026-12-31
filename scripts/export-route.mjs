// Copies the route saved by the admin editor (data/live-state.db or data/live-state.json → state.route)
// into public/shared/ufrpe-route.js, so the next APK / offline build ships the updated stops.
// Usage: npm run export-route [-- caminho/do/live-state.json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStorage } from '../lib/storage.mjs';
import { createApiCore } from '../lib/core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stateFile = path.resolve(process.argv[2] || path.join(root, 'data', 'live-state.json'));
const routeFile = path.join(root, 'public', 'shared', 'ufrpe-route.js');

const store = openStorage({ dataFile: stateFile });
const raw = store.load();
store.close();
const state = createApiCore().migrateState(raw);
const cfg = state?.route;
if (!cfg?.stops?.length) {
  console.error('Nenhuma rota editada encontrada em', store.file || stateFile);
  process.exit(1);
}
const campus = {
  ...cfg.campus,
  operatingHours: {
    startHour: 7,
    startMin: 0,
    pescaEndHour: 18,
    pescaEndMin: 0,
    dayRouteEndHour: 19,
    dayRouteEndMin: 0,
    endHour: 22,
    endMin: 30,
    ...(cfg.campus?.operatingHours || {})
  }
};
const content =
  `// 100% internal UFRPE Campus Dois Irmãos (Transrural) route geometry — exported from the admin editor\n` +
  `// Day: ${Math.round(campus.loopDistanceMeters || 0)} m (${cfg.dayPolyline.length} pts) · Evening: ${(cfg.eveningPolyline || cfg.dayPolyline).length} pts · Night: ${cfg.nightPolyline.length} pts\n\n` +
  `export const UFRPE_CAMPUS = ${JSON.stringify(campus, null, 2)};\n\n` +
  `export const UFRPE_STOPS = ${JSON.stringify(cfg.stops, null, 2)};\n\n` +
  `export const UFRPE_LOOP_POLYLINE = ${JSON.stringify(cfg.dayPolyline)};\n\n` +
  `export const UFRPE_EVENING_POLYLINE = ${JSON.stringify(cfg.eveningPolyline || cfg.dayPolyline)};\n\n` +
  `export const UFRPE_NIGHT_POLYLINE = ${JSON.stringify(cfg.nightPolyline)};\n`;
fs.writeFileSync(routeFile, content, 'utf8');
console.log(`Rota exportada para ${path.relative(root, routeFile)} (${cfg.stops.length} paradas).`);
