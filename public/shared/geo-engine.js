// Shared geospatial, route-matching, anti-spoofing, and crowdsourced fusion engine
// Clean-room implementation for Circular Rural (UFRPE - Campus Dois Irmãos)
// Used identically on the Node/Netlify backend and the PWA offline fallback.

import { UFRPE_CAMPUS, UFRPE_STOPS, UFRPE_LOOP_POLYLINE } from './ufrpe-route.js';
import { publicIdFor } from './pid.js';

export { publicIdFor };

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
  MAX_BEACON_SLOTS: 6,
  BEACON_TTL_MS: 55 * 1000,
  SIGHTING_TTL_MS: 35 * 60 * 1000,
  ONDE_TTL_MS: 12 * 60 * 1000,
  ALERT_TTL_MS: 40 * 60 * 1000,
  CONFIRM_WINDOW_MS: 10 * 60 * 1000
};

export const XP_RULES = {
  sighting: 15,
  confirm: 8,
  dismiss: 6,
  feedback: 10,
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

// =========================================================================
// Institutional Name Pairing (@ufrpe.br) & Strict Profanity / Anti-Troll Filter
// =========================================================================
const BLOCKED_EXACT_WORDS = new Set([
  'cu', 'cus', 'cuzao', 'cuzona', 'cuzinho', 'cuzinha',
  'puta', 'puto', 'putas', 'putos', 'putaria', 'putinha', 'putao', 'fdp', 'pqp', 'vsf', 'vtnc', 'tnc', 'krl', 'crl', 'kct', 'pnc',
  'porra', 'caralho', 'karalho', 'carai', 'cacete', 'kacete', 'buceta', 'boceta', 'xoxota', 'xereca', 'xota', 'perereca',
  'piroca', 'pika', 'pica', 'rola', 'pau', 'pinto', 'penis', 'vagina', 'boquete', 'punheta', 'siririca', 'gozar', 'gozo', 'sexo', 'anal', 'orgia', 'porn', 'porno', 'hentai', 'milf', 'nude', 'nudes',
  'merda', 'bosta', 'foda', 'foder', 'fuder', 'fodase', 'fudido', 'fodido', 'arrombado', 'arrombada', 'desgraca', 'desgracado',
  'viado', 'veado', 'bicha', 'boiola', 'sapatao', 'traveco', 'macaco', 'crioulo', 'nazista', 'nazi', 'hitler', 'facista', 'estupro', 'estuprador', 'pedofilo',
  'corno', 'corna', 'otario', 'otaria', 'idiota', 'imbecil', 'retardado', 'retardada', 'babaca', 'trouxa', 'vagabundo', 'vagabunda', 'piranha', 'vadia', 'safado', 'safada', 'pilantra', 'escroto', 'escrota', 'nojento', 'lixo',
  'fuck', 'fucker', 'shit', 'bitch', 'asshole', 'dick', 'cock', 'pussy', 'cunt', 'whore', 'slut', 'nigger', 'faggot',
  'teste', 'test', 'asdf', 'asdfg', 'qwerty', 'qwert', 'zxcv', 'aaaa', 'bbbb', 'xxxx', 'zzzz', 'kkkk', 'haha', 'hahaha', 'huehue', 'rsrs', 'bla', 'blabla', 'anonimo', 'semnome', 'ninguem', 'fulano', 'ciclano', 'beltrano', 'zoeira', 'troll', 'hacker'
]);

const BLOCKED_ROOT_PATTERNS = [
  /caralh/, /bucet/, /bocet/, /xoxot/, /xerec/, /piroc/, /punhet/, /boquet/, /arrombad/,
  /fod[aei]s/, /fud[ei]r/, /fudid/, /fodid/, /putari/, /putinh/, /cuzao/, /cuzinh/,
  /filhodaput/, /va[it]omarnoc/, /pau[n]?ocu/, /estupr/, /pedofil/, /nazist/, /hitler/,
  /vagabund/, /retardad/, /escrot/, /chupap/, /mamad/, /pinto[gs]/, /rola[s]?g/, /pika[gs]/,
  /asdf/, /qwert/, /zxcvb/, /hjkl/
];

const RESERVED_IMPERSONATION_WORDS = new Set([
  'admin', 'administrador', 'administradora', 'moderador', 'moderadora', 'reitor', 'reitoria',
  'motorista', 'oficial', 'sistema', 'suporte', 'staff', 'root', 'ceo', 'bot'
]);

function normalizeForModeration(str) {
  const leetMap = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };
  const stripped = String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[013457@$!]/g, ch => leetMap[ch] || ch);
  return stripped;
}

/**
 * Derives a clean, capitalized display name from an institutional @ufrpe.br email.
 * Example: "igor.santos@ufrpe.br" -> "Igor Santos"
 */
export function deriveInstitutionalName(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!/(@|\.)ufrpe\.br$/i.test(clean)) return '';
  const local = clean.split('@')[0] || '';
  const tokens = local
    .replace(/\d+$/g, '')
    .split(/[._-]+/)
    .map(t => t.replace(/[^a-zà-öø-ÿ]/gi, ''))
    .filter(t => t.length >= 2);
  if (tokens.length === 0) return '';
  const titled = tokens
    .slice(0, 3)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ')
    .slice(0, 24)
    .trim();
  return titled;
}

/**
 * Validates student display names against profanity, leetspeak/spaced obfuscation,
 * absurd gibberish, URLs, and institutional impersonation while preserving real Brazilian names & UFRPE courses.
 */
export function validateDisplayName(rawName, { email = '', allowAdminReserved = false } = {}) {
  const cleaned = String(rawName || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 3) {
    return { ok: false, error: 'Use um nome real com pelo menos 3 letras (ex.: Igor Santos).' };
  }
  if (cleaned.length > 24) {
    return { ok: false, error: 'O nome deve ter no máximo 24 caracteres.' };
  }
  if (/https?:\/\/|www\.|\.com|\.br|@|(\d{4,})/i.test(cleaned)) {
    return { ok: false, error: 'Não use links, arrobas ou sequências de números no nome.' };
  }
  // Allow only Latin letters (with PT-BR accents), spaces, dot, hyphen, middle dot, apostrophe
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ\s·.\-']*$/.test(cleaned)) {
    return { ok: false, error: 'Use apenas letras e espaços no nome (sem emojis, símbolos estranhos ou números).' };
  }
  // Must have at least 70% actual letters and no 4+ identical characters in a row
  const letterCount = (cleaned.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
  if (letterCount < 3 || letterCount / cleaned.replace(/\s/g, '').length < 0.75) {
    return { ok: false, error: 'Informe um nome legível (ex.: Maria Silva ou João · BCC).' };
  }
  if (/(.)\1{3,}/i.test(cleaned.replace(/\s/g, ''))) {
    return { ok: false, error: 'Evite letras repetidas em excesso no nome.' };
  }
  // Require at least one vowel and block keyboard-mashing consonant runs (5+ consonants in a row)
  if (!/[aeiouáéíóúâêîôûãõàü]/i.test(cleaned)) {
    return { ok: false, error: 'Informe um nome válido e pronunciável.' };
  }
  const normPlain = normalizeForModeration(cleaned);
  if (/[bcdfghjklmnpqrstvwxyz]{5,}/i.test(normPlain)) {
    return { ok: false, error: 'Informe um nome real legível (sem sequências aleatórias de teclas).' };
  }

  const norm = normalizeForModeration(cleaned);
  const words = norm.split(/[^a-z]+/).filter(Boolean);
  const collapsed = words.join('').replace(/(.)\1+/g, '$1');
  const fullJoined = words.join('');

  // Check each word (and single-letter spaced bypasses like "p u t a" -> fullJoined)
  for (const w of words) {
    const wCollapsed = w.replace(/(.)\1+/g, '$1');
    if (BLOCKED_EXACT_WORDS.has(w) || BLOCKED_EXACT_WORDS.has(wCollapsed)) {
      return { ok: false, error: 'Nome não permitido. Use seu nome real ou nome + curso (sem termos impróprios).' };
    }
    if (!allowAdminReserved && RESERVED_IMPERSONATION_WORDS.has(w)) {
      return { ok: false, error: `O termo "${w}" é reservado para a instituição/equipe do aplicativo.` };
    }
  }

  // Catch spaced-out single-character obfuscation (e.g. "p u t a", "c u z a o")
  const hasSingleCharRuns = words.filter(w => w.length === 1).length >= 3;
  if (hasSingleCharRuns && (BLOCKED_EXACT_WORDS.has(fullJoined) || BLOCKED_EXACT_WORDS.has(collapsed))) {
    return { ok: false, error: 'Nome não permitido. Use seu nome real sem termos impróprios.' };
  }
  if (BLOCKED_EXACT_WORDS.has(fullJoined) || BLOCKED_EXACT_WORDS.has(collapsed)) {
    return { ok: false, error: 'Nome não permitido. Use seu nome real sem termos impróprios.' };
  }

  for (const rx of BLOCKED_ROOT_PATTERNS) {
    if (rx.test(fullJoined) || rx.test(collapsed)) {
      return { ok: false, error: 'Nome não permitido pela política de convivência da UFRPE.' };
    }
  }

  // If institutional @ufrpe.br email has a clear name prefix (>= 3 letters), encourage/pair consistency
  const instName = deriveInstitutionalName(email);
  if (instName && words.length > 0) {
    const instTokens = normalizeForModeration(instName).split(/[^a-z]+/).filter(t => t.length >= 3);
    const nameTokens = words.filter(t => t.length >= 2);
    if (instTokens.length > 0) {
      const matchesInstitutional = instTokens.some(it =>
        nameTokens.some(nt => nt === it || nt.startsWith(it.slice(0, 3)) || it.startsWith(nt.slice(0, 3)))
      );
      if (!matchesInstitutional) {
        return {
          ok: false,
          suggestedName: instName,
          error: `Para contas @ufrpe.br, o nome precisa corresponder à sua conta institucional (sugestão: "${instName}").`
        };
      }
    }
  }

  return { ok: true, value: cleaned };
}

/**
 * Two-way rewards catalog ("Via de mão dupla") for Onde? — Circular UFRPE.
 * Clearly distinguishes immediately active community perks from UFRPE pilot/partner vouchers.
 */
export const REWARDS_CATALOG = [
  {
    id: 'selo_transrural',
    title: 'Selo "Embaixador da Transrural"',
    icon: '🏅',
    cost: 80,
    category: 'comunidade',
    tag: 'Ativo agora',
    repeatable: false,
    description: 'Exibe o selo exclusivo de Embaixador ao lado do seu nome no ranking Olheiros da Rural.'
  },
  {
    id: 'voto_roadmap',
    title: 'Sugestão Prioritária no App',
    icon: '📣',
    cost: 100,
    category: 'comunidade',
    tag: 'Ativo agora',
    repeatable: true,
    description: 'Envia uma ideia ou melhoria prioritária com destaque direto para a equipe do Onde? UFRPE.'
  },
  {
    id: 'moldura_ufrpe',
    title: 'Insígnia Ouro UFRPE no Perfil',
    icon: '✨',
    cost: 120,
    category: 'comunidade',
    tag: 'Ativo agora',
    repeatable: false,
    description: 'Desbloqueia a moldura especial Azul & Ouro da UFRPE no seu perfil de colaborador.'
  },
  {
    id: 'cafe_cantina',
    title: 'Vale Café / Lanche (Cantina Parceira)',
    icon: '☕',
    cost: 250,
    category: 'parceiros',
    tag: 'Voucher Piloto UFRPE',
    repeatable: true,
    description: 'Gera um código verificável para troca em cantinas/lanchonetes parceiras do Campus Dois Irmãos.'
  },
  {
    id: 'xerox_20',
    title: 'Pacote 20 Impressões / Cópias',
    icon: '📄',
    cost: 300,
    category: 'parceiros',
    tag: 'Voucher Piloto UFRPE',
    repeatable: true,
    description: 'Gera voucher de 20 impressões P&B em pontos de cópia / Diretórios Acadêmicos parceiros.'
  },
  {
    id: 'kit_adesivos',
    title: 'Kit Adesivos + Botton "Onde? UFRPE"',
    icon: '🚌',
    cost: 400,
    category: 'parceiros',
    tag: 'Voucher Piloto UFRPE',
    repeatable: true,
    description: 'Retire um kit exclusivo do projeto Onde? nos pontos de apoio da equipe no campus.'
  },
  {
    id: 'horas_acc',
    title: 'Certificado 10h Atividades Complementares (ACC)',
    icon: '📜',
    cost: 500,
    category: 'extensao',
    tag: 'Extensão UFRPE',
    repeatable: true,
    description: 'Gera comprovante verificável de colaboração contínua para solicitação de horas de extensão/ACC (sujeito a homologação na UFRPE).'
  }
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
 * Signed shortest delta along the closed loop from sA to sB in [-length/2, +length/2].
 */
export function signedLoopDelta(length, sA, sB) {
  let d = (((sB - sA) % length) + length) % length;
  if (d > length / 2) d -= length;
  return d;
}

/**
 * Uber-inspired 1D constant-velocity Kalman filter in route-distance space (s, v).
 * Filters noisy GPS multipath reflections from campus trees/buildings while tracking speed smoothly.
 */
export function kalmanStep1D(prevKalman, measS, dtSec, accuracyM, loopLength) {
  const sigmaMeas = Math.max(8, Math.min(80, Number(accuracyM) || 20));
  const R = sigmaMeas * sigmaMeas;

  if (!prevKalman || typeof prevKalman.s !== 'number' || dtSec <= 0 || dtSec > 180) {
    return {
      s: ((measS % loopLength) + loopLength) % loopLength,
      v: 0, // m/s along loop
      p00: R,
      p01: 0,
      p10: 0,
      p11: 9 // initial velocity variance (~3 m/s std)
    };
  }

  const dt = Math.max(0.5, Math.min(60, dtSec));
  // 1. Predict: x_pred = F * x
  const predS = ((prevKalman.s + prevKalman.v * dt) % loopLength + loopLength) % loopLength;
  const predV = Math.max(0, Math.min(20, prevKalman.v * 0.96)); // gentle drag toward realistic campus speed

  // Process noise Q (constant-acceleration model, sigmaA = 0.65 m/s^2)
  const qA = 0.65 * 0.65;
  const dt2 = dt * dt;
  const dt3 = dt2 * dt;
  const dt4 = dt2 * dt2;
  const q00 = 0.25 * dt4 * qA;
  const q01 = 0.5 * dt3 * qA;
  const q11 = dt2 * qA;

  // P_pred = F * P * F^T + Q
  const p00 = prevKalman.p00 + dt * (prevKalman.p10 + prevKalman.p01) + dt2 * prevKalman.p11 + q00;
  const p01 = prevKalman.p01 + dt * prevKalman.p11 + q01;
  const p10 = prevKalman.p10 + dt * prevKalman.p11 + q01;
  const p11 = prevKalman.p11 + q11;

  // 2. Innovation (shortest signed distance on the closed campus loop)
  const y = signedLoopDelta(loopLength, predS, measS);
  const S = p00 + R;
  const k0 = p00 / S;
  const k1 = p10 / S;

  // 3. Update state (clamp velocity to forward campus range 0..20 m/s)
  const nextS = ((predS + k0 * y) % loopLength + loopLength) % loopLength;
  const nextV = Math.max(0, Math.min(20, predV + k1 * y));

  return {
    s: nextS,
    v: +nextV.toFixed(3),
    p00: Math.max(4, (1 - k0) * p00),
    p01: (1 - k0) * p01,
    p10: p10 - k1 * p00,
    p11: Math.max(0.05, p11 - k1 * p01)
  };
}

/**
 * Waze-inspired silent contributor trust score (Bayesian prior centered at 1.0, range 0.45..1.35).
 * Never publicly shames users; silently weights sighting confidence and validation votes.
 */
export function computeTrustScore(contributor) {
  if (!contributor) return 1.0;
  const confirmed = Math.max(0, Number(contributor.confirmedCount) || 0);
  const dismissed = Math.max(0, Number(contributor.dismissedCount) || 0);
  const raw = (3 + confirmed * 1.25) / (3 + confirmed + dismissed * 1.45);
  return +Math.max(0.45, Math.min(1.35, raw)).toFixed(2);
}

/**
 * Weight of a single peer vote. Devices the server has never seen count less (cheap throwaway IDs),
 * so a handful of freshly invented IDs cannot outvote an established reporter.
 */
export function voterTrust(contributors, deviceId) {
  const c = contributors?.[deviceId];
  if (!c) return 0.6;
  return computeTrustScore(c);
}

/**
 * Sums vote weights with per-network damping: the first vote from a network (hashed IP) counts in full,
 * extra votes from the same network count 0.25 each, capped at 1.5 per network. Campus Wi-Fi NAT still
 * works for real students, but one person cycling device IDs on the same connection cannot flood a report.
 */
export function weightedVotes(ids = [], contributors = {}, voteNets = null) {
  const perNet = new Map();
  let total = 0;
  for (const id of ids) {
    const w = voterTrust(contributors, id);
    const net = voteNets?.[id];
    if (!net) {
      total += w;
      continue;
    }
    const used = perNet.get(net) || 0;
    const add = used === 0 ? w : Math.min(w * 0.25, Math.max(0, 1.5 - used));
    perNet.set(net, used + add);
    total += add;
  }
  return total;
}

/** Public, privacy-safe view of a sighting (no raw device IDs or network hashes). */
export function publicSighting(s) {
  if (!s) return null;
  const { deviceId, confirmations, dismissals, voteNets, paidNets, ipKey, ...rest } = s;
  return {
    ...rest,
    authorId: publicIdFor(deviceId),
    confirmations: (confirmations || []).map(publicIdFor),
    dismissals: (dismissals || []).map(publicIdFor)
  };
}

function publicOndePing(p) {
  const { deviceId, ipKey, ...rest } = p;
  return { ...rest, authorId: publicIdFor(deviceId) };
}

function publicAlert(a) {
  if (!a) return null;
  const { deviceId, ipKey, ...rest } = a;
  return { ...rest, authorId: publicIdFor(deviceId) };
}

/**
 * Google Maps-inspired anonymous 30-min campus historical slot key & baseline UFRPE Dois Irmãos priors.
 */
export function getHistoricalSlotKey(clock) {
  const dayType = clock.isWeekday ? 'wd' : 'we';
  const half = clock.minute >= 30 ? '30' : '00';
  const hh = String(clock.hour).padStart(2, '0');
  return `${dayType}_${hh}_${half}`;
}

export function getHistoricalEstimate(historyMap, clock, shift = 'day') {
  const slotKey = getHistoricalSlotKey(clock);
  const slotStart = `${String(clock.hour).padStart(2, '0')}:${clock.minute >= 30 ? '30' : '00'}`;
  const endTotal = clock.hour * 60 + (clock.minute >= 30 ? 60 : 30);
  const slotEnd = `${String(Math.floor(endTotal / 60) % 24).padStart(2, '0')}:${String(endTotal % 60).padStart(2, '0')}`;
  const windowLabel = `${slotStart}–${slotEnd}`;

  // Campus Dois Irmãos realistic baseline priors (clearly tagged as historical, overridden as data grows)
  let baseCrowd = 'tranquilo';
  let baseLoopMin = shift === 'night' ? 35 : shift === 'evening' ? 40 : 45;
  let periodNote = 'fluxo moderado no campus';

  if (!clock.isWeekday || !clock.inOperatingWindow) {
    baseCrowd = 'tranquilo';
    periodNote = 'fora do expediente padrão (seg–sex 07h–22h30)';
  } else if (clock.totalMin >= 450 && clock.totalMin <= 539) {
    baseCrowd = 'enchendo';
    baseLoopMin = 48;
    periodNote = 'entrada de aulas da manhã';
  } else if (clock.totalMin >= 690 && clock.totalMin <= 810) {
    baseCrowd = 'lotado';
    baseLoopMin = 50;
    periodNote = 'horário de almoço / pico do RU';
  } else if (clock.totalMin >= 1020 && clock.totalMin <= 1139) {
    baseCrowd = 'enchendo';
    baseLoopMin = shift === 'evening' ? 44 : 48;
    periodNote = shift === 'evening' ? 'troca de turno (Pesca fechada às 18h)' : 'troca de turno tarde → noite';
  } else if (shift === 'night') {
    baseCrowd = 'tranquilo';
    baseLoopMin = 35;
    periodNote = 'turno noturno sem Pesca e Zootecnia';
  }

  const rec = historyMap?.[slotKey] || null;
  const crowdCounts = {
    tranquilo: (baseCrowd === 'tranquilo' ? 2 : 0) + (rec?.crowding?.tranquilo || 0),
    enchendo: (baseCrowd === 'enchendo' ? 2 : 0) + (rec?.crowding?.enchendo || 0),
    lotado: (baseCrowd === 'lotado' ? 2 : 0) + (rec?.crowding?.lotado || 0)
  };
  const typicalCrowding = Object.entries(crowdCounts).sort((a, b) => b[1] - a[1])[0][0];
  const observedSamples =
    (rec?.crowding?.tranquilo || 0) +
    (rec?.crowding?.enchendo || 0) +
    (rec?.crowding?.lotado || 0) +
    (rec?.tripSamples || 0);

  const avgLoopMin = rec?.tripSamples > 0
    ? Math.round((baseLoopMin * 2 + rec.loopMinSum) / (2 + rec.tripSamples))
    : baseLoopMin;

  const crowdText = { tranquilo: '● Tranquilo', enchendo: '▲ Enchendo', lotado: '■ Lotado' }[typicalCrowding];
  const summary = clock.inOperatingWindow
    ? `Padrão histórico (${windowLabel} · ${periodNote}): costuma ficar ${crowdText}, volta média ~${avgLoopMin} min.`
    : `Fora do expediente padrão (07h–22h30). Consulte relatos caso haja operação especial.`;

  return {
    slotKey,
    windowLabel,
    periodNote,
    typicalCrowding,
    avgLoopMin,
    observedSamples,
    isObserved: observedSamples >= 3,
    summary
  };
}

/**
 * Computes an honest Uber-style ETA confidence interval [etaMinLow, etaMinHigh] around etaMin.
 */
export function computeEtaRange(etaMin, confidence = 0.7, movementState = 'stopped') {
  if (etaMin == null) return { etaMinLow: null, etaMinHigh: null, etaRangeLabel: '--' };
  if (etaMin === 0) return { etaMinLow: 0, etaMinHigh: 0, etaRangeLabel: 'AGORA' };
  const spreadRatio =
    movementState === 'uncertain' || confidence < 0.6
      ? 0.28
      : confidence >= 0.85
        ? 0.14
        : 0.2;
  const minPad = confidence >= 0.85 ? 1 : 2;
  const pad = Math.max(minPad, Math.round(etaMin * spreadRatio));
  const low = Math.max(1, etaMin - Math.floor(pad * 0.65));
  const high = Math.max(low + 1, etaMin + Math.ceil(pad * 0.85));
  return {
    etaMinLow: low,
    etaMinHigh: high,
    etaRangeLabel: `${low}–${high}`
  };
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
    const rawS = best.dist < Infinity ? best.s : minAllowedS;
    const s = idx === 0 ? (rawS > length - 40 ? 0 : rawS) : Math.max(minAllowedS, rawS);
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
    pescaEndHour = 18,
    pescaEndMin = 0,
    dayRouteEndHour = 19,
    dayRouteEndMin = 0,
    endHour = 22,
    endMin = 30
  } = UFRPE_CAMPUS.operatingHours;
  const isWeekday = day >= 1 && day <= 5;
  const startTotal = startHour * 60 + startMin;
  const pescaEndTotal = pescaEndHour * 60 + pescaEndMin;
  const dayEndTotal = dayRouteEndHour * 60 + dayRouteEndMin;
  const endTotal = endHour * 60 + endMin;
  const inHours = totalMin >= startTotal && totalMin <= endTotal;

  // 07:00-17:59: full day route (Zootecnia + Pesca)
  // 18:00-18:59: evening transition (Pesca closes at 18:00; Zootecnia stays open until 19:00)
  // 19:00-22:30: night route (both Pesca & Zootecnia closed)
  const autoShift = totalMin >= dayEndTotal ? 'night' : totalMin >= pescaEndTotal ? 'evening' : 'day';

  let factor = 1.0;
  if ((totalMin >= 450 && totalMin <= 525) || (totalMin >= 690 && totalMin <= 810) || (totalMin >= 1020 && totalMin <= 1140)) {
    factor = 1.2; // Horário de pico (entrada, almoço no RU, saída)
  } else if (totalMin >= dayEndTotal) {
    factor = 0.88; // Noturno mais fluido (sem Pesca e Zootecnia)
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
 * Returns the hour (e.g. 18 or 19) when a stop closes for the day, or null if served all operating hours.
 */
export function stopClosingHour(stop) {
  if (stop && stop.closesAtHour != null && Number.isFinite(Number(stop.closesAtHour))) {
    return Number(stop.closesAtHour);
  }
  return stop?.dayOnly ? 19 : null;
}

/**
 * Splits full stop list into active vs closed stops for the selected shift ('day' | 'evening' | 'night').
 *  - 'day'     (07:00–18:00): all stops active (includes Pesca & Zootecnia)
 *  - 'evening' (18:00–19:00): stops with closesAtHour <= 18 closed (Pesca); Zootecnia stays active
 *  - 'night'   (19:00–22:30): all dayOnly / early-closing stops closed (Pesca & Zootecnia)
 */
export function partitionStopsByShift(allStops, shift = 'day') {
  if (shift !== 'night' && shift !== 'evening') {
    return {
      activeStops: allStops.map((s, idx) => ({ ...s, order: idx + 1 })),
      closedStops: []
    };
  }
  const cutoffHour = shift === 'evening' ? 18 : 19;
  const isClosed = s => {
    const closeH = stopClosingHour(s);
    return closeH != null && closeH <= cutoffHour;
  };
  const active = allStops.filter(s => !isClosed(s));
  const closed = allStops.filter(isClosed);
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
  let dtSec = 0;
  let progressM = prevSession?.progressM || 0;
  let lastMovedAt = prevSession?.lastMovedAt || nowMs;
  let anchorLat = prevSession?.anchorLat ?? prevSession?.rawLat ?? lat;
  let anchorLng = prevSession?.anchorLng ?? prevSession?.rawLng ?? lng;
  let highWaterS = prevSession?.highWaterS ?? prevSession?.s ?? proj.s;

  if (prevSession && prevSession.lastTs && nowMs > prevSession.lastTs) {
    dtSec = Math.max(1, (nowMs - prevSession.lastTs) / 1000);
    const prevRawLat = prevSession.rawLat ?? prevSession.lat;
    const prevRawLng = prevSession.rawLng ?? prevSession.lng;
    const rawJumpM = haversineMetres(prevRawLat, prevRawLng, lat, lng);
    speedKmh = (rawJumpM / dtSec) * 3.6;

    if (!demo && speedKmh > LIMITS.MAX_SPEED_KMH && rawJumpM > 80) {
      return {
        accepted: false,
        status: 'jump',
        message: 'Salto de GPS irreal detectado e ignorado para proteger o mapa.'
      };
    }
  }

  // Uber-inspired 1D Kalman filtering along route-distance s to suppress campus GPS jitter
  const kalman = demo
    ? null
    : kalmanStep1D(prevSession?.kalman || null, proj.s, dtSec, accuracy, prepared.length);
  const effectiveS = kalman ? Math.round(kalman.s) : proj.s;
  const smoothPt = kalman ? pointAtDistance(prepared, effectiveS) : { lat: proj.snappedLat, lng: proj.snappedLng };
  const effectiveSpeedKmh = kalman && prevSession ? Math.max(speedKmh * 0.35, kalman.v * 3.6) : speedKmh;

  if (prevSession && prevSession.lastTs && nowMs > prevSession.lastTs) {
    // Measure stall against a stationary anchor and scale threshold by GPS accuracy so stationary jitter cannot reset lastMovedAt
    const anchorDistM = haversineMetres(anchorLat, anchorLng, lat, lng);
    const moveThresholdM = Math.max(LIMITS.STALL_RADIUS_M, Math.min(accuracy * 0.75, 40));
    if (anchorDistM >= moveThresholdM) {
      lastMovedAt = nowMs;
      anchorLat = lat;
      anchorLng = lng;
    }

    // Track monotonic net forward progress on the Kalman-filtered route position (prevents back-and-forth jitter farming)
    const netFwdM = forwardLoopDistance(prepared.length, highWaterS, effectiveS);
    if (netFwdM > 5 && netFwdM < prepared.length * 0.45) {
      progressM += netFwdM;
      highWaterS = effectiveS;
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
  // A disagreeing rider is NOT rejected anymore (otherwise one spoofer that verified first could lock out
  // everyone actually on the bus). They simply don't get instant corroboration and must verify on their own;
  // the snapshot then picks the largest, most trusted agreeing cluster as the bus position.
  const agreeingPeers = liveVerifiedPeers.filter(
    peer => shortestLoopDelta(prepared.length, peer.s, effectiveS) <= LIMITS.CONSENSUS_AGREE_M
  );

  // Determine verification status
  let status = prevSession?.status === 'verified' ? 'verified' : 'checking';
  if (demo) {
    status = 'verified';
  } else if (
    progressM >= LIMITS.MIN_VERIFY_PROGRESS_M &&
    (speedKmh >= LIMITS.MIN_VERIFY_SPEED_KMH || (prevSession?.fixes || 0) >= 2)
  ) {
    status = 'verified';
  } else if (agreeingPeers.length > 0 && (prevSession?.fixes || 0) >= 1) {
    // Corroboration with an already-verified rider on the same stretch (needs at least a 2nd fix)
    status = 'verified';
  }

  const nextSession = {
    deviceId: fix.deviceId,
    nickname: fix.nickname || 'Estudante',
    lat: smoothPt.lat,
    lng: smoothPt.lng,
    rawLat: lat,
    rawLng: lng,
    anchorLat,
    anchorLng,
    highWaterS,
    s: effectiveS,
    rawS: proj.s,
    kalman,
    accuracy: Math.round(accuracy),
    speedKmh: Math.round(effectiveSpeedKmh),
    progressM: Math.round(progressM),
    fixes: (prevSession?.fixes || 0) + 1,
    startedAt: prevSession?.startedAt || nowMs,
    lastTs: nowMs,
    lastMovedAt,
    status,
    demo: Boolean(demo),
    isStopped: Boolean(fix.isStopped ?? (effectiveSpeedKmh < LIMITS.MIN_VERIFY_SPEED_KMH && atAnyStop)),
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
  const baseRollingSpeedMPerMin = 250;
  const rollingSpeedMPerMin = baseRollingSpeedMPerMin / factor;
  let minutes = distM / rollingSpeedMPerMin + Math.max(0, extraWaitMin);

  // Count intermediate stops strictly between current position and destination stop (apply traffic factor only once)
  const avgPerStopWait = Math.max(
    2.5,
    Math.min(
      LIMITS.DEFAULT_STOP_WAIT_MIN,
      ((typicalLoopMinutes || 45) - length / baseRollingSpeedMPerMin) / Math.max(1, stops.length)
    )
  );
  for (const st of stops) {
    const dToStop = forwardLoopDistance(length, sFrom, st.s);
    if (dToStop > 35 && dToStop < distM - 25) {
      minutes += st.longStop ? Math.max(avgPerStopWait, 5) : avgPerStopWait;
    }
  }
  return Math.max(1, Math.round(minutes));
}

/**
 * Fuses live GPS beacons, crowdsourced sightings, peer confirmations, "Onde?" pings, and alerts
 * into one authoritative snapshot for the UI.
 */
/**
 * Chooses the bus position from verified riders: groups beacons that agree (within CONSENSUS_AGREE_M along
 * the loop) and returns the member of the heaviest cluster (sum of trust, then number of fixes).
 */
export function pickPrimaryBeacon(prepared, beacons, trustOf = () => 1) {
  let best = null;
  for (const candidate of beacons) {
    const cluster = beacons.filter(
      b => shortestLoopDelta(prepared.length, b.s, candidate.s) <= LIMITS.CONSENSUS_AGREE_M
    );
    const weight = cluster.reduce((acc, b) => acc + trustOf(b.deviceId), 0);
    const fixes = cluster.reduce((acc, b) => acc + (b.fixes || 0), 0);
    const leader = cluster.reduce((a, b) => ((b.fixes || 0) > (a.fixes || 0) ? b : a), cluster[0]);
    if (!best || weight > best.weight + 1e-9 || (Math.abs(weight - best.weight) < 1e-9 && fixes > best.fixes)) {
      best = { weight, fixes, leader, size: cluster.length };
    }
  }
  return { ...best.leader, clusterSize: best.size };
}

export function computeBusSnapshot(prepared, rawState, nowMs = Date.now(), campusOverride = null, scheduleMeta = null) {
  const campus = campusOverride ? { ...UFRPE_CAMPUS, ...campusOverride } : UFRPE_CAMPUS;
  const clock = recifeClock(nowMs);
  const effectiveShift = scheduleMeta?.shift || clock.autoShift;
  const historical = getHistoricalEstimate(rawState.history, clock, effectiveShift);
  const baseLoopMinutes =
    effectiveShift === 'night'
      ? (campus.nightLoopMinutes || Math.max(10, Math.round((campus.typicalLoopMinutes || 25) * 0.72)))
      : effectiveShift === 'evening'
        ? (campus.eveningLoopMinutes || Math.max(12, Math.round((campus.typicalLoopMinutes || 25) * 0.89)))
        : (campus.typicalLoopMinutes || 25);
  const activeLoopMinutes = historical.isObserved ? historical.avgLoopMin : baseLoopMinutes;

  const contributors = rawState.contributors || {};
  const trustOf = devId => computeTrustScore(contributors[devId]);

  const sightings = (rawState.sightings || [])
    .filter(s => nowMs - s.ts <= LIMITS.SIGHTING_TTL_MS)
    .sort((a, b) => b.ts - a.ts);

  // Waze-style bilateral filtering: skip sightings strongly debunked/invalidated by peers
  const activeSightings = sightings.filter(s => {
    const wConf = weightedVotes(s.confirmations, contributors, s.voteNets);
    const wDism = weightedVotes(s.dismissals, contributors, s.voteNets);
    const authorTrust = trustOf(s.deviceId);
    return wDism < wConf + 2 * authorTrust;
  });

  const feedbacks = (rawState.feedbacks || [])
    .filter(f => nowMs - f.ts <= 35 * 60 * 1000)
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

  // Latest crowding & physical accessibility reports from sightings OR post-trip 1-tap feedbacks
  const combinedQuality = [...activeSightings, ...feedbacks].sort((a, b) => b.ts - a.ts);
  const crowdingReport = combinedQuality.find(s => s.crowding && nowMs - s.ts <= 25 * 60 * 1000);
  const crowding = crowdingReport?.crowding || null;
  const rampReport = combinedQuality.find(s => s.accessibility && nowMs - s.ts <= 35 * 60 * 1000);
  const busAccessibility = rampReport?.accessibility || null; // 'rampa_ok' | 'rampa_indisponivel' | null

  let bus = null;

  const stopWaitMin = campus.defaultStopWaitMinutes || LIMITS.DEFAULT_STOP_WAIT_MIN;

  // Priority 1: Real verified student GPS beacon(s) (with Uber 1D Kalman smoothing)
  if (verifiedRealBeacons.length > 0) {
    const primary = pickPrimaryBeacon(prepared, verifiedRealBeacons, trustOf);
    const pt = pointAtDistance(prepared, primary.s);
    const next = findNextStop(prepared, primary.s);
    const last = findLastStop(prepared, primary.s);
    const isStopped = Boolean(primary.isStopped || (primary.speedKmh || 0) < LIMITS.MIN_VERIFY_SPEED_KMH);
    const waitedMin = primary.lastMovedAt ? Math.max(0, (nowMs - primary.lastMovedAt) / 60000) : stopWaitMin / 2;
    bus = {
      source: 'gps',
      isDemo: false,
      movementState: isStopped ? 'stopped' : 'moving',
      movementLabel: isStopped ? '🅿️ Parado no ponto' : '💨 Em movimento',
      estWaitLeftMin: isStopped ? Math.max(1, Math.round(stopWaitMin - waitedMin)) : 0,
      lat: pt.lat,
      lng: pt.lng,
      s: primary.s,
      heading: pt.heading,
      speedKmh: primary.speedKmh || 0,
      kalmanActive: Boolean(primary.kalman),
      confidence: Math.min(0.99, 0.92 + (primary.clusterSize - 1) * 0.03),
      confidenceLabel: isStopped ? 'Ao vivo via GPS (parado no ponto)' : 'Ao vivo via GPS (Kalman suavizado)',
      ageSec: Math.max(0, Math.round((nowMs - primary.lastTs) / 1000)),
      activeBeacons: primary.clusterSize,
      lastStop: last.stop,
      nextStop: next.stop,
      nextStopDistM: next.distM,
      crowding,
      accessibility: busAccessibility,
      latestSighting: publicSighting(activeSightings[0])
    };
  }
  // Priority 2: Fresh crowdsourced student sighting ("Vi o Circular aqui!")
  // Combines 10-min UFRPE stop dwell + Waze bilateral validation ("Ainda está" / "Já saiu") + silent Trust Score
  else if (activeSightings.length > 0) {
    const latest = activeSightings[0];
    const stop = prepared.stops.find(st => st.id === latest.stopId) || prepared.stops[0];
    const ageMs = Math.max(0, nowMs - latest.ts);
    const ageMin = ageMs / 60000;

    const confirmations = (latest.confirmations || []).length;
    const dismissals = (latest.dismissals || []).length;
    const weightedConf = weightedVotes(latest.confirmations, contributors, latest.voteNets);
    const weightedDism = weightedVotes(latest.dismissals, contributors, latest.voteNets);
    const authorTrust = trustOf(latest.deviceId);
    const departedByPeers = latest.status === 'parado' && weightedDism >= 1 && weightedDism >= weightedConf;

    let movementState = 'stopped';
    let estS = stop.s;
    let estWaitLeftMin = 0;

    if (activeAlert && activeAlert.kind !== 'bloqueio') {
      movementState = 'stopped';
      estS = stop.s;
    } else if (departedByPeers) {
      // Waze bilateral signal: peers confirmed the bus already left this stop!
      const nextLeg = findNextStop(prepared, stop.s);
      if (ageMin <= 14) {
        movementState = 'moving';
        const departAdvance = Math.min(Math.max(45, nextLeg.distM - 20), Math.max(60, ageMin * 90));
        estS = Math.round((stop.s + departAdvance) % prepared.length);
      } else {
        movementState = 'uncertain';
        estS = nextLeg.stop.s;
      }
    } else if (latest.status === 'parado') {
      // Anchored strictly at the reported stop during the ~10-min dwell window!
      if (ageMin <= stopWaitMin) {
        movementState = 'stopped';
        estS = stop.s;
        estWaitLeftMin = Math.max(1, Math.round(stopWaitMin - ageMin));
      } else {
        movementState = 'uncertain';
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
        const cappedAdvance = Math.min(Math.max(40, nextLeg.distM - 15), ageMin * rollingMPerMin);
        estS = Math.round((stop.s + cappedAdvance) % prepared.length);
      } else if (ageMin <= stopWaitMin + 3) {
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

    // Waze trust-weighted confidence with half-life decay on dismissals
    const baseConf = Math.min(0.94, 0.72 * authorTrust + weightedConf * 0.12);
    const dismissalDecay = Math.pow(0.58, weightedDism);
    const ageDecay = Math.max(0.25, 1 - ageMin / 32);
    const confidence = +Math.max(0.15, Math.min(0.95, baseConf * dismissalDecay * ageDecay)).toFixed(2);

    bus = {
      source: 'sighting',
      isDemo: false,
      movementState,
      movementLabel: departedByPeers
        ? '💨 Já saiu do ponto (avisado por colegas)'
        : movementState === 'stopped'
          ? `🅿️ Parado no ponto (espera ~${stopWaitMin} min)`
          : movementState === 'moving'
            ? '💨 Passou há pouco'
            : '⏳ Última posição registrada',
      departedByPeers,
      estWaitLeftMin,
      lat: pt.lat,
      lng: pt.lng,
      s: estS,
      heading: pt.heading,
      confidence,
      confidenceLabel: departedByPeers
        ? `Colegas avisaram que já saiu de ${stop.shortName}`
        : movementState === 'stopped'
          ? `Parado em ${currentAnchorStop.shortName} (espera típica ~${stopWaitMin} min)`
          : confidence >= 0.7
            ? 'Relato recente em deslocamento'
            : 'Relato antigo — confirme se vir!',
      ageSec: Math.round(ageMs / 1000),
      activeBeacons: 0,
      lastStop: currentAnchorStop,
      nextStop: next.stop,
      nextStopDistM: next.distM,
      crowding: crowding || latest.crowding,
      accessibility: busAccessibility || latest.accessibility,
      confirmations,
      dismissals,
      latestSighting: publicSighting(latest)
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
      crowding: crowding || 'tranquilo',
      accessibility: busAccessibility || 'rampa_ok',
      latestSighting: null
    };
  }
  // Priority 4: Cold start (transparently paired with Google Maps-style historical campus pattern)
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
        ? 'Sem relato recente — veja o padrão histórico abaixo ou seja o primeiro a avisar!'
        : 'Fora do horário padrão (07:00–22:30)',
      ageSec: null,
      activeBeacons: 0,
      lastStop: null,
      nextStop: null,
      nextStopDistM: null,
      crowding: null,
      accessibility: busAccessibility,
      latestSighting: null
    };
  }

  // Per-stop ETAs around the loop with honest Uber-style confidence range [etaMinLow, etaMinHigh]
  const extraWaitMin = bus.movementState === 'stopped' ? (bus.estWaitLeftMin || 0) : 0;
  const stopEtas = prepared.stops.map(st => {
    const waiting = waitingByStop[st.id] || 0;
    if (bus.s == null) {
      return {
        ...st,
        waiting,
        etaMin: null,
        etaMinLow: null,
        etaMinHigh: null,
        etaRangeLabel: '--',
        distanceM: null,
        isBusHere: false
      };
    }
    const distM = Math.round(forwardLoopDistance(prepared.length, bus.s, st.s));
    const isBusHere = distM <= 55 || prepared.length - distM <= 45;
    const etaMin = isBusHere
      ? 0
      : estimateTravelMinutes(prepared, bus.s, st.s, clock.factor, activeLoopMinutes, extraWaitMin);
    const range = computeEtaRange(etaMin, bus.confidence, bus.movementState);
    return {
      ...st,
      waiting,
      etaMin,
      ...range,
      distanceM: isBusHere ? 0 : distM,
      isBusHere
    };
  });

  // Top weekly contributors ("Olheiros da Rural")
  const leaderboard = Object.values(contributors)
    .sort((a, b) => (b.xp || 0) - (a.xp || 0))
    .slice(0, 10)
    .map((c, idx) => ({
      rank: idx + 1,
      nickname: c.nickname || 'Olheiro Anônimo',
      xp: c.xp || 0,
      reports: c.reports || 0,
      badges: Array.isArray(c.badges) ? c.badges : [],
      isUfrpeEmail: Boolean(c.isUfrpeEmail),
      level: levelForXp(c.xp || 0)
    }));

  const closedStops = scheduleMeta?.closedStops || [];
  const allStops = scheduleMeta?.allStops || prepared.stops;

  return {
    now: nowMs,
    clock,
    campus: { ...campus, loopDistanceMeters: Math.round(prepared.length), activeLoopMinutes },
    historical,
    schedule: {
      shift: effectiveShift,
      autoShift: clock.autoShift,
      mode: scheduleMeta?.mode || 'auto',
      dayWindow: '07:00–18:00',
      eveningWindow: '18:00–19:00',
      nightWindow: '19:00–22:30',
      label:
        effectiveShift === 'night'
          ? '🌙 Rota Noturna (19h–22h30 · Pesca e Zootecnia fechadas)'
          : effectiveShift === 'evening'
            ? '🌆 Transição (18h–19h · Pesca fechada às 18h · Zootecnia aberta até 19h)'
            : '☀️ Rota Diurna (07h–18h · com Zootecnia e Pesca)',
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
    activeAlert: publicAlert(activeAlert),
    alerts: alerts.slice(0, 8).map(publicAlert),
    sightings: activeSightings.slice(0, 12).map(publicSighting),
    onde: {
      totalWaiting,
      byStop: waitingByStop,
      recent: ondePings.slice(-8).reverse().map(publicOndePing)
    },
    leaderboard,
    rewardsCatalog: REWARDS_CATALOG,
    demoActive: Boolean(rawState.demoActive)
  };
}
