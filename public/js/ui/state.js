// Onde? — Circular UFRPE · Mutable UI state shared by every module (S.*)
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { prepareLoopRoute } from '../../shared/geo-engine.js';
import { UFRPE_LOOP_POLYLINE, UFRPE_STOPS } from '../../shared/ufrpe-route.js';
import { loadMyStop } from '../sync.js';

export const S = {};

S.activeStops = UFRPE_STOPS.map(s => ({ ...s }));
S.allRouteStops = UFRPE_STOPS.map(s => ({ ...s }));
S.closedRouteStops = [];
S.activePolyline = UFRPE_LOOP_POLYLINE.map(p => [...p]);
S.prepared = prepareLoopRoute(S.activePolyline, S.activeStops);
S.activeRouteSignature = '';

S.snapshot = null;
S.myStopId = loadMyStop();
S.selectedModalStop = S.myStopId;
S.selectedStatus = 'parado';
S.selectedCrowd = 'tranquilo';
S.selectedRamp = '';
S.selectedAlertKind = 'quebrou';
S._viewMode = 'map'; // 'map' | 'line' (kept for future view-specific logic)
S.lastAnnouncedSightingId = null;
S.lastApproachingAnnouncedAt = 0;

// Map handles
S.map = null;
S.routeHaloLine = null;
S.routeMainLine = null;
S.stopMarkers = new Map();
S.closedMarkers = [];
S.busMarker = null;
S.userMarker = null;
S.busVisualS = null;
S.busGlideRaf = null;

// Waze proximity prompt + Google Maps post-trip feedback + adaptive GPS battery state
S.lastUserCoords = null;
export const dismissedWazePrompts = new Set();
S.postTripCrowd = '';
S.postTripRamp = '';

// Interactive Route & Stop Editor state
S.isEditingRoute = false;
S.draftStops = [];
S.draftMarkers = [];
S.draftLine = null;

// GPS beacon state
S.beaconWatchId = null;
S.lastBeaconSentAt = 0;
S.beaconStartedAt = 0;
S.beaconManualEco = false;
S.batteryLow = false;
S.batteryLevelPct = null;

// Student account & interactive guided tour state
S.currentAccount = null;
S.tourStepIdx = 0;
S.tourActive = false;
