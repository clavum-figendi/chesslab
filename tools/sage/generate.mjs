// Stockfish-labelled position generator. Each game starts from a random ECO prefix and
// continues with moves sampled from the teacher's own all-move scores at a per-game
// temperature (plus rare random moves), so the data covers clean play, inaccuracies and
// outright blunders. Every visited position is stored with a score for every legal move.
// Usage: node tools/sage/generate.mjs --out data/sage/train-0.ndjson --games 400 --seed a --depth 9
import { createWriteStream, readFileSync } from 'node:fs';
import { Chess } from '../../src/chess.mjs';
import { seededRandom } from '../../src/opening-book.mjs';
import { openStockfish } from './uci.mjs';
import { parseModel } from '../../src/network.mjs';
import { chooseMove } from '../../src/engine.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const out = arg('out'), games = Number(arg('games', 100)), depth = Number(arg('depth', 9)), seed = arg('seed', 'sage');
if (!out) throw new Error('--out is required');
const random = seededRandom(seed);
// --policy <model.bin>: that policy plays one side of every game (on-policy positions, DAgger style).
const policyFile = arg('policy');
const policy = policyFile ? (b => parseModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))(readFileSync(policyFile)) : null;
const lines = JSON.parse(readFileSync(new URL('../../public/openings.json', import.meta.url))).lines.map(l => l.moves.split(' '));
const temperatures = [0, 15, 40, 90, 200];
const engine = await openStockfish();
const file = createWriteStream(out, { flags: 'a' });
let positions = 0;
const started = Date.now();
for (let g = 0; g < games; g++) {
  const game = new Chess();
  const line = lines[Math.floor(random() * lines.length)];
  for (const san of line.slice(0, Math.floor(random() * Math.min(line.length + 1, 12)))) game.move(san);
  const tau = temperatures[Math.floor(random() * temperatures.length)];
  const blunderRate = random() < 0.5 ? 0 : 0.04;
  const policySide = policy ? (random() < 0.5 ? 'w' : 'b') : null;
  await engine.newGame();
  let decided = 0;
  for (let ply = 0; ply < 220 && !game.isGameOver(); ply++) {
    const fen = game.fen();
    const legal = game.moves({ verbose: true });
    const scores = await engine.scoreAll(fen, { depth, count: legal.length });
    if (scores.length !== legal.length) continue; // incomplete MultiPV; skip labelling this ply
    file.write(JSON.stringify({ fen, game: `${seed}-${g}`, depth, scores: scores.map(s => [s.move, s.cp]) }) + '\n');
    positions++;
    let pick;
    if (policySide === game.turn()) pick = chooseMove(fen, policy).move;
    else if (random() < blunderRate) pick = scores[Math.floor(random() * scores.length)].move;
    else if (!tau) pick = scores[0].move;
    else {
      const top = scores[0].cp, weights = scores.map(s => Math.exp((Math.max(s.cp, top - 2000) - top) / tau));
      let roll = random() * weights.reduce((a, b) => a + b, 0);
      pick = scores[weights.findIndex(w => (roll -= w) < 0)]?.move ?? scores[0].move;
    }
    game.move({ from: pick.slice(0, 2), to: pick.slice(2, 4), promotion: pick[4] });
    decided = Math.abs(scores[0].cp) > 1200 ? decided + 1 : 0;
    if (decided > 16) break;
  }
  if ((g + 1) % 10 === 0) console.log(`${g + 1}/${games} games · ${positions} positions · ${((Date.now() - started) / 1000).toFixed(0)}s`);
}
file.end(); engine.close();
