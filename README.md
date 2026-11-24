# Chess Lab

Play chess against small neural networks that pick a move in one forward pass, with no search, on your own device.

[Play](https://clavum-figendi.github.io/chesslab/) · [Laptop player](https://clavum-figendi.github.io/chesslab/downloads/astra-chess-laptop.zip) · [How Sage works](docs/SAGE.md) · [Earlier release notes](docs/RELEASE-V8.md)

![Chess Lab on desktop](evaluation/sage/ui-desktop.png)

## Play

Pick an opponent, a colour and a clock, then press **Play**. Drag or tap pieces. Everything runs on your device; no opponent searches ahead.

| Opponent | What it is |
|---|---|
| **Sage** (default) | Hand-written chess circuits (attacks, exchanges, forks, escapes, mates) with a fitted last layer. Beats Atlas 67% over 100 games. [How it works](docs/SAGE.md) |
| Atlas | Earlier large hand-built circuit |
| Pocket | Earlier small hand-built circuit |
| DeepMind 9M | Transformer trained on billions of positions (Ruoss et al., 2024). Strongest; 18 MB download, CPU WASM |

**Insight** (eye button) draws the other moves the network liked and, for Sage, bars showing which kinds of reasoning (material, safety, attack, defence…) pushed its choice. **Hint** asks the opponent's network for your move; **Take back** undoes your last move pair. Settings hold board colours, light/dark, legal-move dots, coordinates, premoves and the opening book; *Advanced* holds custom clocks, FEN import, raw scores and model downloads.

Opening books: the ECO default covers 5,575 positions through 32 plies; Lichess 2200+ choices are weighted by game frequency through 12 plies ([provenance](docs/BOOK-SOURCES-V8.md)). PGNs record seed, book source and hash, and takebacks.

## Laptop

Extract the download and install Node.js 22+. No npm installation, Python, GPU or API key is needed for play.

```
node laptop/cli.mjs --model sage --book --seed my-game
node laptop/cli.mjs --model atlas --book --seed my-game
node laptop/cli.mjs --model atlas --book-source lichess-2200-slow --seed my-game
node laptop/cli.mjs --model pocket-plus --no-book
node laptop/cli.mjs --list-models
```

The first two commands start a UCI session. Configure your chess GUI to invoke Node with the absolute script path and desired arguments. `uci`, `isready`, `ucinewgame`, standard-start/FEN positions, move histories, `go` and `quit` are supported. `--fen "..."` returns a single decision as JSON. The GUI handles match clocks. Changing a depth/node budget does not add search to the player.

The browser automatically draws threefold repetition and the fifty-move rule. Imported FEN positions cannot recover earlier repetition history. Legal moves and game-end rules use chess.js independently of the neural weights.

## Build and reproduce

```
npm ci --ignore-scripts
npm test
npm run build
npm run serve
python3 tests/browser_ui.py   # real-browser checks of the built site (Playwright)
```

Sage is rebuilt from teacher data with the commands in [docs/SAGE.md](docs/SAGE.md#reproduce).

The local server uses port 4173, configurable with `PORT`. The normal build uses checked-in, hash-identified weights and books; it does not rerun training. `public/models/active.json` controls the reduced catalogue. Historical unselected binaries are not distributed. `npm run weights` reconstructs historical variants and their historical manifest, not the V8 release catalogue; it is not a normal release-build step. The pure `rebuildVariant` helper in `tools/rebuild-v8-models.mjs` and its tests reconstruct V8 candidates byte-for-byte from public coefficient reports without publishing them. Books rebuild offline with `npm run book` followed by `node tools/v8-books-build.mjs`.

## Training and evidence

Sage (2026): circuits written with `tools/sage/`, final layer fitted to Stockfish 16 scores on 56,591 positions; held-out average loss 55.5 cp vs Atlas 63.5 and Pocket 73.2. Details and match results in [docs/SAGE.md](docs/SAGE.md).

Earlier work: 
The V8 study tested contrastive and low-rank weight repairs, selected on 95 fresh validation positions, and evaluated 96 final positions plus 20 paired games. Atlas increased best-move matches from 21 to 25; both Atlas versions lost four games. Pocket's candidate regressed in matches and was rejected; DeepMind's edit did not improve move choices. These are not Elo or grandmaster-strength results. See [weight-repair methods and results](docs/WEIGHT-REPAIR-V8.md), including the original runtime-freeze limitation and separately bound reproducibility replay. Neural-only evaluations disable the book.

Historical versioned reports and binaries retain their original identities for reproducibility. The product and current model display names are neutral; existing repository and download URLs remain compatible.

## Sources

- Ruoss et al., [Grandmaster-Level Chess Without Search](https://arxiv.org/html/2402.04494v1).
- [Sparks of Weight-Space Programming](https://rikiyat.github.io/blog/weight-space-programming/).
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0, BSD-2-Clause, for rules and notation.
- Chess pieces by Colin M.L. Burnett (GPLv2+/BSD/GFDL, `public/pieces/LICENSE.txt`); Bricolage Grotesque font (SIL OFL, `public/fonts/OFL.txt`).
- Stockfish and GNU Chess, used offline as teachers/opponents; acquisition and licensing are recorded in `docs/ENGINE-PROTOCOL.md`.

Original sparse-policy project code and generated sparse weights use the included MIT license. DeepMind-derived weights are CC-BY-4.0; the transformer conversion/runtime code is Apache-2.0. ONNX Runtime is MIT with third-party notices under public/vendor/ort. These third-party weights are not relicensed under the project MIT license.
