// Convex fitting of Sage's final layer: multinomial logistic regression over legal moves,
// with the teacher's soft move distribution softmax(centipawns / T) as the target.
// Optimized with L-BFGS; deterministic for a given dataset.

/** Mean soft cross-entropy and gradient over the selected positions. */
function lossAndGrad(data, positions, w, T, l2, grad) {
  grad.fill(0);
  const { moveStart, featStart, fids, vals, cps } = data;
  let loss = 0;
  const z = new Float64Array(256), q = new Float64Array(256);
  for (const p of positions) {
    const m0 = moveStart[p], n = moveStart[p + 1] - m0;
    let zmax = -Infinity, cmax = -Infinity;
    for (let i = 0; i < n; i++) {
      const m = m0 + i;
      let s = 0;
      for (let k = featStart[m]; k < featStart[m + 1]; k++) s += w[fids[k]] * vals[k];
      z[i] = s; if (s > zmax) zmax = s; if (cps[m] > cmax) cmax = cps[m];
    }
    let zs = 0, ts = 0;
    for (let i = 0; i < n; i++) { q[i] = Math.exp(z[i] - zmax); zs += q[i]; }
    const lse = zmax + Math.log(zs);
    for (let i = 0; i < n; i++) ts += Math.exp((cps[m0 + i] - cmax) / T);
    for (let i = 0; i < n; i++) {
      const m = m0 + i, target = Math.exp((cps[m] - cmax) / T) / ts;
      loss += target * (lse - z[i]);
      const d = q[i] / zs - target;
      if (d !== 0) for (let k = featStart[m]; k < featStart[m + 1]; k++) grad[fids[k]] += d * vals[k];
    }
  }
  const scale = 1 / positions.length;
  let reg = 0;
  for (let f = 0; f < w.length; f++) { grad[f] = grad[f] * scale + l2 * w[f]; reg += w[f] * w[f]; }
  return loss * scale + 0.5 * l2 * reg;
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export function fit(data, positions, { T = 60, l2 = 1e-5, iterations = 300, memory = 12, init = null, fixed = new Map(), log = () => {} } = {}) {
  const n = data.featureCount;
  // `fixed`: feature id -> authored weight that the optimizer must not change.
  const w = init ? Float64Array.from(init) : new Float64Array(n);
  for (const [f, v] of fixed) w[f] = v;
  const evaluateAt = (x, grad) => { const value = lossAndGrad(data, positions, x, T, l2, grad); for (const [f] of fixed) grad[f] = 0; return value; };
  let g = new Float64Array(n);
  let f = evaluateAt(w, g);
  const S = [], Y = [], rho = [];
  for (let it = 0; it < iterations; it++) {
    // Two-loop recursion.
    const d = Float64Array.from(g, x => -x);
    const alpha = [];
    for (let i = S.length - 1; i >= 0; i--) { alpha[i] = rho[i] * dot(S[i], d); for (let j = 0; j < n; j++) d[j] -= alpha[i] * Y[i][j]; }
    if (S.length) { const gamma = dot(S.at(-1), Y.at(-1)) / dot(Y.at(-1), Y.at(-1)); for (let j = 0; j < n; j++) d[j] *= gamma; }
    else { const norm = Math.sqrt(dot(g, g)) || 1; for (let j = 0; j < n; j++) d[j] /= norm; }
    for (let i = 0; i < S.length; i++) { const beta = rho[i] * dot(Y[i], d); for (let j = 0; j < n; j++) d[j] += S[i][j] * (alpha[i] - beta); }
    let slope = dot(g, d);
    if (slope >= 0) { S.length = Y.length = rho.length = 0; for (let j = 0; j < n; j++) d[j] = -g[j]; slope = dot(g, d); }
    // Backtracking (Armijo) line search.
    let step = 1, next = new Float64Array(n), g2 = new Float64Array(n), f2;
    for (;;) {
      for (let j = 0; j < n; j++) next[j] = w[j] + step * d[j];
      f2 = evaluateAt(next, g2);
      if (f2 <= f + 1e-4 * step * slope || step < 1e-8) break;
      step *= 0.5;
    }
    const s = next.map((x, j) => x - w[j]), y = g2.map((x, j) => x - g[j]);
    const sy = dot(s, y);
    if (sy > 1e-12) { S.push(s); Y.push(y); rho.push(1 / sy); if (S.length > memory) { S.shift(); Y.shift(); rho.shift(); } }
    const improvement = f - f2;
    w.set(next); g = g2; f = f2;
    if (it % 10 === 0 || it === iterations - 1) log(`iter ${it} loss ${f.toFixed(5)}`);
    if (improvement >= 0 && improvement < 1e-9) break;
  }
  return w;
}

/** Move-choice quality against the teacher: agreement, centipawn loss and blunder rate. */
export function evaluate(data, positions, choose) {
  let agree = 0, loss = 0, blunders = 0;
  for (const p of positions) {
    const m0 = data.moveStart[p], n = data.moveStart[p + 1] - m0;
    let best = -Infinity;
    for (let i = 0; i < n; i++) best = Math.max(best, data.cps[m0 + i]);
    const chosen = choose(p, m0, n);
    const l = best - data.cps[m0 + chosen];
    if (l === 0) agree++;
    if (l >= 200) blunders++;
    loss += l;
  }
  const count = positions.length;
  return { positions: count, top1: agree / count, cpLoss: loss / count, blunderRate: blunders / count };
}

export const linearChooser = (data, w) => (p, m0, n) => {
  let bestScore = -Infinity, chosen = 0;
  for (let i = 0; i < n; i++) {
    const m = m0 + i;
    let s = 0;
    for (let k = data.featStart[m]; k < data.featStart[m + 1]; k++) s += w[data.fids[k]] * data.vals[k];
    if (s > bestScore || (s === bestScore && data.moveNames[m] < data.moveNames[m0 + chosen])) { bestScore = s; chosen = i; }
  }
  return chosen;
};

/**
 * Optional nonlinear head: score = w·x + Σ_k v_k·relu(a_k·x + b_k), with the hidden units
 * reading only the feature ids in `hiddenInputs`. Trained with Adam on the same soft
 * cross-entropy, starting from the convex linear solution `w0`.
 */
export function fitHidden(data, positions, w0, { units = 16, hiddenInputs, T = 60, l2 = 1e-4, epochs = 12, batch = 256, lr = 2e-3, seed = 1, log = () => {} } = {}) {
  const n = data.featureCount, H = units;
  const slot = new Int32Array(n).fill(-1); hiddenInputs.forEach((f, i) => { slot[f] = i; });
  const D = hiddenInputs.length;
  let state = seed >>> 0 || 1;
  const rand = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return ((state >>> 0) / 4294967296) - 0.5; };
  const params = { w: Float64Array.from(w0), a: Float64Array.from({ length: H * D }, () => rand() * 0.2), b: new Float64Array(H), v: Float64Array.from({ length: H }, () => rand() * 0.02) };
  const grads = Object.fromEntries(Object.entries(params).map(([k, x]) => [k, new Float64Array(x.length)]));
  const m1 = Object.fromEntries(Object.entries(params).map(([k, x]) => [k, new Float64Array(x.length)]));
  const m2 = Object.fromEntries(Object.entries(params).map(([k, x]) => [k, new Float64Array(x.length)]));
  const { moveStart, featStart, fids, vals, cps } = data;
  const pre = new Float64Array(256 * H), z = new Float64Array(256), q = new Float64Array(256);
  let t = 0;
  const order = positions.slice();
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor((rand() + 0.5) * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    let total = 0;
    for (let start = 0; start < order.length; start += batch) {
      for (const g of Object.values(grads)) g.fill(0);
      const end = Math.min(order.length, start + batch);
      for (let bi = start; bi < end; bi++) {
        const p = order[bi], m0 = moveStart[p], cnt = moveStart[p + 1] - m0;
        let zmax = -Infinity, cmax = -Infinity;
        for (let i = 0; i < cnt; i++) {
          const m = m0 + i; let s = 0;
          for (let k = 0; k < H; k++) pre[i * H + k] = params.b[k];
          for (let e = featStart[m]; e < featStart[m + 1]; e++) {
            const f = fids[e], x = vals[e]; s += params.w[f] * x;
            const d = slot[f]; if (d >= 0) for (let k = 0; k < H; k++) pre[i * H + k] += params.a[k * D + d] * x;
          }
          for (let k = 0; k < H; k++) if (pre[i * H + k] > 0) s += params.v[k] * pre[i * H + k];
          z[i] = s; if (s > zmax) zmax = s; if (cps[m] > cmax) cmax = cps[m];
        }
        let zs = 0, ts = 0;
        for (let i = 0; i < cnt; i++) { q[i] = Math.exp(z[i] - zmax); zs += q[i]; ts += Math.exp((cps[m0 + i] - cmax) / T); }
        for (let i = 0; i < cnt; i++) {
          const m = m0 + i, target = Math.exp((cps[m] - cmax) / T) / ts, dz = q[i] / zs - target;
          total += target * (zmax + Math.log(zs) - z[i]);
          if (dz === 0) continue;
          for (let k = 0; k < H; k++) if (pre[i * H + k] > 0) { grads.v[k] += dz * pre[i * H + k]; grads.b[k] += dz * params.v[k]; }
          for (let e = featStart[m]; e < featStart[m + 1]; e++) {
            const f = fids[e], x = vals[e]; grads.w[f] += dz * x;
            const d = slot[f]; if (d >= 0) for (let k = 0; k < H; k++) if (pre[i * H + k] > 0) grads.a[k * D + d] += dz * params.v[k] * x;
          }
        }
      }
      t++;
      const scale = 1 / (end - start), b1 = 0.9, b2 = 0.999;
      for (const key of Object.keys(params)) {
        const x = params[key], g = grads[key], u = m1[key], r = m2[key];
        for (let j = 0; j < x.length; j++) {
          const gj = g[j] * scale + l2 * x[j];
          u[j] = b1 * u[j] + (1 - b1) * gj; r[j] = b2 * r[j] + (1 - b2) * gj * gj;
          x[j] -= lr * (u[j] / (1 - b1 ** t)) / (Math.sqrt(r[j] / (1 - b2 ** t)) + 1e-8);
        }
      }
    }
    log(`epoch ${epoch} loss ${(total / order.length).toFixed(5)}`);
  }
  return { ...params, hiddenInputs, units: H };
}

export const hiddenChooser = (data, model) => {
  const D = model.hiddenInputs.length, slot = new Map(model.hiddenInputs.map((f, i) => [f, i])), pre = new Float64Array(model.units);
  return (p, m0, n) => {
    let best = -Infinity, chosen = 0;
    for (let i = 0; i < n; i++) {
      const m = m0 + i; let s = 0; pre.set(model.b);
      for (let e = data.featStart[m]; e < data.featStart[m + 1]; e++) {
        const f = data.fids[e], x = data.vals[e]; s += model.w[f] * x;
        const d = slot.get(f); if (d !== undefined) for (let k = 0; k < model.units; k++) pre[k] += model.a[k * D + d] * x;
      }
      for (let k = 0; k < model.units; k++) if (pre[k] > 0) s += model.v[k] * pre[k];
      if (s > best || (s === best && data.moveNames[m] < data.moveNames[m0 + chosen])) { best = s; chosen = i; }
    }
    return chosen;
  };
};
