# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/calebakinjomo/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/calebakinjomo/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A from-scratch exact nonogram solver, built for the
[make.fun bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202)
"Build the best nonogram solver, 2 December 2026".

## How it works

`main.ts` (Node 22, plain JavaScript in an erasable-TS file, no dependencies)
reads `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` for
every instance in one run:

1. **Exact line solving** — a prefix/suffix dynamic program works out, for
   every row and column, which cells can be filled and which can be empty in
   some completion consistent with the cells already known, and fixes the
   forced ones. Rows and columns propagate against each other to a fixed
   point. Block checks are O(1) via prefix sums; fillable marks go through a
   difference array, so a line costs O(length × blocks).
2. **Consensus probing** — for each still-unknown cell, both values are tried
   with propagation. A contradiction on one side fixes the cell to the other
   side (adopting everything that side forced); cells both trials agree on
   are fixed too. Repeats until a full pass moves nothing.
3. **Depth-first search** — consensus probing at every node, branching on
   the first unknown cell of the line with the fewest unknown cells.
   Deterministic order throughout.

Work is budgeted by nodes and probe trials, never by the wall clock, so two
runs on the same input write byte-identical output. Every instance always
gets a full, well-formed grid written, solved or not.

## Results (practice set, measured)

| Instance | Size | Result |
| --- | --- | --- |
| i001–i004 | 22×17 – 30×24 | solved |
| i005–i006 | 44×43, 49×40 | solved |
| i007–i010 | 60×67 – 65×69 | unsolved (partial grid) |

**Practice score: 600,000 / 1,000,000** (house baseline line-guess 1.0.0:
200,000). Total runtime ≈ 9 s for the whole set (limit 60 s), deterministic
across two runs (byte-identical output).

On freshly drawn sets from the published generator the same solver scores
400,000–600,000 (the 40–50 puzzles are borderline for probing; the 60–70
puzzles at ~50% density resist single-cell probing — the reference solver
stalls on them identically).

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
