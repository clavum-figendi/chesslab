import { readFileSync } from 'node:fs';
import { buildSage } from './features.mjs';
import { readRecords, extract, gameHash } from './dataset.mjs';
import { fit, evaluate, linearChooser, fitHidden, hiddenChooser } from './fit.mjs';
import { parseModel } from '../../src/network.mjs';
import { chooseMove } from '../../src/engine.mjs';
const files = process.argv.slice(2).filter(f => f.endsWith('.ndjson'));
const T = Number(process.env.T || 60), l2 = Number(process.env.L2 || 1e-5);
let t = Date.now();
const sage = buildSage();
const records = readRecords(files);
const data = extract(sage, records);
if (process.env.DISABLE) { const off = new RegExp(process.env.DISABLE); for (let k = 0; k < data.fids.length; k++) if (off.test(sage.features[data.fids[k]].name) || off.test(sage.features[data.fids[k]].group)) data.vals[k] = 0; }
console.log(`extract ${data.positions} positions, ${data.fids.length} activations, ${(Date.now()-t)/1000}s`);
const train = [], valid = [];
for (let p = 0; p < data.positions; p++) (gameHash(data.games[p]) % 10 === 0 ? valid : train).push(p);
t = Date.now();
const w = fit(data, train, { T, l2, iterations: Number(process.env.ITERS || 150), log: console.log });
console.log('fit', (Date.now()-t)/1000, 's');
console.log('sage train', evaluate(data, train, linearChooser(data, w)));
console.log('sage valid', evaluate(data, valid, linearChooser(data, w)));
if (process.env.HIDDEN) {
  const inputs = sage.features.map((f, i) => [f, i]).filter(([f]) => f.group !== 'placement' || !/ to \d+ | from \d+ /.test(f.name)).map(([, i]) => i);
  const h = fitHidden(data, train, w, { units: Number(process.env.HIDDEN), hiddenInputs: inputs, T, l2: Number(process.env.HL2 || 1e-5), epochs: Number(process.env.EPOCHS || 10), lr: Number(process.env.LR || 2e-3), log: console.log });
  console.log('hidden train', evaluate(data, train, hiddenChooser(data, h)));
  console.log('hidden valid', evaluate(data, valid, hiddenChooser(data, h)));
}
if (process.env.BASELINES) for (const id of ['pocket-plus', 'atlas-v8']) {
  const model = parseModel(readFileSync(`public/models/${id}.bin`).buffer.slice(0));
  const sub = valid.slice(0, 1500);
  console.log(id, evaluate(data, sub, (p, m0, n) => { const mv = chooseMove(data.fens[p], model).move; for (let i = 0; i < n; i++) if (data.moveNames[m0+i] === mv) return i; throw new Error('no move'); }));
}
const ranked = [...w].map((v, i) => [v, sage.features[i].name]).filter(([v, n]) => !/ to \d+ | from \d+ /.test(n)).sort((a, b) => b[0] - a[0]);
console.log(ranked.map(([v, n]) => `${v.toFixed(2)}\t${n}`).join('\n'));
if (process.env.WORST) {
  const choose = linearChooser(data, w); const rows = [];
  for (const p of valid) { const m0 = data.moveStart[p], n = data.moveStart[p+1]-m0; let b = 0; for (let i=1;i<n;i++) if (data.cps[m0+i] > data.cps[m0+b]) b = i; const c = choose(p,m0,n); rows.push([data.cps[m0+b]-data.cps[m0+c], data.fens[p], data.moveNames[m0+c], data.moveNames[m0+b], data.cps[m0+c], data.cps[m0+b]]); }
  rows.sort((a,b)=>b[0]-a[0]); for (const r of rows.slice(0, Number(process.env.WORST))) console.log(r.join(' | '));
}
