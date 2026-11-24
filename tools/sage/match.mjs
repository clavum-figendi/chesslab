// Paired-opening matches between searchless policies and/or weakened Stockfish.
// Each opening (random ECO prefix) is played twice with colours swapped.
// Usage: node tools/sage/match.mjs --a sage --b atlas-v8 --pairs 50 [--seed m1] [--out file.json]
//        players: <sparse model id> | sf:depth=1 | sf:elo=1500 | sf:skill=3
import { readFileSync, writeFileSync } from 'node:fs';
import { Chess } from '../../src/chess.mjs';
import { parseModel } from '../../src/network.mjs';
import { chooseMove } from '../../src/engine.mjs';
import { seededRandom } from '../../src/opening-book.mjs';
import { openStockfish } from './uci.mjs';

const root = new URL('../../', import.meta.url);
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };

export async function createPlayer(spec) {
  if (spec.startsWith('sf:')) {
    const opts = Object.fromEntries(spec.slice(3).split(',').map(kv => kv.split('=')));
    const options = {};
    if (opts.elo) Object.assign(options, { UCI_LimitStrength: 'true', UCI_Elo: opts.elo });
    if (opts.skill) options['Skill Level'] = opts.skill;
    const engine = await openStockfish({ hash: 16, options });
    const go = opts.depth ? `depth ${opts.depth}` : opts.nodes ? `nodes ${opts.nodes}` : `movetime ${opts.ms || 100}`;
    return { name: spec, newGame: () => engine.newGame(), move: (game, history) => engine.bestMove(null, { moves: history, go }), close: () => engine.close() };
  }
  if (spec === 'deepmind-9m') { // needs `npm run build` (ONNX Runtime lives in dist/vendor)
    const transformer = await import(new URL('dist/src/transformer.mjs', root));
    const meta = JSON.parse(readFileSync(new URL('dist/models/manifest.json', root))).models.find(m => m.id === spec);
    const bytes = readFileSync(new URL(`dist/models/${meta.file}`, root));
    const model = await transformer.loadTransformer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), meta);
    return { name: spec, newGame: async () => {}, move: async (game, history) => (await transformer.chooseTransformerMove(game.fen(), model, { history })).move, close() {} };
  }
  const bytes = readFileSync(new URL(`public/models/${spec}.bin`, root));
  const model = parseModel(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  return { name: spec, newGame: async () => {}, move: async game => chooseMove(game.fen(), model).move, close() {} };
}

export async function playGame(white, black, opening, maxPlies = 300) {
  const game = new Chess(), history = [];
  for (const san of opening) { const m = game.move(san); history.push(m.from + m.to + (m.promotion || '')); }
  await white.newGame(); await black.newGame();
  while (!game.isGameOver() && history.length < maxPlies) {
    const player = game.turn() === 'w' ? white : black;
    const uci = await player.move(game, history);
    const move = game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    history.push(move.from + move.to + (move.promotion || ''));
  }
  const result = game.isCheckmate() ? (game.turn() === 'w' ? 0 : 1) : 0.5;
  return { result, plies: history.length, pgn: history.join(' '), reason: game.isCheckmate() ? 'mate' : game.isGameOver() ? 'draw' : 'move limit' };
}

export function eloDiff(score, games) {
  const p = Math.min(Math.max(score / games, 0.001), 0.999);
  return -400 * Math.log10(1 / p - 1);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const pairs = Number(arg('pairs', 20)), random = seededRandom(arg('seed', 'match'));
  const lines = JSON.parse(readFileSync(new URL('public/openings.json', root))).lines.map(l => l.moves.split(' '));
  const a = await createPlayer(arg('a', 'sage')), b = await createPlayer(arg('b', 'atlas-v8'));
  let score = 0, games = 0;
  const records = [];
  for (let i = 0; i < pairs; i++) {
    const line = lines[Math.floor(random() * lines.length)];
    const opening = line.slice(0, Math.min(line.length, 6 + Math.floor(random() * 5)));
    for (const aWhite of [true, false]) {
      const r = await playGame(aWhite ? a : b, aWhite ? b : a, opening);
      const aScore = aWhite ? r.result : 1 - r.result;
      score += aScore; games++;
      records.push({ opening: opening.join(' '), aWhite, aScore, plies: r.plies, reason: r.reason });
    }
    process.stdout.write(`\r${a.name} vs ${b.name}: ${score}/${games}`);
  }
  const summary = { a: a.name, b: b.name, games, score, percent: score / games, eloDiff: Math.round(eloDiff(score, games)),
    wins: records.filter(r => r.aScore === 1).length, draws: records.filter(r => r.aScore === 0.5).length, losses: records.filter(r => r.aScore === 0).length };
  console.log('\n' + JSON.stringify(summary));
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify({ summary, records }, null, 1) + '\n');
  a.close(); b.close();
}
