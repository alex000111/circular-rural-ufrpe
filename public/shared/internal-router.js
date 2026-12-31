// 100% Internal UFRPE Campus Dois Irmãos Router (Transrural + internal campus lanes)
// Runs completely offline with zero external OSRM calls and NEVER routes onto Rua Manuel de Medeiros (secondary).

import { UFRPE_INTERNAL_GRAPH } from './ufrpe-campus-roads.js';

const DEG_TO_RAD = Math.PI / 180;

function haversine(a, b) {
  const dLat = (b[0] - a[0]) * DEG_TO_RAD;
  const dLng = (b[1] - a[1]) * DEG_TO_RAD;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * DEG_TO_RAD) * Math.cos(b[0] * DEG_TO_RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(x));
}

// Build adjacency list once (bidirectional campus lanes + directed one-way loops like Pesca back-contour)
const graphNodes = UFRPE_INTERNAL_GRAPH.nodes;
const adj = Array.from({ length: graphNodes.length }, () => []);
for (const [u, v, w] of UFRPE_INTERNAL_GRAPH.edges) {
  adj[u].push([v, w]);
  adj[v].push([u, w]);
}
for (const [u, v, w] of UFRPE_INTERNAL_GRAPH.directedEdges || []) {
  adj[u].push([v, w]);
}

function nearestInternalNode(lat, lng) {
  let bestIdx = 0;
  let bestDist = Infinity;
  const target = [lat, lng];
  for (let i = 0; i < graphNodes.length; i++) {
    const d = haversine(target, graphNodes[i]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, dist: bestDist };
}

function shortestPath(startIdx, endIdx) {
  const n = graphNodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);
  dist[startIdx] = 0;

  // Simple priority array (n ~ 500 -> runs in < 1.5 ms)
  const queue = [[0, startIdx]];
  while (queue.length > 0) {
    let minI = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i][0] < queue[minI][0]) minI = i;
    }
    const [curD, u] = queue.splice(minI, 1)[0];
    if (visited[u]) continue;
    visited[u] = 1;
    if (u === endIdx) break;

    for (const [v, w] of adj[u]) {
      const nd = curD + w;
      if (nd < dist[v]) {
        dist[v] = nd;
        prev[v] = u;
        queue.push([nd, v]);
      }
    }
  }

  if (!Number.isFinite(dist[endIdx])) return null;
  const coords = [];
  let cur = endIdx;
  while (cur !== -1) {
    coords.push(graphNodes[cur]);
    cur = prev[cur];
  }
  coords.reverse();
  return { dist: dist[endIdx], coords };
}

/**
 * Computes a closed loop polyline across the supplied stops strictly using UFRPE internal roads (Transrural).
 */
export function routeInternalCampusLoop(stops) {
  if (!Array.isArray(stops) || stops.length < 2) {
    return { polyline: [], snapped: false, totalMeters: 0 };
  }

  const poly = [];
  let totalMeters = 0;
  let allInternal = true;

  for (let i = 0; i < stops.length; i++) {
    const a = stops[i];
    const b = stops[(i + 1) % stops.length];
    const na = nearestInternalNode(a.lat, a.lng);
    const nb = nearestInternalNode(b.lat, b.lng);

    // If a point is inside/near campus (< 220m of an internal campus road), route strictly on internal graph
    if (na.dist <= 220 && nb.dist <= 220) {
      if (na.idx === nb.idx) {
        if (poly.length === 0) poly.push([graphNodes[na.idx][0], graphNodes[na.idx][1]]);
        continue;
      }
      const res = shortestPath(na.idx, nb.idx);
      if (res && res.coords.length >= 2) {
        totalMeters += res.dist;
        for (let k = 0; k < res.coords.length; k++) {
          if (poly.length > 0 && k === 0) continue;
          poly.push([res.coords[k][0], res.coords[k][1]]);
        }
        continue;
      }
    }

    // Fallback straight segment only if stop is far outside campus boundaries
    allInternal = false;
    totalMeters += haversine([a.lat, a.lng], [b.lat, b.lng]);
    if (poly.length === 0) poly.push([a.lat, a.lng]);
    poly.push([b.lat, b.lng]);
  }

  return {
    polyline: poly,
    snapped: allInternal,
    totalMeters: Math.round(totalMeters)
  };
}
