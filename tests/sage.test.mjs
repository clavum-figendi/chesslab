import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Chess } from '../src/chess.mjs';
import { parseModel, forward } from '../src/network.mjs';
import { chooseMove, encodePosition } from '../src/engine.mjs';
import { Graph, Lin, evaluateCSR, evalLin } from '../tools/sage/graph.mjs';
import { buildSage } from '../tools/sage/features.mjs';
import { moveIndex } from '../tools/sage/dataset.mjs';
import { seededRandom } from '../src/opening-book.mjs';

const load = file => { const b = readFileSync(new URL(file, import.meta.url)); return parseModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

test('circuit compiler: free linear algebra, interval-pruned ReLUs, hash-consing and exact serialization', () => {
  const g = new Graph(3);
  const [a, b, c] = [0, 1, 2].map(i => g.input(i));
  assert.equal(g.relu(a.add(b)).terms.size, 2, 'nonnegative sums need no neuron');
  assert.ok(g.relu(a.add(-2)).isConst, 'never-active ReLU folds to zero');
  const and1 = g.and(a, b, c), and2 = g.and(c, b, a);
  assert.deepEqual([...and1.terms], [...and2.terms], 'identical neurons are shared');
  const or = g.atLeast1(a.add(b).add(c)), two = g.atLeast2(a.add(b).add(c));
  const outputs = [and1, or, two, g.gate(a, Lin.const(0.25).add(b, 0.5))];
  const { buffer } = g.serialize(outputs, { test: true });
  const model = parseModel(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length));
  const csr = g.csr();
  for (let mask = 0; mask < 8; mask++) {
    const input = [mask & 1, mask >> 1 & 1, mask >> 2 & 1], n = input.reduce((s, x) => s + x, 0);
    const out = forward(model, Float32Array.from(input));
    assert.deepEqual([...out], [n === 3 ? 1 : 0, n >= 1 ? 1 : 0, n >= 2 ? 1 : 0, input[0] ? 0.25 + 0.5 * input[1] : 0]);
    const values = evaluateCSR(csr, Float64Array.from(input));
    assert.deepEqual(outputs.map(e => evalLin(e, values)), [...out]);
  }
});

// Independent reference from chess.js: cheapest enemy attacker of the destination after the move
// and whether the moved piece is defended there.
const CLASS = { p: 'pawn', n: 'minor', b: 'minor', r: 'rook', q: 'queen', k: 'king' };
const RANK = ['pawn', 'minor', 'rook', 'queen', 'king'];
function reference(fen, move) {
  const after = new Chess(fen);
  const played = after.move(move);
  const enemy = after.turn(), own = enemy === 'w' ? 'b' : 'w';
  const attackers = after.attackers(played.to, enemy).map(sq => CLASS[after.get(sq).type]);
  const cheapest = RANK.find(c => attackers.includes(c)) || null;
  return { cheapest, defended: after.attackers(played.to, own).length > 0, check: after.isCheck(), mate: after.isCheckmate(), captured: played.captured };
}
function positions(count, seed) {
  const random = seededRandom(seed), out = [];
  while (out.length < count) {
    const game = new Chess();
    for (let ply = 0; ply < 120 && !game.isGameOver(); ply++) {
      const moves = game.moves();
      game.move(moves[Math.floor(random() * moves.length)]);
      if (ply > 6 && random() < 0.12) out.push(game.fen());
    }
  }
  return out.slice(0, count);
}

test('Sage circuits agree with chess.js on danger, defence, captures and checks for every legal move', () => {
  const sage = buildSage(), csr = sage.graph.csr();
  const name = id => sage.features[id].name;
  let moves = 0;
  for (const fen of positions(60, 'sage-circuits')) {
    const values = evaluateCSR(csr, encodePosition(fen));
    const chess = new Chess(fen);
    for (const m of chess.moves({ verbose: true })) {
      if (m.flags.includes('k') || m.flags.includes('q') || m.flags.includes('e')) continue; // castling and en passant move a second piece
      const active = (sage.moves.get(moveIndex(m.from + m.to + (m.promotion || ''), chess.turn())) || [])
        .filter(([, e]) => evalLin(e, values) !== 0).map(([f]) => name(f));
      const ref = reference(fen, m);
      const danger = active.filter(n => / to square hit by /.test(n));
      if (m.piece === 'k') assert.equal(danger.length, 0);
      else if (!ref.cheapest) assert.deepEqual(danger, [], `${fen} ${m.san}`);
      else assert.deepEqual(danger.map(n => n.replace(/^. /, '')), [`to square hit by ${ref.cheapest}, ${ref.defended ? 'defended' : 'undefended'}`], `${fen} ${m.san}`);
      assert.deepEqual(active.filter(n => n.startsWith('capture ')), ref.captured ? [`capture ${ref.captured.toUpperCase()}`] : [], `${fen} ${m.san}`);
      const checks = active.some(n => / gives check$/.test(n) || n === 'discovered check');
      assert.equal(checks, ref.check, `${fen} ${m.san} check`);
      if (active.some(n => n.endsWith('checkmates'))) assert.ok(ref.mate, `${fen} ${m.san} claimed mate`);
      moves++;
    }
  }
  assert.ok(moves > 1500);
});

test('the published Sage binary matches its manifest and explains its own scores', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/models/manifest.json', import.meta.url), 'utf8'));
  const entry = manifest.models.find(m => m.id === 'sage');
  const bytes = readFileSync(new URL('../public/models/sage.bin', import.meta.url));
  assert.equal(entry.bytes, bytes.length);
  assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'));
  const model = load('../public/models/sage.bin');
  assert.equal(model.metadata.policy, 'softmax');
  for (const fen of positions(12, 'sage-explain')) {
    const result = chooseMove(fen, model);
    assert.ok(new Chess(fen).moves({ verbose: true }).some(m => m.from + m.to + (m.promotion || '') === result.move));
    for (const c of result.candidates) {
      const total = Object.values(c.groups).reduce((s, x) => s + x, 0);
      assert.ok(Math.abs(total - c.score) < 1e-4, 'group contributions sum to the score');
      assert.ok(c.probability > 0 && c.probability <= 1);
    }
  }
});

test('Sage finds mate in one and keeps its queen out of cheap captures', () => {
  const model = load('../public/models/sage.bin');
  const mates = { '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1': 'a1a8', '6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1': 'g5f7',
    'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1': 'h5f7', 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 1': 'd8h4' };
  for (const [fen, move] of Object.entries(mates)) assert.equal(chooseMove(fen, model).move, move, fen);
  // Queen attacked by a pawn must move.
  const r = chooseMove('rnb1kbnr/ppp1pppp/8/3q4/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 3', model);
  assert.equal(r.move.slice(0, 2), 'd5');
  const q = chooseMove('rnb1kbnr/pppp1ppp/8/4p3/3P4/2q5/PPP1PPPP/R1BQKBNR w KQkq - 0 4', model);
  assert.equal(q.move, 'b2c3', 'free queen is taken');
});
