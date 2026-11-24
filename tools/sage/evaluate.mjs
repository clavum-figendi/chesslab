// Held-out move quality of deployed sparse policies against teacher scores.
// Usage: node tools/sage/evaluate.mjs data/sage/heldout.ndjson --models sage,atlas-v8,pocket-plus
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { parseModel } from '../../src/network.mjs';
import { chooseMove } from '../../src/engine.mjs';
import { readRecords } from './dataset.mjs';

const root = new URL('../../', import.meta.url);
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const files = process.argv.slice(2).filter(f => f.endsWith('.ndjson'));
const ids = arg('models', 'sage,atlas-v8,pocket-plus').split(',');
const clip = 1000;

export function scoreModel(model, records) {
  let agree = 0, loss = 0, blunders = 0, time = 0;
  for (const r of records) {
    const cps = new Map(r.scores.map(([m, cp]) => [m, Math.max(-clip, Math.min(clip, cp))]));
    const best = Math.max(...cps.values());
    const started = performance.now();
    const move = chooseMove(r.fen, model).move;
    time += performance.now() - started;
    const l = best - cps.get(move);
    agree += l === 0; blunders += l >= 200; loss += l;
  }
  const n = records.length;
  return { positions: n, top1: +(agree / n).toFixed(4), cpLoss: +(loss / n).toFixed(2), blunderRate: +(blunders / n).toFixed(4), msPerMove: +(time / n).toFixed(2) };
}

const records = readRecords(files);
const results = {};
for (const id of ids) {
  const bytes = readFileSync(new URL(`public/models/${id}.bin`, root));
  results[id] = scoreModel(parseModel(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)), records);
  console.log(id, JSON.stringify(results[id]));
}
const out = new URL('evaluation/sage/report.json', root);
const report = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
report.heldout = { files: files.map(f => f.split('/').pop()), teacher: `Stockfish 16 depth ${records[0]?.depth}, all legal moves, scores clipped to ±${clip} cp`, games: new Set(records.map(r => r.game)).size, results };
writeFileSync(out, JSON.stringify(report, null, 1) + '\n');
