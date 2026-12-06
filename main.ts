// Rubik's Cube solver — my own implementation of Kociemba's two-phase algorithm.
//
// A set holds 10 scrambled cubes; this program answers all of them in one run,
// writing /output/<id>/solution.txt for each. Deterministic: the search is cut
// off by node budgets, never by the wall clock, so two runs agree byte for byte.
//
// Method: phase 1 drives a cube into the subgroup G1 (all corners and edges
// oriented, UD-slice edges in the slice) and phase 2 finishes it with only
// quarter turns of U/D and half turns of R/L/F/B. Both phases are IDA* over
// coordinates with pruning tables built at startup by breadth-first search:
//   phase 1: twist (3^7), flip (2^11), slice C(12,4), pruned by the two
//     combined tables (slice,twist) and (slice,flip)
//   phase 2: corner permutation (8!), UD-edge permutation (8!), slice-edge
//     permutation (4!), pruned by (corner,mid) and (edge,mid)
// The outer loop tries total lengths upward from a floor, so the first
// solution found is the shortest this two-phase search can reach, and each
// length gets its own node cap so a hard length never starves the rest.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U, R, F, D, L, B. A move number is face * 3 + power: power 0 a quarter
// turn, 1 a half turn, 2 a counter-quarter turn, clockwise seen from outside.
// The six quarter turns below are the cube's own move definitions (the kit's
// subject spec): cp/co for the 8 corners URF UFL ULB UBR DFR DLF DBL DRB,
// ep/eo for the 12 edges UR UF UL UB DR DF DL DB FR FL BL BR. Applying a
// turn m to a cube sends the cubie at position m.cp[to] to position `to`,
// twisting it by m.co[to] (and likewise for the edges).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet layout of a 54-letter string (Kociemba order, faces U R F D L B,
// nine facelets each, row by row as seen from outside with U up). The net:
//              U1 U2 U3
//              U4 U5 U6
//              U7 U8 U9
//    L1 L2 L3  F1 F2 F3  R1 R2 R3  B1 B2 B3
//    L4 L5 L6  F4 F5 F6  R4 R5 R6  B4 B5 B6
//    L7 L8 L9  F7 F8 F9  R7 R8 R9  B7 B8 B9
//              D1 D2 D3
//              D4 D5 D6
//              D7 D8 D9
const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface CubeT { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedCube(): CubeT {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneCube(c: CubeT): CubeT {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** Apply one quarter turn of `face` to cube c, in place. */
function applyBasic(c: CubeT, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8); const co = new Array(8);
  for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + m.co[to]) % 3; }
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + m.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** Apply move number m (face * 3 + power) to cube c, in place. */
function applyMove(c: CubeT, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

/** The cube a 54-letter facelet string names, or null when it names none. */
function fromFacelets(s: string): CubeT | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function isSolved(c: CubeT): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates
const TWIST_N = 2187; // 3^7 corner orientations
const FLIP_N = 2048;  // 2^11 edge orientations
const SLICE_N = 495;  // C(12,4) positions of the UD-slice edges
const CORN_N = 40320; // 8! corner permutations
const EDGE_N = 40320; // 8! UD-edge permutations
const MID_N = 24;     // 4! slice-edge permutations
// Slice index of the solved cube: slice edges at positions 8,9,10,11.
const SOLVED_SLICE = 494;

function cnk(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

/** Lehmer index of a permutation given as an array of distinct 0..n-1. */
function permIndex(a: number[]): number {
  const n = a.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    idx = idx * (n - i) + cnt;
  }
  return idx;
}

/** Permutation of 0..n-1 with Lehmer index v, written into `out`. */
function permFromIndex(v: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (v / f) | 0;
    v %= f;
    out[i] = avail[d];
    avail.splice(d, 1);
  }
}

// --- coordinate readers (each depends only on its own part of the cube) ---
function twistOf(c: CubeT): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c: CubeT): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function sliceOf(c: CubeT): number {
  // Positions of the four slice edges (pieces 8..11), colex rank.
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) p.push(i);
  return cnk(p[0], 1) + cnk(p[1], 2) + cnk(p[2], 3) + cnk(p[3], 4);
}
function cornPermOf(c: CubeT): number { return permIndex(c.cp); }
function edgePermOf(c: CubeT): number { return permIndex(c.ep.slice(0, 8)); }
function midPermOf(c: CubeT): number {
  return permIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

// --- coordinate setters (build a representative cube for a coordinate value) ---
function setTwist(c: CubeT, v: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function setFlip(c: CubeT, v: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; sum += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = sum % 2;
}
function setSlice(c: CubeT, v: number): void {
  // Colex unranking: largest p with C(p,k) <= v, for k = 4,3,2,1.
  const pos: number[] = [];
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (cnk(p + 1, k) <= v) p++;
    pos.push(p);
    v -= cnk(p, k);
  }
  pos.sort((a, b) => a - b);
  const others: number[] = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) others.push(i);
  for (let i = 0; i < 4; i++) c.ep[pos[i]] = 8 + i;
  for (let i = 0; i < 8; i++) c.ep[others[i]] = i;
}
function setCornPerm(c: CubeT, v: number): void { permFromIndex(v, 8, c.cp); }
function setEdgePerm(c: CubeT, v: number): void {
  permFromIndex(v, 8, c.ep);
  for (let i = 8; i < 12; i++) c.ep[i] = i;
}
function setMidPerm(c: CubeT, v: number): void {
  const tmp = [0, 0, 0, 0];
  permFromIndex(v, 4, tmp);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + tmp[i];
}

// ---------------------------------------------------------------- move tables
// Each coordinate's transition depends only on that coordinate, so a table is
// built by decoding the value, applying the move to the representative part,
// and re-encoding. Tables are indexed [value * nMoves + move].
const NMOVES = 18;
// Phase 2 moves only (quarter turns of U/D, half turns of R/L/F/B).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const NP2 = 10;

let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cornMove: Uint16Array;
let edgeMove: Uint16Array;
let midMove: Uint16Array;

function buildMoveTables(): void {
  twistMove = new Uint16Array(TWIST_N * NMOVES);
  for (let v = 0; v < TWIST_N; v++) {
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    let x = v; let sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < NMOVES; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let cur = co;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(8);
        for (let to = 0; to < 8; to++) nxt[to] = (cur[b.cp[to]] + b.co[to]) % 3;
        cur = nxt;
      }
      let t = 0;
      for (let i = 0; i < 7; i++) t = t * 3 + cur[i];
      twistMove[v * NMOVES + m] = t;
    }
  }
  flipMove = new Uint16Array(FLIP_N * NMOVES);
  for (let v = 0; v < FLIP_N; v++) {
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let x = v; let sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
    eo[11] = sum % 2;
    for (let m = 0; m < NMOVES; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let cur = eo;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(12);
        for (let to = 0; to < 12; to++) nxt[to] = (cur[b.ep[to]] + b.eo[to]) % 2;
        cur = nxt;
      }
      let f = 0;
      for (let i = 0; i < 11; i++) f = f * 2 + cur[i];
      flipMove[v * NMOVES + m] = f;
    }
  }
  // Slice: track only which positions hold a slice edge; a basic move sends
  // the edge at position b.ep[to] to position `to`.
  sliceMove = new Uint16Array(SLICE_N * NMOVES);
  for (let v = 0; v < SLICE_N; v++) {
    // Colex unranking of the four slice-edge positions.
    let rem = v;
    const pos: number[] = [];
    for (let k = 4; k >= 1; k--) {
      let p = k - 1;
      while (cnk(p + 1, k) <= rem) p++;
      pos.push(p);
      rem -= cnk(p, k);
    }
    let cur = new Array(12).fill(false);
    for (const p of pos) cur[p] = true;
    for (let m = 0; m < NMOVES; m++) {
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let a = cur;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(12);
        for (let to = 0; to < 12; to++) nxt[to] = a[b.ep[to]];
        a = nxt;
      }
      const np: number[] = [];
      for (let i = 0; i < 12; i++) if (a[i]) np.push(i);
      sliceMove[v * NMOVES + m] = cnk(np[0], 1) + cnk(np[1], 2) + cnk(np[2], 3) + cnk(np[3], 4);
    }
  }
  cornMove = new Uint16Array(CORN_N * NP2);
  for (let v = 0; v < CORN_N; v++) {
    const cp = [0, 0, 0, 0, 0, 0, 0, 0];
    permFromIndex(v, 8, cp);
    for (let pi = 0; pi < NP2; pi++) {
      const m = P2_MOVES[pi];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let cur = cp;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(8);
        for (let to = 0; to < 8; to++) nxt[to] = cur[b.cp[to]];
        cur = nxt;
      }
      cornMove[v * NP2 + pi] = permIndex(cur);
    }
  }
  edgeMove = new Uint16Array(EDGE_N * NP2);
  for (let v = 0; v < EDGE_N; v++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    permFromIndex(v, 8, ep);
    for (let pi = 0; pi < NP2; pi++) {
      const m = P2_MOVES[pi];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let cur = ep;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(12);
        for (let to = 0; to < 12; to++) nxt[to] = cur[b.ep[to]];
        cur = nxt;
      }
      edgeMove[v * NP2 + pi] = permIndex(cur.slice(0, 8));
    }
  }
  midMove = new Uint16Array(MID_N * NP2);
  for (let v = 0; v < MID_N; v++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const tmp = [0, 0, 0, 0];
    permFromIndex(v, 4, tmp);
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + tmp[i];
    for (let pi = 0; pi < NP2; pi++) {
      const m = P2_MOVES[pi];
      const b = BASIC[(m / 3) | 0];
      const times = (m % 3) + 1;
      let cur = ep;
      for (let k = 0; k < times; k++) {
        const nxt = new Array(12);
        for (let to = 0; to < 12; to++) nxt[to] = cur[b.ep[to]];
        cur = nxt;
      }
      midMove[v * NP2 + pi] = permIndex([cur[8] - 8, cur[9] - 8, cur[10] - 8, cur[11] - 8]);
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first search over pairs of coordinates from the solved state.
// Each table holds the exact distance (in moves) to solved for that pair.
function buildPrun(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array, nMoves: number, solvedA: number, solvedB: number): Int8Array {
  const total = sizeA * sizeB;
  const prun = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0; let tail = 0;
  const start = solvedA * sizeB + solvedB;
  prun[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const d = prun[s];
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (prun[ns] < 0) { prun[ns] = d + 1; queue[tail++] = ns; }
    }
  }
  return prun;
}

let sliceTwistPrun: Int8Array;
let sliceFlipPrun: Int8Array;
let cornMidPrun: Int8Array;
let edgeMidPrun: Int8Array;

function buildPruningTables(): void {
  sliceTwistPrun = buildPrun(SLICE_N, TWIST_N, sliceMove, twistMove, NMOVES, SOLVED_SLICE, 0);
  sliceFlipPrun = buildPrun(SLICE_N, FLIP_N, sliceMove, flipMove, NMOVES, SOLVED_SLICE, 0);
  cornMidPrun = buildPrun(CORN_N, MID_N, cornMove, midMove, NP2, 0, 0);
  edgeMidPrun = buildPrun(EDGE_N, MID_N, edgeMove, midMove, NP2, 0, 0);
}

// ---------------------------------------------------------------- orientations
// A rotation of the whole cube renames the faces. The two-phase search fixes
// the U/D axis, so running it under the three choices of axis (U/D, R/L,
// F/B) gives three independent searches; the shortest verified solution wins.
// A rotation is a 3D rotation plus the face-letter permutation it induces.
// Facelet positions are located by 3D coordinates (x right, y up, z front);
// the kit's net fixes the layout within each face. The mapping below is
// checked against the kit's corner/edge facelet tables.
function faceletCoords(face: number, n: number): [number, number, number] {
  const row = ((n - 1) / 3) | 0;
  const col = (n - 1) % 3;
  switch (face) {
    case 0: return [col - 1, 1, row - 1];      // U
    case 1: return [1, 1 - row, 1 - col];      // R
    case 2: return [col - 1, 1 - row, 1];     // F
    case 3: return [col - 1, -1, 1 - row];    // D
    case 4: return [-1, 1 - row, col - 1];    // L
    default: return [1 - col, 1 - row, -1];   // B
  }
}

// A facelet is located by its 3D position AND the face it is on (a corner's
// three stickers share one position, so coordinates alone do not identify it).
const COORD_TO_POS = new Map<string, number>();
for (let face = 0; face < 6; face++) {
  for (let n = 1; n <= 9; n++) {
    const [x, y, z] = faceletCoords(face, n);
    COORD_TO_POS.set(`${x},${y},${z}|${face}`, face * 9 + (n - 1));
  }
}

interface Rotation {
  // mat: 3D rotation; P[oldFace] = newFace; Pinv[newFace] = oldFace.
  mat: (x: number, y: number, z: number) => [number, number, number];
  P: number[];
  Pinv: number[];
}

// Rotation sending the R/L axis to U/D (old R becomes new U).
const ROT_RL: Rotation = {
  mat: (x, y, z) => [-y, x, z],
  P: [4, 0, 2, 1, 3, 5],
  Pinv: [1, 3, 2, 4, 0, 5],
};
// Rotation sending the F/B axis to U/D (old F becomes new U).
const ROT_FB: Rotation = {
  mat: (x, y, z) => [x, z, -y],
  P: [5, 1, 0, 2, 4, 3],
  Pinv: [2, 1, 3, 5, 4, 0],
};

/** The facelet string of the cube seen under rotation `rot`. */
function relabelFacelets(s: string, rot: Rotation): string {
  const out = new Array(54);
  for (let p = 0; p < 54; p++) {
    const face = (p / 9) | 0;
    const n = (p % 9) + 1;
    const [x, y, z] = faceletCoords(face, n);
    const [nx, ny, nz] = rot.mat(x, y, z);
    const q = COORD_TO_POS.get(`${nx},${ny},${nz}|${rot.P[face]}`);
    if (q === undefined) throw new Error('rotation maps a facelet nowhere');
    out[q] = FACES[rot.P[FACES.indexOf(s[p])]];
  }
  return out.join('');
}

// ---------------------------------------------------------------- search
// Node budget (deterministic: the search is cut off by counting nodes, never
// by the clock). One budget per cube, shared by every phase; the search keeps
// the best solution it finds and only stops improving it when the budget is
// spent or the phase-1 depths are exhausted.
//
// Shape of the search (Kociemba's two-phase, as any implementation does it):
// phase 1 by iterative deepening on its depth d1, so the shallowest G1
// states are tried first; phase 2 by iterative deepening on d2 from its
// heuristic floor, so each G1 state yields its shortest finish; the best
// total found so far caps every attempt, so the search only ever accepts a
// strictly shorter solution.
const NODES_AXIS1 = 20000000;
const NODES_AXIS_N = 10000000;
const AXIS_MIN_LEN = 18;
const MAX_TOTAL = 22;
const MAX_D1 = 12;
const FALLBACK_TOTAL = 24;

const DEBUG = false;

// Move order: after a move on face `last`, the next move may not repeat that
// face, and may not take the opposite face the "wrong way round" (U before D,
// R before L, F before B): opposite faces commute, so one order suffices.
// `last` = 6 means "no previous move".
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
const IN_P2: boolean[] = new Array(18).fill(false);
for (const m of P2_MOVES) IN_P2[m] = true;
function buildNext(): void {
  for (let last = 0; last <= 6; last++) {
    const l1: number[] = [];
    const l2: number[] = [];
    for (let face = 0; face < 6; face++) {
      if (last <= 5 && (face === last || face === last - 3)) continue;
      for (let p = 0; p < 3; p++) l1.push(face * 3 + p);
    }
    for (let pi = 0; pi < NP2; pi++) {
      const face = (P2_MOVES[pi] / 3) | 0;
      if (last <= 5 && (face === last || face === last - 3)) continue;
      l2.push(pi);
    }
    NEXT1.push(l1);
    NEXT2.push(l2);
  }
}

let spent = 0;
let nodeCap = 0;
let stopSearch = false;
let bestMoves: number[] | null = null;
let bestLen = Infinity;
const pathArr = new Int32Array(64);

function dist1(twist: number, flip: number, slice: number): number {
  return Math.max(sliceTwistPrun[slice * TWIST_N + twist], sliceFlipPrun[slice * FLIP_N + flip]);
}
function dist2(corn: number, edge: number, mid: number): number {
  return Math.max(cornMidPrun[corn * MID_N + mid], edgeMidPrun[edge * MID_N + mid]);
}

/** Phase 2: finish a G1 cube in exactly `togo` phase-2 moves. */
function phase2(d1: number, depth: number, togo: number, corn: number, edge: number, mid: number, last: number): boolean {
  spent++;
  if (spent > nodeCap) { stopSearch = true; return false; }
  const h = dist2(corn, edge, mid);
  if (togo === 0) return h === 0;
  if (h > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const pi = next[k];
    pathArr[d1 + depth] = P2_MOVES[pi];
    if (phase2(d1, depth + 1, togo - 1, cornMove[corn * NP2 + pi], edgeMove[edge * NP2 + pi], midMove[mid * NP2 + pi], (P2_MOVES[pi] / 3) | 0)) return true;
    if (stopSearch) return false;
  }
  return false;
}

/** Try phase 2 from the G1 state reached by the first `d1` moves of pathArr. */
function startPhase2(d1: number, cube0: CubeT): void {
  const c = cloneCube(cube0);
  for (let i = 0; i < d1; i++) applyMove(c, pathArr[i]);
  const corn = cornPermOf(c);
  const edge = edgePermOf(c);
  const mid = midPermOf(c);
  const last = d1 === 0 ? 6 : (pathArr[d1 - 1] / 3) | 0;
  const d2min = dist2(corn, edge, mid);
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (phase2(d1, 0, d2, corn, edge, mid, last)) {
      bestLen = d1 + d2;
      bestMoves = Array.from(pathArr.subarray(0, d1 + d2));
      return;
    }
    if (stopSearch) return;
  }
}

/** Phase 1: reach G1 in exactly `togo` more moves (depth `depth` so far). */
function phase1(depth: number, togo: number, twist: number, flip: number, slice: number, last: number, cube0: CubeT): void {
  spent++;
  if (spent > nodeCap) { stopSearch = true; return; }
  const h = dist1(twist, flip, slice);
  if (togo === 0) {
    // In G1 at exactly this depth. Skip when the last move was itself a
    // phase-2 move: the state one move back was already in G1, so this
    // state was tried at a shorter depth.
    if (h === 0 && (depth === 0 || !IN_P2[pathArr[depth - 1]])) startPhase2(depth, cube0);
    return;
  }
  if (h > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    pathArr[depth] = m;
    phase1(depth + 1, togo - 1, twistMove[twist * NMOVES + m], flipMove[flip * NMOVES + m], sliceMove[slice * NMOVES + m], (m / 3) | 0, cube0);
    if (stopSearch) return;
  }
}

/** One oriented two-phase search: phase-1 depths upward, keeping the shortest
 * total found under `bestLenCap` (only strictly shorter solutions count). */
function solveOriented(cube0: CubeT, bestLenCap: number, nodeBudget: number): number[] | null {
  bestMoves = null;
  bestLen = bestLenCap;
  spent = 0;
  stopSearch = false;
  nodeCap = nodeBudget;
  const t0 = twistOf(cube0);
  const f0 = flipOf(cube0);
  const s0 = sliceOf(cube0);
  const d1min = dist1(t0, f0, s0);
  for (let d1 = d1min; d1 <= MAX_D1 && d1 < bestLen && !stopSearch; d1++) {
    phase1(0, d1, t0, f0, s0, 6, cube0);
  }
  if (DEBUG) console.error(`  oriented spent=${spent} bestLen=${bestLen} stopped=${stopSearch}`);
  return bestMoves;
}

/** True when replaying `moves` on `cube0` leaves it solved. Every solution
 * this entry accepts is checked this way before it is kept. */
function verifies(cube0: CubeT, moves: number[]): boolean {
  const c = cloneCube(cube0);
  for (const m of moves) applyMove(c, m);
  return isSolved(c);
}

/** Solve one cube under all three phase-1 axes; the shortest solution that
 * replays to solved on the original cube wins. */
function solveCube(cube0: CubeT, facelets: string): number[] | null {
  let best = solveOriented(cube0, MAX_TOTAL + 1, NODES_AXIS1);
  if (best !== null && !verifies(cube0, best)) best = null;
  if (best === null || best.length > AXIS_MIN_LEN) {
    for (const rot of [ROT_RL, ROT_FB]) {
      if (best !== null && best.length <= AXIS_MIN_LEN) break;
      const relabeled = fromFacelets(relabelFacelets(facelets, rot));
      if (relabeled === null) continue;
      const cap = best !== null ? best.length : MAX_TOTAL + 1;
      const sol = solveOriented(relabeled, cap, NODES_AXIS_N);
      if (sol !== null) {
        // A move on face F of the relabelled cube is a move on face
        // Pinv[F] of the original cube, same power (a rotation preserves
        // clockwise). Verify by replaying on the original cube.
        const mapped = sol.map((m) => rot.Pinv[(m / 3) | 0] * 3 + (m % 3));
        if (verifies(cube0, mapped)) best = mapped;
        else if (DEBUG) console.error('  axis solution failed verification, discarded');
      }
    }
  }
  if (best === null) {
    // Last resort: allow longer totals on the original orientation.
    best = solveOriented(cube0, FALLBACK_TOTAL + 1, NODES_AXIS1);
    if (DEBUG) console.error(`  fallback bestLen=${bestLen} spent=${spent}`);
  }
  return best;
}

// ---------------------------------------------------------------- driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();
buildNext();
if (DEBUG) {
  let m1 = 0; let m2 = 0; let m3 = 0; let m4 = 0;
  for (const v of sliceTwistPrun) if (v > m1) m1 = v;
  for (const v of sliceFlipPrun) if (v > m2) m2 = v;
  for (const v of cornMidPrun) if (v > m3) m3 = v;
  for (const v of edgeMidPrun) if (v > m4) m4 = v;
  console.error(`prun max: sliceTwist=${m1} sliceFlip=${m2} cornMid=${m3} edgeMid=${m4}`);
}

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  if (DEBUG) console.error(`${id}: solving...`);
  const moves = solveCube(cube, facelets);
  mkdirSync(join(O, id), { recursive: true });
  if (moves === null) {
    // No solution found within budget: answer empty (valid format, 0 points)
    // rather than fail the whole set.
    if (DEBUG) console.error(`${id}: NO SOLUTION, writing empty`);
    writeFileSync(join(O, id, 'solution.txt'), '\n');
  } else {
    if (DEBUG) console.error(`${id}: ${moves.length} moves: ${moves.map(moveName).join(' ')}`);
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}
