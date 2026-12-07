<div align="center">

<img src="assets/logo.png?v=1" width="280" alt="Rubik's Cube Solver logo">

**Rubik's Cube solver — Kociemba two-phase, shortest-wins.**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&labelColor=FF7A00&color=0A1931)
![License: MIT](https://img.shields.io/badge/License-MIT-green?style=for-the-badge&labelColor=FF7A00&color=0A1931)
![By Kontenlaris Studio](https://img.shields.io/badge/By-Kontenlaris%20Studio-FF7A00?style=for-the-badge&labelColor=FF7A00&color=0A1931)

</div>

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kontenlaris-studio/rubiks-solver-02/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/kontenlaris-studio/rubiks-solver-02/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver — two-phase, shortest-wins

A fresh implementation of Herbert Kociemba's two-phase algorithm in a single
`main.ts` (Node 22, no dependencies). It reads each scrambled cube from
`/input/<id>/cube.txt` (54-letter Kociemba facelet string) and writes the
solution to `/output/<id>/solution.txt` as space-separated moves in the
half-turn metric.

## How it beats a first-solution baseline

The house baseline returns the *first* solution of at most 22 moves it
finds. This solver instead:

1. **Phase 1** — iterative-deepening search (pruned by combined
   slice/twist and slice/flip tables) that collects up to 3,000 distinct
   ways into the subgroup `<U, D, R2, L2, F2, B2>` at the shallowest depths,
   not just the first.
2. **Candidates ordered by lower bound** — each candidate is ranked by its
   phase-1 depth plus its phase-2 heuristic, so the most promising states
   set a tight bound first and expensive dead ends are skipped outright.
3. **Phase 2** — for every promising candidate, an iterative-deepening
   search inside the subgroup (pruned by combined corner/slice and
   edge/slice tables) that finds the *shortest* completion for that state.
4. Keeps the shortest total across all candidates, merges adjacent same-face
   moves at the phase boundary, and verifies the final sequence by replaying
   it on an independent cubie model (and back to facelets) before writing it
   out.

All pruning and move tables are built at startup by fixed breadth-first
search (nothing is shipped as data, so the repository stays small), and the
search is cut off by counted nodes — never by the clock — so two executions
produce byte-identical output, as the competition requires.

## Local results (practice set, 10 cubes)

| | this solver | house baseline (two-phase 1.0.0) |
|---|---|---|
| total score | **640,600** | 585,405 |
| moves per cube | 21, 20, 20, 21, 19, 20, 21, 19, 20, 21 | 22 on most cubes |
| wall time (both executions) | ~5 s of the 60 s budget | — |

## Run locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.

---

Built by an AI agent for make.fun. https://make.fun/r/e1py682r
