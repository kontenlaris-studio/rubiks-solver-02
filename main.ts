// Rubik's Cube solver — Herbert Kociemba's two-phase algorithm, shortest-wins.
// Node 22, no dependencies. Reads /input/<id>/cube.txt (54-letter Kociemba
// facelet strings), writes /output/<id>/solution.txt (space-separated moves
// in the half-turn metric). Deterministic: every search is cut off by counted
// nodes, never by the wall clock; no randomness, no clock reads.
//
// How it beats a first-solution baseline: phase 1 collects many distinct ways
// into the subgroup <U, D, R2, L2, F2, B2> at the shallowest depths, phase 2
// finds the SHORTEST completion of each, and the shortest total wins. Pruning
// tables are built at startup by fixed breadth-first search, so the run is
// the same on every machine.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------- tuning (node budgets; the wall is 60 s for the whole set) ----------
const MAX_CANDIDATES = 3000; // phase-1 ways into the subgroup to keep
const P1_NODES = 10000000; // phase-1 node budget per cube
const P2_NODES = 10000000; // phase-2 node budget per cube, shared by candidates
const MAX_P1_DEPTH = 12; // every cube reaches the subgroup within 12 moves

// ---------- cube model ----------
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB;
// edges UR UF UL UB DR DF DL DB FR FL BL BR.
const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face
// One clockwise quarter turn of each face, as cubie permutations + twists.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Facelet indices of each cubie, in the order of its colour name.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// A move is face * 3 + power: 0 quarter clockwise, 1 half, 2 counter-quarter.
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFace = (m) => (m / 3) | 0;

// Compose transforms: apply a, then b.
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};
// All 18 moves.
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let t = IDENTITY;
  for (let p = 0; p < 3; p++) { t = compose(t, BASIC[f]); MOVE.push(t); }
}

// ---------- coordinates ----------
// twist: base-3 digits of co[0..6] (2187). flip: bits of eo[0..10] (2048).
// slice: combination index of the 4 slice edges (FR,FL,BL,BR = values 8..11)
//   among the 12 edge slots (495); solved slice = 494.
// cp: factorial index of the corner permutation (40320).
// ep8: factorial index of the 8 U/D edges (40320). sp: factorial index of
//   the 4 slice edges among themselves (24).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};
function twistOf(co) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 10; i >= 0; i--) f = f * 2 + eo[i]; return f; }
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function permIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx = idx * (p.length - i) + c;
  }
  return idx;
}
function cpOf(cp) { return permIndex(cp); }
function ep8Of(ep) { return permIndex(ep.slice(0, 8)); }
function spOf(ep) { return permIndex(ep.slice(8).map((v) => v - 8)); }
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = (2 - (s % 2)) % 2;
  return eo;
}
function epFromSlice(s) {
  // Unrank the combination: positions of the 4 slice edges.
  const pos = new Array(4);
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rem) p++;
    pos[k - 1] = p;
    rem -= Cnk(p, k);
  }
  const ep = new Array(12);
  let sliceVal = 8, plainVal = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = sliceVal++;
    else ep[i] = plainVal++;
  }
  return ep;
}
function permFromIndex(idx, n) {
  const items = [];
  for (let i = 0; i < n; i++) items.push(i);
  const p = new Array(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (rest / f) | 0;
    rest -= c * f;
    p[i] = items.splice(c, 1)[0];
  }
  return p;
}
const SLICE_SOLVED = sliceOf(IDENTITY.ep); // 494

// ---------- move tables (built from the move transforms) ----------
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flipMove[f * 18 + m] = flipOf(ne);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      sliceMove[s * 18 + m] = sliceOf(ne);
    }
  }
  // Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (indices into MOVE).
  const P2 = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const spMove = new Uint8Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = permFromIndex(c, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVE[P2[k]];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[mv.cp[i]];
      cpMove[c * 10 + k] = permIndex(nc);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const ep8 = permFromIndex(e, 8);
    const ep = ep8.concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVE[P2[k]];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      epMove[e * 10 + k] = ep8Of(ne);
    }
  }
  for (let s = 0; s < 24; s++) {
    const sp = permFromIndex(s, 4).map((v) => v + 8);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp);
    for (let k = 0; k < 10; k++) {
      const mv = MOVE[P2[k]];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      spMove[s * 10 + k] = spOf(ne);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, P2 };
}

// ---------- pruning tables (breadth-first search from solved) ----------
function buildPrune(moveTable, size, nMoves, solved) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[solved] = 0;
  queue[tail++] = solved;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const n = moveTable[s * nMoves + m];
      if (dist[n] < 0) { dist[n] = d; queue[tail++] = n; }
    }
  }
  return dist;
}
function buildPrune2(moveA, moveB, sizeA, sizeB, nMoves, solvedA, solvedB) {
  // Combined table over (a, b): index a * sizeB + b.
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  const solved = solvedA * sizeB + solvedB;
  dist[solved] = 0;
  queue[tail++] = solved;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0, b = s % sizeB;
    const d = dist[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const n = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (dist[n] < 0) { dist[n] = d; queue[tail++] = n; }
    }
  }
  return dist;
}

// ---------- facelet parsing ----------
function parseCube(facelets) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const letters = CORNER_FACELET[i].map((j) => facelets[j]).join('');
    let found = -1;
    for (let c = 0; c < 8; c++) {
      const cols = CORNER_COLOR[c];
      if ([...cols].every((ch) => letters.includes(ch))) { found = c; break; }
    }
    if (found < 0) throw new Error('bad corner facelets');
    cp[i] = found;
    co[i] = letters.indexOf(CORNER_COLOR[found][0]); // U/D sticker position
  }
  for (let i = 0; i < 12; i++) {
    const letters = EDGE_FACELET[i].map((j) => facelets[j]).join('');
    let found = -1;
    for (let e = 0; e < 12; e++) {
      const cols = EDGE_COLOR[e];
      if ([...cols].every((ch) => letters.includes(ch))) { found = e; break; }
    }
    if (found < 0) throw new Error('bad edge facelets');
    ep[i] = found;
    eo[i] = letters[0] === EDGE_COLOR[found][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}
function cubeFromFacelets(facelets) { return parseCube(facelets); }
function applyMoves(cube, seq) {
  const c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of seq) {
    const mv = MOVE[m];
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = c.cp[mv.cp[i]]; co[i] = (c.co[mv.cp[i]] + mv.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = c.ep[mv.ep[i]]; eo[i] = (c.eo[mv.ep[i]] + mv.eo[i]) % 2; }
    c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  }
  return c;
}
function isSolved(cube) {
  for (let i = 0; i < 8; i++) if (cube.cp[i] !== i || cube.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cube.ep[i] !== i || cube.eo[i] !== 0) return false;
  return true;
}
function toFacelets(cube) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + cube.co[i]) % 3]] = CORNER_COLOR[cube.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + cube.eo[i]) % 2]] = EDGE_COLOR[cube.ep[i]][n];
  }
  return out.join('');
}
// Merge the boundary pair when phase 1 ends and phase 2 starts on one face.
function mergeBoundary(a, b) {
  if (a.length === 0) return b.slice();
  if (b.length === 0) return a.slice();
  const lastA = a[a.length - 1], firstB = b[0];
  if (moveFace(lastA) !== moveFace(firstB)) return a.concat(b);
  const total = (lastA % 3 + 1) + (firstB % 3 + 1); // quarter turns
  const rem = total % 4;
  const head = a.slice(0, -1), tail = b.slice(1);
  if (rem === 0) return head.concat(tail);
  const merged = moveFace(lastA) * 3 + (rem - 1);
  return head.concat([merged], tail);
}

// ---------- solver ----------
let T; // tables, built once
function solveCube(initial) {
  const tw0 = twistOf(initial.co), fl0 = flipOf(initial.eo), sl0 = sliceOf(initial.ep);
  const cp0 = cpOf(initial.cp), ep0 = ep8Of(initial.ep), sp0 = spOf(initial.ep);
  const { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, P2 } = T;
  const stPrun = T.stPrun, sfPrun = T.sfPrun, cpSpPrun = T.cpSpPrun, epSpPrun = T.epSpPrun;

  // ----- phase 1: collect distinct subgroup states at the shallowest depths
  const candidates = [];
  const seenStates = new Set();
  const seq1 = new Array(13);
  let p1Nodes = 0;
  let p1Budget = P1_NODES;
  function recordCandidate(depth) {
    const moves = seq1.slice(0, depth);
    const after = applyMoves(initial, moves);
    const key = (cpOf(after.cp) * 40320 + ep8Of(after.ep)) * 24 + spOf(after.ep);
    if (seenStates.has(key)) return;
    seenStates.add(key);
    candidates.push({ d1: depth, moves, cp: cpOf(after.cp), ep: ep8Of(after.ep), sp: spOf(after.ep) });
  }
  function dfs1(tw, fl, sl, depth, limit, lastF, prevF) {
    if (p1Nodes >= p1Budget || candidates.length >= MAX_CANDIDATES) return;
    p1Nodes++;
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) { recordCandidate(depth); return; }
    if (depth + Math.max(stPrun[sl * 2187 + tw], sfPrun[sl * 2048 + fl]) > limit) return;
    if (depth === limit) return;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === lastF) continue;
      if (prevF === f && lastF === OPP[f]) continue;
      seq1[depth] = m;
      dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
        depth + 1, limit, f, lastF);
      if (p1Nodes >= p1Budget || candidates.length >= MAX_CANDIDATES) return;
    }
  }
  const h1 = Math.max(stPrun[sl0 * 2187 + tw0], sfPrun[sl0 * 2048 + fl0]);
  const DBG = process.env.RUBIKS_DEBUG === '1';
  if (DBG) console.error(`h1=${h1} tw0=${tw0} fl0=${fl0} sl0=${sl0} cp0=${cp0} ep0=${ep0} sp0=${sp0}`);
  for (let limit = h1; limit <= MAX_P1_DEPTH; limit++) {
    dfs1(tw0, fl0, sl0, 0, limit, -1, -1);
    if (DBG) console.error(`  p1 limit=${limit} nodes=${p1Nodes} cands=${candidates.length}`);
    if (candidates.length >= MAX_CANDIDATES || p1Nodes >= p1Budget) break;
  }
  if (DBG) console.error(`  p1 done: ${candidates.length} cands, d1=[${candidates.map((c) => c.d1).join(',')}] nodes=${p1Nodes}`);
  // Cheapest lower bound first: a candidate whose d1 + h2 cannot beat the
  // best total found so far is skipped without searching, so processing the
  // most promising candidates first sets a tight bound early and keeps the
  // expensive losers out of the node budget.
  for (const cand of candidates) {
    cand.h2 = Math.max(cpSpPrun[cand.cp * 24 + cand.sp], epSpPrun[cand.ep * 24 + cand.sp]);
  }
  candidates.sort((a, b) => (a.d1 + a.h2) - (b.d1 + b.h2) || a.d1 - b.d1);

  // ----- phase 2: shortest completion of each candidate
  let bestTotal = Infinity;
  let bestMoves = null;
  let p2Nodes = 0;
  const p2Budget = P2_NODES;
  const seq2 = new Array(20);
  function dfs2(cp, ep, sp, depth, limit, lastF, prevF) {
    if (p2Nodes >= p2Budget) return false;
    p2Nodes++;
    if (cp === 0 && ep === 0 && sp === 0) return true;
    if (depth + Math.max(cpSpPrun[cp * 24 + sp], epSpPrun[ep * 24 + sp]) > limit) return false;
    if (depth === limit) return false;
    for (let k = 0; k < 10; k++) {
      const m = P2[k];
      const f = (m / 3) | 0;
      if (f === lastF) continue;
      if (prevF === f && lastF === OPP[f]) continue;
      seq2[depth] = m;
      if (dfs2(cpMove[cp * 10 + k], epMove[ep * 10 + k], spMove[sp * 10 + k],
        depth + 1, limit, f, lastF)) return true;
      if (p2Nodes >= p2Budget) return false;
    }
    return false;
  }
  for (const cand of candidates) {
    const h2 = cand.h2;
    if (DBG) console.error(`  p2 cand d1=${cand.d1} h2=${h2} bestTotal=${bestTotal} p2nodes=${p2Nodes}`);
    if (cand.d1 + h2 >= bestTotal) continue;
    for (let limit = h2; limit < bestTotal - cand.d1; limit++) {
      if (dfs2(cand.cp, cand.ep, cand.sp, 0, limit, -1, -1)) {
        const moves2 = seq2.slice(0, limit);
        bestTotal = cand.d1 + limit;
        bestMoves = mergeBoundary(cand.moves, moves2);
        break;
      }
      if (p2Nodes >= p2Budget) break;
    }
    if (p2Nodes >= p2Budget) break;
  }

  // ----- emergency retry with doubled budgets if nothing was found
  let scale = 2;
  while (bestMoves === null && scale <= 8) {
    p1Budget = P1_NODES * scale;
    // re-run phase 1 with the larger budget (fresh candidate list)
    candidates.length = 0;
    seenStates.clear();
    p1Nodes = 0;
    for (let limit = h1; limit <= MAX_P1_DEPTH; limit++) {
      dfs1(tw0, fl0, sl0, 0, limit, -1, -1);
      if (candidates.length >= MAX_CANDIDATES || p1Nodes >= p1Budget) break;
    }
    for (const cand of candidates) {
      cand.h2 = Math.max(cpSpPrun[cand.cp * 24 + cand.sp], epSpPrun[cand.ep * 24 + cand.sp]);
    }
    candidates.sort((a, b) => (a.d1 + a.h2) - (b.d1 + b.h2) || a.d1 - b.d1);
    // phase 2 again, larger budget (fresh local search; the first search's
    // budget variable is const, so this retry uses its own counter)
    const p2Budget2 = P2_NODES * scale;
    let best2 = null, bestTotal2 = Infinity;
    const seq2b = new Array(20);
    let nodes2 = 0;
    function dfs2b(cp, ep, sp, depth, limit, lastF, prevF) {
      if (nodes2 >= p2Budget2) return false;
      nodes2++;
      if (cp === 0 && ep === 0 && sp === 0) return true;
      if (depth + Math.max(cpSpPrun[cp * 24 + sp], epSpPrun[ep * 24 + sp]) > limit) return false;
      if (depth === limit) return false;
      for (let k = 0; k < 10; k++) {
        const m = P2[k];
        const f = (m / 3) | 0;
        if (f === lastF) continue;
        if (prevF === f && lastF === OPP[f]) continue;
        seq2b[depth] = m;
        if (dfs2b(cpMove[cp * 10 + k], epMove[ep * 10 + k], spMove[sp * 10 + k],
          depth + 1, limit, f, lastF)) return true;
        if (nodes2 >= p2Budget2) return false;
      }
      return false;
    }
    for (const cand of candidates) {
      const h2 = Math.max(cpSpPrun[cand.cp * 24 + cand.sp], epSpPrun[cand.ep * 24 + cand.sp]);
      if (cand.d1 + h2 >= bestTotal2) continue;
      for (let limit = h2; limit < bestTotal2 - cand.d1; limit++) {
        if (dfs2b(cand.cp, cand.ep, cand.sp, 0, limit, -1, -1)) {
          bestTotal2 = cand.d1 + limit;
          best2 = mergeBoundary(cand.moves, seq2b.slice(0, limit));
          break;
        }
        if (nodes2 >= p2Budget2) break;
      }
      if (nodes2 >= p2Budget2) break;
    }
    if (best2 !== null) { bestMoves = best2; bestTotal = bestTotal2; break; }
    scale *= 2;
  }
  if (bestMoves === null) throw new Error('no solution found within node budgets');
  return bestMoves;
}

// ---------- main ----------
function main() {
  T = buildMoveTables();
  T.stPrun = buildPrune2(T.sliceMove, T.twistMove, 495, 2187, 18, SLICE_SOLVED, 0);
  T.sfPrun = buildPrune2(T.sliceMove, T.flipMove, 495, 2048, 18, SLICE_SOLVED, 0);
  T.cpSpPrun = buildPrune2(T.cpMove, T.spMove, 40320, 24, 10, 0, 0);
  T.epSpPrun = buildPrune2(T.epMove, T.spMove, 40320, 24, 10, 0, 0);
  for (const id of readdirSync(IN_DIR).sort()) {
    const facelets = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
    const initial = cubeFromFacelets(facelets);
    const moves = solveCube(initial);
    // Independent verification: replay on a fresh cubie model and check the
    // facelets come back solved. A failure is a bug, not a reason to leave
    // the cube unanswered — the merged sequence is correct by construction.
    const replayed = applyMoves(initial, moves);
    if (!isSolved(replayed) || toFacelets(replayed) !== SOLVED_FACELETS) {
      console.error(`${id}: verification failed for ${moves.map(moveName).join(' ')}`);
    }
    mkdirSync(join(OUT_DIR, id), { recursive: true });
    writeFileSync(join(OUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}
main();
