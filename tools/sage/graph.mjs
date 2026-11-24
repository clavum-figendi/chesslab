// A tiny compiler for hand-written neural circuits.
//
// Circuits are written as linear expressions (Lin) over input and neuron values.
// Linear algebra on expressions is free; only relu() creates a neuron. Every neuron is
// hash-consed, interval bounds remove ReLUs that can never be active or inactive, and
// unreachable neurons are pruned before serialization to the generic ASTRANN1 format
// read by src/network.mjs. Nothing here is chess-specific.
import { checksum } from '../../src/network.mjs';

export class Lin {
  constructor(terms = new Map(), c = 0) { this.terms = terms; this.c = c; }
  static const(c) { return new Lin(new Map(), c); }
  static of(index, k = 1) { return new Lin(new Map([[index, k]]), 0); }
  add(other, k = 1) {
    if (typeof other === 'number') return new Lin(new Map(this.terms), this.c + k * other);
    const terms = new Map(this.terms);
    for (const [i, w] of other.terms) {
      const v = (terms.get(i) || 0) + k * w;
      if (v === 0) terms.delete(i); else terms.set(i, v);
    }
    return new Lin(terms, this.c + k * other.c);
  }
  sub(other) { return this.add(other, -1); }
  scale(k) {
    if (k === 0) return Lin.const(0);
    return new Lin(new Map([...this.terms].map(([i, w]) => [i, w * k])), this.c * k);
  }
  get isConst() { return this.terms.size === 0; }
}
export const sum = items => items.reduce((acc, x) => acc.add(x), Lin.const(0));

export class Graph {
  constructor(inputCount) {
    this.inputCount = inputCount;
    this.nodes = []; // {terms:[[src,w]], bias, relu}
    this.lo = new Float64Array(1 << 16); this.hi = new Float64Array(1 << 16);
    for (let i = 0; i < inputCount; i++) { this.lo[i] = 0; this.hi[i] = 1; }
    this.cache = new Map();
  }
  input(index) { return Lin.of(index); }
  bounds(e) {
    let lo = e.c, hi = e.c;
    for (const [i, w] of e.terms) {
      if (w > 0) { lo += w * this.lo[i]; hi += w * this.hi[i]; } else { lo += w * this.hi[i]; hi += w * this.lo[i]; }
    }
    return [lo, hi];
  }
  #push(e, relu) {
    const terms = [...e.terms].sort((a, b) => a[0] - b[0]);
    const key = (relu ? 'R' : 'A') + e.c + '|' + terms.map(([i, w]) => i + ':' + w).join(',');
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const index = this.inputCount + this.nodes.length;
    if (index >= this.lo.length) {
      const grow = a => { const b = new Float64Array(a.length * 2); b.set(a); return b; };
      this.lo = grow(this.lo); this.hi = grow(this.hi);
    }
    const [lo, hi] = this.bounds(e);
    this.lo[index] = relu ? Math.max(0, lo) : lo; this.hi[index] = relu ? Math.max(0, hi) : hi;
    this.nodes.push({ terms, bias: e.c, relu });
    this.cache.set(key, index);
    return index;
  }
  relu(e) {
    const [lo, hi] = this.bounds(e);
    if (hi <= 0) return Lin.const(0);
    if (lo >= 0) return e;
    return Lin.of(this.#push(e, true));
  }
  /** Materialize an expression as a single value index (for outputs). */
  materialize(e) {
    if (e.terms.size === 1 && e.c === 0) { const [[i, w]] = e.terms; if (w === 1) return i; }
    return this.#push(e, false);
  }
  /** Replace a wide expression by one affine neuron so that consumers need a single edge. */
  compact(e, limit = 2) { return e.terms.size > limit ? Lin.of(this.#push(e, false)) : e; }
  // Boolean helpers: arguments must be 0/1-valued expressions.
  and(...xs) { return this.relu(sum(xs).add(-(xs.length - 1))); }
  not(x) { return Lin.const(1).sub(x); }
  /** For nonnegative integer counts. */
  atLeast1(count) { count = this.compact(count, 1); return this.compact(count.sub(this.relu(count.add(-1)))); }
  atLeast2(count) { count = this.compact(count, 1); return this.compact(this.relu(count.add(-1)).sub(this.relu(count.add(-2)))); }
  /** x * phi for binary x and phi in [0,1]: relu(phi + x - 1). */
  gate(x, phi) { return this.relu(phi.add(x).add(-1)); }

  /**
   * outputExprs: Lin or value index per output. `roots`: extra value indices kept alive.
   * metadata: object, or a function receiving the final index remapper.
   */
  serialize(outputExprs, metadata, roots = []) {
    const outputs = outputExprs.map(e => typeof e === 'number' ? e : this.materialize(e));
    const n0 = this.inputCount;
    const live = new Uint8Array(this.nodes.length);
    const stack = [...outputs, ...roots].filter(i => i >= n0).map(i => i - n0);
    for (const i of stack) live[i] = 1;
    while (stack.length) {
      const i = stack.pop();
      for (const [src] of this.nodes[i].terms) if (src >= n0 && !live[src - n0]) { live[src - n0] = 1; stack.push(src - n0); }
    }
    const remap = new Int32Array(this.nodes.length).fill(-1);
    let count = 0;
    for (let i = 0; i < this.nodes.length; i++) if (live[i]) remap[i] = count++;
    const map = v => v < n0 ? v : n0 + remap[v - n0];
    const kept = this.nodes.filter((_, i) => live[i]);
    const edgeCount = kept.reduce((a, n) => a + n.terms.length, 0);
    const meta = Buffer.from(JSON.stringify(typeof metadata === 'function' ? metadata(map) : metadata));
    const paddedMeta = Math.ceil(meta.length / 4) * 4;
    const payload = paddedMeta + 4 * (count + 1 + count * 2 + edgeCount * 2 + outputs.length);
    const buffer = Buffer.alloc(40 + payload);
    buffer.write('ASTRANN1', 0, 'utf8');
    [1, n0, count, edgeCount, outputs.length, meta.length, payload].forEach((v, i) => buffer.writeUInt32LE(v, 8 + i * 4));
    meta.copy(buffer, 40);
    let o = 40 + paddedMeta;
    const u32 = v => { buffer.writeUInt32LE(v, o); o += 4; };
    const f32 = v => { buffer.writeFloatLE(v, o); o += 4; };
    let edge = 0; u32(0);
    for (const n of kept) { edge += n.terms.length; u32(edge); }
    for (const n of kept) f32(n.bias);
    for (const n of kept) u32(n.relu ? 1 : 0);
    for (const n of kept) for (const [src] of n.terms) u32(map(src));
    for (const n of kept) for (const [, w] of n.terms) f32(w);
    for (const out of outputs) u32(map(out));
    buffer.writeUInt32LE(checksum(buffer.subarray(40)), 36);
    const relu = kept.filter(n => n.relu).length;
    return { buffer, stats: { neurons: count, relu, affine: count - relu, edges: edgeCount, parameters: count + edgeCount } };
  }

  /** Compact CSR copy of all neurons for fast batch evaluation during fitting. */
  csr() {
    const n = this.nodes.length, e = this.nodes.reduce((a, x) => a + x.terms.length, 0);
    const rowPtr = new Uint32Array(n + 1), src = new Uint32Array(e), w = new Float64Array(e), bias = new Float64Array(n), relu = new Uint8Array(n);
    let k = 0;
    this.nodes.forEach((node, i) => {
      bias[i] = node.bias; relu[i] = node.relu ? 1 : 0;
      for (const [s, v] of node.terms) { src[k] = s; w[k++] = v; }
      rowPtr[i + 1] = k;
    });
    return { inputCount: this.inputCount, n, rowPtr, src, w, bias, relu };
  }
}

export function evaluateCSR(g, input, values = new Float64Array(g.inputCount + g.n)) {
  values.set(input);
  const { rowPtr, src, w, bias, relu, inputCount, n } = g;
  for (let i = 0; i < n; i++) {
    let s = bias[i];
    for (let e = rowPtr[i]; e < rowPtr[i + 1]; e++) s += values[src[e]] * w[e];
    values[inputCount + i] = relu[i] && s < 0 ? 0 : s;
  }
  return values;
}
export const evalLin = (e, values) => { let s = e.c; for (const [i, w] of e.terms) s += values[i] * w; return s; };
