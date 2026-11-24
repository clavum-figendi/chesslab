# Sage: a chess network written by hand, then tuned

Sage picks a move in one forward pass through a sparse ReLU network. There is no search, no
lookahead and no board simulation at play time. The network reads the same 768 inputs as
every Chess Lab policy (12 piece planes × 64 squares, from the side to move) and writes one
score per move (20,480 outputs). Illegal moves are masked afterwards.

What makes it different from Pocket and Atlas: most of its weights are **written**, as exact
circuits, and only the last layer is **fitted** to a teacher.

## 1. The circuits (written)

`tools/sage/graph.mjs` is a small compiler for hand-written circuits. Expressions are linear
combinations of inputs and neurons; adding and scaling them is free, and only `relu()` creates
a neuron. Interval bounds remove ReLUs that can never switch, identical neurons are shared
(hash-consing), and unused neurons are pruned before writing the generic `ASTRANN1` format
read by `src/network.mjs`. Boolean helpers (`and`, `not`, `atLeast1`, `atLeast2`, `gate`) are
exact for 0/1 values.

`tools/sage/features.mjs` uses it to compute, for **every candidate move**, a set of named,
exact chess facts:

| Group | Examples (per move) |
|---|---|
| Material | piece captured; "takes X but can be taken back" |
| Safety | cheapest enemy attacker of the destination *after* the move (the origin square is treated as empty, so x-rays through it count), whether it is defended there, outnumbered exchanges, exposing a rook/queen to a slider |
| Escape | the moving piece was attacked (by which class) and defended or not |
| Attack | check, safe check, discovered check, attacking a target worth more or undefended, forks, discovered attacks, **checkmate** |
| Defence | defending a hanging pawn/minor/major, capturing the attacker of a hanging piece, blocking an attack, abandoning the only defender of a piece |
| Placement | tapered (middlegame/endgame) piece-square terms, mobility gained, rooks to open files |
| Pawns, King | passed-pawn pushes by rank, promotion, castling, shelter pawn moves, squares next to the enemy king attacked |

Slider attacks use first-hit circuits: square *k* on a ray is hit when it holds the target and
no earlier square is occupied, `relu(target_k − Σ occupancy_before_k)`. Checkmate is detected
for checks by the moved piece: the checker cannot be taken, no enemy piece can interpose, and
every king flight square is occupied by the king's own side or covered (with the king treated
as transparent for the checking line).

`tests/sage.test.mjs` checks the circuits against chess.js on every legal move of 60 random
positions (more than 1,500 moves): the destination-danger class, defence, captures and
checks agree exactly, and no claimed mate is false.

## 2. The final layer (fitted)

Each move's score is a weighted sum of its features: 1,733 coefficients, all
interpretable (`evaluation/sage/weights.json` lists every one by name). The checkmate weights
are authored and pinned at +25; everything else is fitted.

- **Teacher:** Stockfish 16 at depth 9 scores *every* legal move (MultiPV = all).
- **Data:** 56,591 positions from 550 games (`tools/sage/generate.mjs`). Games start from
  random ECO prefixes and continue with moves sampled from the teacher's scores at a per-game
  temperature, plus occasional random moves, so the data covers clean play and blunders. A
  second batch is *on-policy*: Sage itself plays one side, so it learns from the positions it
  actually reaches.
- **Objective:** soft cross-entropy between the softmax of Sage's scores and the softmax of the
  teacher's centipawns at T = 60 cp, with L2 regularization (1e-4). This is convex; L-BFGS
  finds the global optimum deterministically (`tools/sage/fit.mjs`).

Because the target is a softmax, Sage's scores convert to move probabilities. The final layer
is built as one neuron per feature group per move, so the app can show *why* a move scored
well (the Insight panel's bars). The groups add up exactly to the move's score.

## 3. Results

Held-out positions come from 30 separate games scored by Stockfish 16 at depth 10 (4,333
positions; scores clipped to ±1000 cp). Matches use paired openings with colours swapped.

| | Agrees with Stockfish | Average loss | Blunders (≥ 200 cp) |
|---|---|---|---|
| **Sage** | **43.1%** | **55.5 cp** | **7.7%** |
| Atlas | 40.1% | 63.5 cp | 8.7% |
| Pocket | 37.8% | 73.2 cp | 10.4% |

| Match | Games | Score | Elo difference |
|---|---|---|---|
| Sage vs Atlas | 100 | 67% (+49 =36 −15) | +123 |
| Sage vs Pocket | 60 | 83% (+43 =13 −4) | +269 |
| Sage vs Stockfish (skill 0, depth 1) | 40 | 30% (+9 =6 −25) | −147 |
| Atlas vs Stockfish (skill 0, depth 1) | 40 | 7.5% (+1 =4 −35) | −436 |
| Sage vs DeepMind 9M | 6 (stopped early) | 0% | — |

Elo differences are from score percentages only, with wide error bars (±60–100 Elo at these
sample sizes). Raw games are in `evaluation/sage/match-*.json`.

## 4. Limits

- No search means no multi-move tactics: Sage sees one move deep through its circuits and
  nothing beyond. Most remaining blunders allow a two-move combination or ignore a mating
  attack against its own king.
- Some circuits are approximations: x-ray batteries count only the first attacker, pins are
  ignored when judging who can recapture, and mate detection ignores pinned interposers.
- The network is 21 MiB (327k neurons, 2.2M sparse edges) and takes about 10 ms per move in
  Node.

## Reproduce

```sh
# teacher data (Stockfish 16 binary at .cache/engines/root/usr/games/stockfish or STOCKFISH_PATH)
node tools/sage/generate.mjs --out data/sage/train-0.ndjson --games 700 --depth 9 --seed train0
node tools/sage/generate.mjs --out data/sage/onpolicy-0.ndjson --games 400 --depth 9 --seed onpolicy0 --policy public/models/sage.bin
node tools/sage/generate.mjs --out data/sage/heldout.ndjson --games 30 --depth 10 --seed heldout
# compile, fit, write public/models/sage.bin, manifest entry and evaluation/sage/weights.json
L2=1e-4 node --max-old-space-size=6500 tools/sage/train.mjs data/sage/train-*.ndjson data/sage/onpolicy-*.ndjson
# evaluate and play matches
node tools/sage/evaluate.mjs data/sage/heldout.ndjson --models sage,atlas-v8,pocket-plus
node tools/sage/match.mjs --a sage --b atlas-v8 --pairs 50
```

Training data is not committed (about 90 MB); the generator is seeded, and every run writes
its data sizes and the weights it found to `evaluation/sage/weights.json`.
