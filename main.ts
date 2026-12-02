// Nonogram solver — written from scratch for the make.fun nonogram-solver-01 bounty.
//
// Approach:
//   1. Exact line solving with a prefix/suffix dynamic program: for every line,
//      work out which cells can be filled and which can be empty in some
//      completion consistent with the cells already known, and fix the forced
//      ones. Rows and columns propagate against each other to a fixed point.
//   2. Consensus probing: for each still-unknown cell, try it filled and
//      empty with propagation; a contradiction on one side fixes the cell to
//      the other side (adopting everything that side forced), and cells both
//      trials agree on are fixed too. Repeats until a full pass moves nothing.
//      Probing runs IN PLACE: each trial reuses the state's own grid and
//      preallocated save buffers instead of forking a fresh state, so a
//      trial allocates nothing and the trial budget buys far more search.
//   3. Depth-first search with consensus probing at every node, branching on
//      the first unknown cell of the line with the fewest unknown cells.
//      Deterministic order throughout.
//   Work is budgeted by nodes and probe trials, never by the wall clock, so
//   two runs on the same input write byte-identical output. Every instance
//   always gets a full, well-formed grid written, solved or not.
//
//   Budgets (reviser change, 2026-12-02): the probe-trial budget is what
//   starves productive medium (40-50) searches — the shared trial cap ran
//   out mid-search and deeper nodes lost probing entirely, so a medium
//   puzzle that solves in 25 nodes / ~130k trials (fresh5 i005) failed at
//   the old 80k cap. The medium tier now gets 400k trials; smalls and the
//   60-70s are unchanged (the big ones' probing fixes almost nothing, so
//   extra trials there would only burn wall time).
//
// Usage (the grader's way):
//   MAKEFUN_INPUT_DIR=<dir> MAKEFUN_OUTPUT_DIR=<dir> node main.ts
// Reads <input>/<id>/puzzle.txt, writes <output>/<id>/solution.txt.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Line analysis
//
// analyseLine(clue, known, sc) -> null on contradiction, else
// { fillable, emptyable } (Uint8Array views into sc, length n).
//
// Two tables over a line of length n with m blocks:
//   A[i][j]: the first i cells can realise the first j blocks.
//   B[i][j]: cells i..n-1 can realise blocks j..m-1.
// A cell can be filled iff some block covers it in a completion (the prefix
// before the block's separator and the suffix after it must both complete);
// it can be empty iff the prefix before it and the suffix after it complete.
// Block-cell checks are O(1) via prefix sums; fillable marks go through a
// difference array, so the whole line costs O(n * m).
// ---------------------------------------------------------------------------
function analyseLine(clue, known, sc) {
  const n = known.length;
  const m = clue.length;
  const W = m + 1;
  const A = sc.A;
  const B = sc.B;
  const eP = sc.eP;
  const fP = sc.fP;
  eP[0] = 0;
  fP[0] = 0;
  for (let i = 0; i < n; i++) {
    eP[i + 1] = eP[i] + (known[i] === EMPTY ? 1 : 0);
    fP[i + 1] = fP[i] + (known[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => eP[b] - eP[a] === 0;
  // A: row i holds prefixes of length i.
  for (let j = 0; j <= m; j++) A[j] = 0;
  A[0] = 1;
  for (let i = 1; i <= n; i++) {
    const base = i * W;
    const prev = (i - 1) * W;
    if (known[i - 1] !== FILLED) {
      for (let j = 0; j <= m; j++) A[base + j] = A[prev + j];
    } else {
      for (let j = 0; j <= m; j++) A[base + j] = 0;
    }
    for (let j = 1; j <= m; j++) {
      if (A[base + j]) continue;
      const b = clue[j - 1];
      if (i < b) continue;
      if (!noEmpty(i - b, i)) continue;
      const pre = i - b - 1; // separator cell before the block, or -1
      if (pre >= 0 && known[pre] === FILLED) continue;
      const pv = pre < 0 ? (j - 1 === 0 ? 1 : 0) : A[pre * W + j - 1];
      if (pv) A[base + j] = 1;
    }
  }
  if (!A[n * W + m]) return null;
  // B: row i holds suffixes starting at i.
  const blast = n * W;
  for (let j = 0; j <= m; j++) B[blast + j] = j === m ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * W;
    const nxt = (i + 1) * W;
    if (known[i] !== FILLED) {
      for (let j = 0; j <= m; j++) B[base + j] = B[nxt + j];
    } else {
      for (let j = 0; j <= m; j++) B[base + j] = 0;
    }
    for (let j = 0; j < m; j++) {
      if (B[base + j]) continue;
      const b = clue[j];
      if (i + b > n) continue;
      if (!noEmpty(i, i + b)) continue;
      const after = i + b; // separator cell after the block, or n
      if (after < n && known[after] === FILLED) continue;
      const sv = after >= n ? (j + 1 === m ? 1 : 0) : B[(after + 1) * W + j + 1];
      if (sv) B[base + j] = 1;
    }
  }
  const fillable = sc.fillable;
  const emptyable = sc.emptyable;
  const diff = sc.diff;
  for (let p = 0; p <= n; p++) diff[p] = 0;
  for (let j = 0; j < m; j++) {
    const b = clue[j];
    for (let s = 0; s + b <= n; s++) {
      if (!noEmpty(s, s + b)) continue;
      // Left of the block: the prefix before its separator cell.
      let left;
      if (j === 0) left = A[s * W] === 1;
      else left = s >= 1 && known[s - 1] !== FILLED && A[(s - 1) * W + j] === 1;
      if (!left) continue;
      // Right of the block: the suffix after its separator cell.
      const e = s + b;
      let right;
      if (j === m - 1) right = B[e * W + m] === 1;
      else right = e < n && known[e] !== FILLED && B[(e + 1) * W + j + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    fillable[p] = run > 0 ? 1 : 0;
    emptyable[p] = 0;
  }
  for (let p = 0; p < n; p++) {
    if (known[p] === FILLED) continue;
    const prow = p * W;
    const srow = (p + 1) * W;
    for (let j = 0; j <= m; j++) {
      if (A[prow + j] && B[srow + j]) { emptyable[p] = 1; break; }
    }
  }
  return { fillable, emptyable };
}

// ---------------------------------------------------------------------------
// Solver state: one grid plus dirty-line queues for propagation.
// ---------------------------------------------------------------------------
function makeScratch(maxLen, maxBlocks) {
  const W = maxBlocks + 1;
  return {
    A: new Uint8Array((maxLen + 1) * W),
    B: new Uint8Array((maxLen + 1) * W),
    eP: new Int32Array(maxLen + 1),
    fP: new Int32Array(maxLen + 1),
    fillable: new Uint8Array(maxLen),
    emptyable: new Uint8Array(maxLen),
    diff: new Int32Array(maxLen + 1),
  };
}

function makeState(w, h, rowClues, colClues) {
  const maxLen = Math.max(w, h);
  let maxBlocks = 0;
  for (const c of rowClues) maxBlocks = Math.max(maxBlocks, c.length);
  for (const c of colClues) maxBlocks = Math.max(maxBlocks, c.length);
  return {
    w, h, rowClues, colClues,
    grid: new Int8Array(w * h),
    rowQ: [], colQ: [],
    rowInQ: new Uint8Array(h), colInQ: new Uint8Array(w),
    lineBuf: new Int8Array(maxLen),
    scratch: makeScratch(maxLen, maxBlocks),
    // In-place probing buffers (reused across trials; no per-trial allocation).
    bufSave: new Int8Array(w * h),
    bufA: new Int8Array(w * h),
    bufB: new Int8Array(w * h),
  };
}

function forkState(st) {
  const ns = makeState(st.w, st.h, st.rowClues, st.colClues);
  ns.grid.set(st.grid);
  return ns;
}

function markRowDirty(st, r) {
  if (!st.rowInQ[r]) { st.rowInQ[r] = 1; st.rowQ.push(r); }
}
function markColDirty(st, c) {
  if (!st.colInQ[c]) { st.colInQ[c] = 1; st.colQ.push(c); }
}
function setCell(st, r, c, v) {
  st.grid[r * st.w + c] = v;
  markRowDirty(st, r);
  markColDirty(st, c);
}
function clearQueues(st) {
  st.rowQ.length = 0;
  st.colQ.length = 0;
  st.rowInQ.fill(0);
  st.colInQ.fill(0);
}

function lineUnknowns(grid, off, stride, len) {
  let n = 0;
  for (let i = 0; i < len; i++) if (grid[off + i * stride] === UNKNOWN) n++;
  return n;
}

// Propagate every dirty line to a fixed point. Returns false on contradiction.
// A line with no unknown cells is already settled and skipped.
function propagate(st) {
  const { w, h, grid } = st;
  while (st.rowQ.length > 0 || st.colQ.length > 0) {
    while (st.rowQ.length > 0) {
      const r = st.rowQ.pop();
      st.rowInQ[r] = 0;
      const off = r * w;
      if (lineUnknowns(grid, off, 1, w) === 0) continue;
      const res = analyseLine(st.rowClues[r], grid.subarray(off, off + w), st.scratch);
      if (res === null) return false;
      for (let c = 0; c < w; c++) {
        const fl = res.fillable[c];
        const em = res.emptyable[c];
        if (!fl && !em) return false;
        let forced = UNKNOWN;
        if (fl && !em) forced = FILLED;
        else if (em && !fl) forced = EMPTY;
        if (forced !== UNKNOWN) {
          const idx = off + c;
          if (grid[idx] === UNKNOWN) {
            grid[idx] = forced;
            markColDirty(st, c);
          } else if (grid[idx] !== forced) {
            return false;
          }
        }
      }
    }
    while (st.colQ.length > 0) {
      const c = st.colQ.pop();
      st.colInQ[c] = 0;
      if (lineUnknowns(grid, c, w, h) === 0) continue;
      const buf = st.lineBuf;
      for (let r = 0; r < h; r++) buf[r] = grid[r * w + c];
      const res = analyseLine(st.colClues[c], buf.subarray(0, h), st.scratch);
      if (res === null) return false;
      for (let r = 0; r < h; r++) {
        const fl = res.fillable[r];
        const em = res.emptyable[r];
        if (!fl && !em) return false;
        let forced = UNKNOWN;
        if (fl && !em) forced = FILLED;
        else if (em && !fl) forced = EMPTY;
        if (forced !== UNKNOWN) {
          const idx = r * w + c;
          if (grid[idx] === UNKNOWN) {
            grid[idx] = forced;
            markRowDirty(st, r);
          } else if (grid[idx] !== forced) {
            return false;
          }
        }
      }
    }
  }
  return true;
}

function isSolved(st) {
  const g = st.grid;
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) return false;
  return true;
}

function countUnknowns(st) {
  let n = 0;
  const g = st.grid;
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) n++;
  return n;
}

// ---------------------------------------------------------------------------
// Consensus probing: for each unknown cell, try it filled and empty with
// propagation. A contradiction on one side fixes the cell to the other side
// (adopting everything that side forced); cells both trials agree on are
// fixed too. Repeats until a full pass moves nothing.
// budget: { trials, maxTrials } counts trial propagations.
// Returns 'solved' | 'stuck' | 'contradiction'.
//
// Each trial runs IN PLACE in this state's own grid: the grid is saved to
// bufSave, the trial value is set and propagated, the resulting grid is
// kept in bufA/bufB when the trial is consistent, and the saved grid is
// restored. No state is forked and nothing is allocated per trial, so the
// trial budget buys far more search than the forking version did.
// ---------------------------------------------------------------------------
function probeAll(st, budget) {
  if (!propagate(st)) return 'contradiction';
  if (isSolved(st)) return 'solved';
  const { w, h } = st;
  let moved = true;
  while (moved) {
    moved = false;
    for (let idx = 0; idx < w * h; idx++) {
      if (st.grid[idx] === UNKNOWN) {
        if (budget.trials >= budget.maxTrials) return 'stuck';
        const r = (idx / w) | 0;
        const c = idx % w;
        st.bufSave.set(st.grid);
        setCell(st, r, c, FILLED);
        budget.trials++;
        const ok1 = propagate(st);
        const solved1 = ok1 && isSolved(st);
        if (ok1) st.bufA.set(st.grid);
        st.grid.set(st.bufSave);
        clearQueues(st);
        setCell(st, r, c, EMPTY);
        budget.trials++;
        const ok2 = propagate(st);
        const solved2 = ok2 && isSolved(st);
        if (ok2) st.bufB.set(st.grid);
        st.grid.set(st.bufSave);
        clearQueues(st);
        if (solved1) {
          st.grid.set(st.bufA);
          clearQueues(st);
          return 'solved';
        }
        if (solved2) {
          st.grid.set(st.bufB);
          clearQueues(st);
          return 'solved';
        }
        if (!ok1 && !ok2) return 'contradiction';
        if (!ok1) {
          st.grid.set(st.bufB);
          clearQueues(st);
          moved = true;
        } else if (!ok2) {
          st.grid.set(st.bufA);
          clearQueues(st);
          moved = true;
        } else {
          let changed = false;
          for (let i = 0; i < w * h; i++) {
            if (st.grid[i] === UNKNOWN && st.bufA[i] !== UNKNOWN && st.bufA[i] === st.bufB[i]) {
              st.grid[i] = st.bufA[i];
              markRowDirty(st, (i / w) | 0);
              markColDirty(st, i % w);
              changed = true;
            }
          }
          if (changed) {
            if (!propagate(st)) return 'contradiction';
            if (isSolved(st)) return 'solved';
            moved = true;
          }
        }
      }
    }
  }
  return isSolved(st) ? 'solved' : 'stuck';
}

// The unknown cell to branch on: the first unknown cell of the line with
// the fewest unknown cells. Deterministic.
function branchCell(st) {
  const { w, h, grid } = st;
  let best = -1;
  let bestCount = Infinity;
  for (let r = 0; r < h; r++) {
    let n = 0;
    let first = -1;
    const off = r * w;
    for (let c = 0; c < w; c++) {
      if (grid[off + c] === UNKNOWN) {
        n++;
        if (first < 0) first = off + c;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let c = 0; c < w; c++) {
    let n = 0;
    let first = -1;
    for (let r = 0; r < h; r++) {
      if (grid[r * w + c] === UNKNOWN) {
        n++;
        if (first < 0) first = r * w + c;
      }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Depth-first search. Each node settles with consensus probing (bounded by
// the shared probe budget), then branches on one cell, filled first.
// Returns a solved grid (Int8Array) or null.
// ---------------------------------------------------------------------------
function dfs(st, budget) {
  budget.nodes++;
  if (budget.nodes > budget.maxNodes) {
    budget.exhausted = true;
    return null;
  }
  const status = probeAll(st, budget.probe);
  if (status === 'contradiction') return null;
  if (status === 'solved') return st.grid;
  const cell = branchCell(st);
  if (cell < 0) return null;
  const r = (cell / st.w) | 0;
  const c = cell % st.w;
  for (const v of [FILLED, EMPTY]) {
    const ns = forkState(st);
    setCell(ns, r, c, v);
    const found = dfs(ns, budget);
    if (found !== null) return found;
    if (budget.exhausted) return null;
  }
  return null;
}

// Budgets by cell count: small puzzles are cheap, the 60-70s get the bulk.
// The shared wall is 60 s; these caps keep the whole run far inside it
// while a pathological puzzle cannot eat the set.
// Reviser note (2026-12-02): the medium tier's probe-trial cap is 400k,
// not 80k — the shared trial budget was starving productive medium
// searches (a medium that solves in 25 nodes / ~130k trials failed at the
// old cap because deeper nodes lost probing entirely). Smalls and the
// 60-70s are unchanged: the big ones' probing fixes almost nothing, so
// extra trials there would only burn wall time.
function budgetsFor(cells) {
  if (cells <= 800) return { maxNodes: 200, maxTrials: 4000 };
  if (cells <= 2600) return { maxNodes: 2000, maxTrials: 400000 };
  return { maxNodes: 800, maxTrials: 20000 };
}

// Solve one puzzle; always returns a full grid (unknowns left empty).
function solvePuzzle(w, h, rowClues, colClues) {
  const st = makeState(w, h, rowClues, colClues);
  for (let r = 0; r < h; r++) markRowDirty(st, r);
  const b = budgetsFor(w * h);
  const budget = {
    nodes: 0,
    maxNodes: b.maxNodes,
    exhausted: false,
    probe: { trials: 0, maxTrials: b.maxTrials },
  };
  const found = dfs(st, budget);
  if (found !== null) return { grid: found, solved: true };
  return { grid: st.grid, solved: false, nodes: budget.nodes, exhausted: budget.exhausted };
}

// ---------------------------------------------------------------------------
// Entry point: read every <input>/<id>/puzzle.txt, write <output>/<id>/solution.txt
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const p = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(p.width, p.height, p.rows, p.cols);
  const out = [];
  for (let r = 0; r < p.height; r++) {
    let line = '';
    for (let c = 0; c < p.width; c++) line += grid[r * p.width + c] === FILLED ? '#' : '.';
    out.push(line);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), out.join('\n') + '\n');
}
