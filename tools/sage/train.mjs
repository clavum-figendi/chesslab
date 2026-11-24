// Build Sage end to end: compile circuits, extract features for teacher-labelled data,
// fit the final layer, report held-out quality and write public/models/sage.bin plus a
// human-readable weight report.
// Usage: node --max-old-space-size=6000 tools/sage/train.mjs data/sage/*.ndjson
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildSage, groupedOutputs, GROUPS } from './features.mjs';
import { readRecords, extract, gameHash } from './dataset.mjs';
import { fit, evaluate, linearChooser } from './fit.mjs';
import { Lin } from './graph.mjs';

const root = new URL('../../', import.meta.url);
const files = process.argv.slice(2).filter(f => f.endsWith('.ndjson'));
const T = Number(process.env.T || 60), l2 = Number(process.env.L2 || 3e-5), iterations = Number(process.env.ITERS || 400);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const sage = buildSage();
log(`circuits: ${sage.graph.nodes.length} neurons before pruning, ${sage.features.length} features`);
const records = readRecords(files);
const data = extract(sage, records);
log(`extracted ${data.positions} positions from ${new Set(data.games).size} games`);
const train = [], valid = [];
for (let p = 0; p < data.positions; p++) (gameHash(data.games[p]) % 10 === 0 ? valid : train).push(p);
// Authored weights: a checkmate is always the best move, so it is pinned far above everything else.
const fixed = new Map(sage.features.map((f, i) => [f, i]).filter(([f]) => f.name.endsWith('checkmates')).map(([, i]) => [i, 25]));
const weights = fit(data, train, { T, l2, iterations, fixed, log: m => log(m) });
const quality = { train: evaluate(data, train, linearChooser(data, weights)), validation: evaluate(data, valid, linearChooser(data, weights)) };
log('validation', quality.validation);

// Final layer: one affine neuron per feature group per move, summed into the move's output.
const g = sage.graph;
const grouped = groupedOutputs(sage, weights);
const zero = g.materialize(Lin.const(0));
const outputs = new Array(20480).fill(zero);
const explainRows = [];
for (const [index, groups] of grouped) {
  const ids = groups.map(e => e.isConst && e.c === 0 ? -1 : g.materialize(e));
  const total = ids.reduce((acc, id) => id < 0 ? acc : acc.add(Lin.of(id)), Lin.const(0));
  outputs[index] = total.isConst ? zero : g.materialize(total);
  explainRows.push([index, ids]);
}
const roots = explainRows.flatMap(([, ids]) => ids.filter(i => i >= 0));
const { buffer, stats } = g.serialize(outputs, map => {
  const table = new Int32Array(explainRows.length * (GROUPS.length + 1));
  explainRows.forEach(([index, ids], r) => { table[r * (GROUPS.length + 1)] = index; ids.forEach((id, k) => { table[r * (GROUPS.length + 1) + 1 + k] = id < 0 ? -1 : map(id); }); });
  return {
    name: 'Sage', family: 'sage', format: 'sparse-policy', policy: 'softmax',
    description: 'Hand-written chess circuits with a fitted final layer. No search.',
    groups: GROUPS, explain: Buffer.from(table.buffer).toString('base64'),
    teacher: `Stockfish 16, depth ${records[0]?.depth}, all legal moves`, temperature: T, l2,
    validation: quality.validation, features: sage.features.length,
  };
}, roots);
const file = new URL('public/models/sage.bin', root);
writeFileSync(file, buffer);
const sha256 = createHash('sha256').update(buffer).digest('hex');
log(`wrote sage.bin: ${(buffer.length / 1048576).toFixed(2)} MiB, ${stats.neurons} neurons, ${stats.edges} edges, sha256 ${sha256.slice(0, 12)}…`);

// Manifest entry.
const manifestPath = new URL('public/models/manifest.json', root);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const entry = {
  id: 'sage', name: 'Sage', family: 'sage', file: 'sage.bin', bytes: buffer.length, sha256,
  parameters: stats.parameters, fittedParameters: sage.features.length, neurons: stats.neurons, reluNeurons: stats.relu, affineNeurons: stats.affine,
  sparseEdges: stats.edges, inputs: 768, outputs: 20480, policy: 'softmax', groups: GROUPS,
  description: 'Hand-written tactical and positional circuits; final layer fitted to Stockfish move scores',
  features: [...new Set(sage.features.map(f => f.group))],
  validation: quality.validation, authorship: 'Chess Lab contributors (circuits and fitting written with Claude)',
};
manifest.models = [entry, ...manifest.models.filter(m => m.id !== 'sage')];
writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n');

// Readable weight report (docs + reproducibility).
const report = {
  model: 'sage', sha256, teacher: entry.description, temperature: T, l2, iterations,
  data: { files: files.map(f => f.split('/').pop()), positions: data.positions, games: new Set(data.games).size, trainPositions: train.length, validationPositions: valid.length },
  quality, stats,
  weights: sage.features.map((f, i) => ({ name: f.name, group: f.group, weight: Number(weights[i].toFixed(5)) })),
};
writeFileSync(new URL('evaluation/sage/weights.json', root), JSON.stringify(report, null, 1) + '\n');
log('done');
