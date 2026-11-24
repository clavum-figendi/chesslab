import { Chess } from './chess.mjs';
import { forwardValues } from './network.mjs';

const canonicalSquare = (square, own) => (own === 'w' ? Number(square[1]) - 1 : 8 - Number(square[1])) * 8 + square.charCodeAt(0) - 97;

export function chooseMove(fen, model) {
  const started = performance.now();
  if (model.inputCount !== 768 || model.outputCount !== 20480) throw new Error('Model is not an Astra chess policy');
  const chess = new Chess(fen);
  const own = chess.turn();
  const legal = chess.moves({ verbose: true });
  if (!legal.length || chess.isInsufficientMaterial() || chess.isDrawByFiftyMoves()) {
    return { move: null, candidates: [], elapsedMs: performance.now() - started };
  }
  const values = forwardValues(model, encodePosition(fen));
  const candidates = legal.map(move => {
    const from = canonicalSquare(move.from, own), to = canonicalSquare(move.to, own);
    const promotion = move.promotion ? ' qrbn'.indexOf(move.promotion) : 0;
    const index = (from * 64 + to) * 5 + promotion;
    const score = values[model.outputs[index]];
    if (!Number.isFinite(score)) throw new Error('Non-finite network output');
    return { move: move.from + move.to + (move.promotion || ''), score, index };
  }).sort((a, b) => b.score - a.score || (a.move < b.move ? -1 : a.move > b.move ? 1 : 0));
  const top = candidates.slice(0, 5);
  if (model.metadata?.policy === 'softmax') {
    // Fitted as a softmax policy, so scores convert to move probabilities.
    const max = candidates[0].score, total = candidates.reduce((s, c) => s + Math.exp(c.score - max), 0);
    for (const c of top) c.probability = Math.exp(c.score - max) / total;
  }
  const explain = explainTable(model);
  for (const c of top) {
    const row = explain?.get(c.index);
    if (row) c.groups = Object.fromEntries(model.metadata.groups.map((name, k) => [name, row[k] < 0 ? 0 : values[row[k]]]));
    delete c.index;
  }
  return { move: candidates[0]?.move || null, candidates: top, elapsedMs: performance.now() - started };
}

// Optional per-move contribution of each feature group, stored by models that support it.
const explainTables = new WeakMap();
function explainTable(model) {
  const { explain, groups } = model.metadata || {};
  if (typeof explain !== 'string' || !Array.isArray(groups)) return null;
  if (!explainTables.has(model)) {
    const bytes = Uint8Array.from(atob(explain), c => c.charCodeAt(0));
    const table = new Int32Array(bytes.buffer, 0, bytes.length >> 2), width = groups.length + 1, map = new Map();
    for (let r = 0; r + width <= table.length; r += width) {
      const ids = Array.from(table.subarray(r + 1, r + width));
      if (ids.every(i => i < model.inputCount + model.nodeCount)) map.set(table[r], ids);
    }
    explainTables.set(model, map);
  }
  return explainTables.get(model);
}

const TYPES = 'pnbrqk';

export function encodePosition(fen) {
  const chess = new Chess(fen);
  const own = chess.turn();
  const input = new Float32Array(768);
  for (const row of chess.board()) {
    for (const piece of row) {
      if (!piece) continue;
      const file = piece.square.charCodeAt(0) - 97;
      const rank = Number(piece.square[1]) - 1;
      const square = (own === 'w' ? rank : 7 - rank) * 8 + file;
      input[((piece.color === own ? 0 : 6) + TYPES.indexOf(piece.type)) * 64 + square] = 1;
    }
  }
  return input;
}
