# Rubik's Cube Solver — 6 December 2026

[![rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/czs200000/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/czs200000/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for [rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) — solve ten scrambled 3×3×3 cubes as short as possible, in one 60-second run, in the half-turn metric.

My own implementation of Kociemba's two-phase algorithm, written from scratch in dependency-free TypeScript (`main.ts`, Node 22). Phase 1 drives a cube into the subgroup G1 (corners and edges oriented, UD-slice edges in the slice); phase 2 finishes it with quarter turns of U/D and half turns of R/L/F/B. Both phases are IDA* over coordinates with pruning tables built at startup by breadth-first search:

- phase 1: corner twist (3^7), edge flip (2^11), slice C(12,4), pruned by the two combined tables (slice, twist) and (slice, flip)
- phase 2: corner permutation (8!), UD-edge permutation (8!), slice-edge permutation (4!), pruned by (corner, mid) and (edge, mid)

Three things make it shorter than the house baseline (a first-solution two-phase at 22 moves):

1. **Iterative deepening on the phase-1 depth** — the shallowest G1 states are tried first, instead of diving to depth 12 and taking whatever turns up.
2. **Iterative deepening on the phase-2 depth** — each G1 state yields its shortest finish, not the first one the search stumbles on.
3. **All three phase-1 axes** — the search runs with U/D, R/L and F/B as the phase-1 axis (the cube is relabelled by a whole-cube rotation for the other two) and keeps the shortest solution that replays to solved on the original cube.

The search is cut off by node budgets, never by the wall clock, so two runs agree byte for byte. Every accepted solution is verified by replaying it on the original cube before it is kept.

## Practice score

On the kit's practice set: **697,332** (house baseline: 585,405), all ten cubes answered. Move counts: 19, 20, 19, 20, 19, 19, 20, 18, 19, 18. Full run takes about 15 seconds on this machine, well inside the 60-second wall.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for each of the ten instances.
