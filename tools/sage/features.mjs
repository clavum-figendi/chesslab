// Sage: hand-written chess circuits over the raw 768-value board.
//
// Every candidate move gets a set of exactly computed, interpretable features
// (destination danger after the move, exchange balance, threats, forks, checks,
// discovered checks, escapes, passed pawns, king shelter, tapered piece-square terms).
// The final layer is a learned weighted sum of those features per move; see fit.mjs.
// Inputs and outputs use the canonical side-to-move frame of src/engine.mjs:
// planes own p,n,b,r,q,k then enemy p,n,b,r,q,k; square = rank*8 + file, own pawns move up;
// output index = (from*64 + to)*5 + promotion (0 none, 1 q, 2 r, 3 b, 4 n).
import { Graph, Lin, sum } from './graph.mjs';

export const TYPES = 'pnbrqk';
const P = 0, N = 1, B = 2, R = 3, Q = 4, K = 5;
const VALUE = [1, 3, 3, 5, 9, 100];
const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]], DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [...ORTH, ...DIAG];
const on = (r, f) => r >= 0 && r < 8 && f >= 0 && f < 8;
const rank = s => s >> 3, file = s => s & 7;
const step = (s, [dr, df]) => on(rank(s) + dr, file(s) + df) ? s + dr * 8 + df : -1;
const ray = (s, d) => { const out = []; for (let x = step(s, d); x >= 0; x = step(x, d)) out.push(x); return out; };
const jumps = (s, deltas) => deltas.map(d => step(s, d)).filter(x => x >= 0);
export const PHASE_FULL = 62;

export function buildSage() {
  const g = new Graph(768);
  const I = (enemy, type, s) => g.input((enemy ? 6 : 0) * 64 + type * 64 + s);
  const occNodes = Array.from({ length: 64 }, (_, s) => Lin.of(g.materialize(sum(Array.from({ length: 12 }, (_, k) => g.input(k * 64 + s))))));
  const occ = s => occNodes[s];
  const features = [], featureIndex = new Map();
  const fid = (name, group) => {
    if (!featureIndex.has(name)) { featureIndex.set(name, features.length); features.push({ name, group }); }
    return featureIndex.get(name);
  };
  const moves = new Map(); // output index -> [[featureId, Lin]]
  const push = (index, name, group, value) => {
    if (value.isConst && value.c === 0) return;
    if (!moves.has(index)) moves.set(index, []);
    moves.get(index).push([fid(name, group), value]);
  };

  // Slider first-hit indicators: relu(target(k) - occupancy of earlier squares); `vacated` is empty.
  const hitCache = new Map();
  function firstHits(from, d, target, targetName, vacated = -1) {
    const squares = ray(from, d);
    const vac = squares.includes(vacated) ? vacated : -1;
    const key = `${from}|${d}|${targetName}|${vac}`;
    if (hitCache.has(key)) return hitCache.get(key);
    let block = Lin.const(0), total = Lin.const(0);
    for (const k of squares) {
      if (k === vac) continue;
      total = total.add(g.relu(target(k).sub(block)));
      block = g.compact(block.add(occ(k)), 1);
    }
    hitCache.set(key, total);
    return total;
  }
  const typeTarget = (enemy, ...types) => k => sum(types.map(t => I(enemy, t, k)));

  // Attackers of `s` belonging to one side, with square `vacated` treated as empty.
  const attackCache = new Map();
  function attackers(s, enemy, vacated = -1) {
    const key = `${s}|${enemy}|${vacated}`;
    if (attackCache.has(key)) return attackCache.get(key);
    const keep = x => x !== vacated;
    const pawnFrom = jumps(s, enemy ? [[1, -1], [1, 1]] : [[-1, -1], [-1, 1]]).filter(keep);
    const lines = (dirs, types, name) => sum(dirs.map(d => firstHits(s, d, typeTarget(enemy, ...types), `${enemy}${name}`, vacated)));
    const result = {
      pawn: sum(pawnFrom.map(x => I(enemy, P, x))),
      knight: sum(jumps(s, KNIGHT).filter(keep).map(x => I(enemy, N, x))),
      king: sum(jumps(s, KING).filter(keep).map(x => I(enemy, K, x))),
      bishop: lines(DIAG, [B], 'b'), queenDiag: lines(DIAG, [Q], 'qd'),
      rook: lines(ORTH, [R], 'r'), queenOrth: lines(ORTH, [Q], 'qo'),
    };
    result.total = sum(Object.values(result));
    attackCache.set(key, result);
    return result;
  }
  // Cheapest-attacker class one-hot: 1 pawn, 2 minor, 3 rook, 4 queen, 5 king (0 = none).
  function danger(s, vacated) {
    const e = attackers(s, true, vacated), d = attackers(s, false, vacated);
    const ap = g.atLeast1(e.pawn), am = g.atLeast1(e.knight.add(e.bishop)), ar = g.atLeast1(e.rook);
    const aq = g.atLeast1(e.queenDiag.add(e.queenOrth)), ak = e.king;
    const L = [null, ap, g.relu(am.sub(ap)), g.relu(ar.sub(ap).sub(am)), g.relu(aq.sub(ap).sub(am).sub(ar)), g.relu(ak.sub(ap).sub(am).sub(ar).sub(aq))];
    L[0] = g.compact(Lin.const(1).sub(sum(L.slice(1))));
    const d1 = g.atLeast1(d.total), d2 = g.atLeast2(d.total), e2 = g.atLeast2(e.total);
    return { L, d1, d2, e2, safe: g.compact(L[0].add(g.and(L[5], d1))) };
  }

  // Game phase in [0,1] from non-pawn material; tapered gates x*phi for binary x.
  const npm = sum(Array.from({ length: 64 }, (_, s) => [false, true].map(e => I(e, N, s).scale(3).add(I(e, B, s), 3).add(I(e, R, s), 5).add(I(e, Q, s), 9))).flat());
  const phase = g.compact(npm.scale(1 / PHASE_FULL));
  const phi = g.compact(phase.sub(g.relu(phase.add(-1))));
  const mgGate = new Map();
  const tapered = (type, s) => {
    const key = type * 64 + s;
    if (!mgGate.has(key)) mgGate.set(key, g.gate(I(false, type, s), phi));
    const mg = mgGate.get(key);
    return [mg, I(false, type, s).sub(mg)];
  };

  // Enemy pieces worth attacking with a piece of value v: more valuable, or undefended.
  const goodCache = new Map();
  function goodTarget(u, v) {
    const key = `${u}|${v}`;
    if (goodCache.has(key)) return goodCache.get(key);
    const higher = sum([P, N, B, R, Q].filter(t => VALUE[t] > v).map(t => I(true, t, u)));
    const lower = sum([P, N, B, R, Q].filter(t => VALUE[t] <= v).map(t => I(true, t, u)));
    const undefended = g.not(g.atLeast1(attackers(u, true).total));
    const value = g.compact(higher.add(lower.isConst ? Lin.const(0) : g.and(lower, undefended)), 1);
    goodCache.set(key, value);
    return value;
  }
  const goodFn = v => u => goodTarget(u, v);
  const kingFn = u => I(true, K, u);

  // Targets attacked by a piece of `type` standing on t after leaving s (enemy: enemy piece on t).
  function reach(type, t, s, target, name, enemy = false) {
    const keep = x => x !== s;
    if (type === P) return sum(jumps(t, enemy ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]]).filter(keep).map(target));
    if (type === N) return sum(jumps(t, KNIGHT).filter(keep).map(target));
    if (type === K) return Lin.const(0);
    const dirs = type === B ? DIAG : type === R ? ORTH : KING;
    return sum(dirs.map(d => firstHits(t, d, target, name, s)));
  }

  // Lines through s that open when the piece on s leaves: `front` is the first piece on one
  // side, an own (or enemy) slider of the matching kind the first piece on the other side.
  const revealCache = new Map();
  function reveals(s, front, frontName, enemySlider) {
    const key = `${s}|${frontName}|${enemySlider}`;
    if (revealCache.has(key)) return revealCache.get(key);
    const lines = [];
    for (const d of KING) {
      const back = [-d[0], -d[1]];
      const diag = d[0] !== 0 && d[1] !== 0;
      const hit = firstHits(s, d, front, frontName);
      const slider = firstHits(s, back, typeTarget(enemySlider, diag ? B : R, Q), `${enemySlider ? 'e' : 'o'}${diag ? 'BQ' : 'RQ'}`);
      if (hit.isConst || slider.isConst) continue;
      lines.push({ d, value: g.and(hit, slider) });
    }
    revealCache.set(key, lines);
    return lines;
  }

  // Own pieces in trouble on the current board.
  const CLASS_VALUE = [0, 1, 3, 5, 9, 100];
  const ownCache = new Map();
  const PIECE_CLASS = { [P]: 'pawn', [N]: 'minor', [B]: 'minor', [R]: 'major', [Q]: 'major' };
  function ownStatus(u) {
    if (ownCache.has(u)) return ownCache.get(u);
    const st = origin(u);
    const attacked = g.not(st.L[0]);
    const acc = {};
    const add = (key, v) => { acc[key] = (acc[key] || Lin.const(0)).add(v); };
    for (const X of [P, N, B, R, Q]) {
      const x = I(false, X, u), cls = PIECE_CLASS[X];
      const cheaper = g.compact(sum(st.L.filter((_, c) => c > 0 && CLASS_VALUE[c] < VALUE[X])));
      const notCheaper = g.compact(attacked.sub(cheaper));
      const h = g.relu(x.add(cheaper).add(g.and(attacked, g.not(st.d1))).add(-1)); // x AND (cheaper OR undefended attack)
      const dfd = g.and(x, notCheaper, g.not(st.d1));
      const lone = g.and(x, notCheaper, st.d1, g.not(st.d2));
      add('hanging', h); add('defendable', dfd); add('lone', lone);
      add(`hanging ${cls}`, h); add(`defendable ${cls}`, dfd); add(`lone ${cls}`, lone);
      if (X !== P) add('piece', x);
    }
    const result = Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, g.compact(v, 1)]));
    ownCache.set(u, result);
    return result;
  }
  const own = key => u => ownStatus(u)[key];
  const valuable = u => g.compact(I(false, R, u).add(I(false, Q, u)), 1);
  const enemyValuable = u => g.compact(I(true, R, u).add(I(true, Q, u)), 1);

  // Enemy piece on t that attacks one of our hanging pieces.
  const attackerCache = new Map();
  function attacksHanging(t, key = 'hanging') {
    const cacheKey = `${t}|${key}`;
    if (!attackerCache.has(cacheKey)) attackerCache.set(cacheKey, g.compact(sum([P, N, B, R, Q, K].map(Y => {
      if (Y === K) return g.and(I(true, K, t), g.atLeast1(sum(jumps(t, KING).map(own(key)))));
      return g.and(I(true, Y, t), g.atLeast1(reach(Y, t, -1, own(key), 'o' + key, true)));
    }))));
    return attackerCache.get(cacheKey);
  }

  // Mobility: empty squares a piece of `type` on t could move to (s counts as empty).
  const runCache = new Map();
  function emptyRun(t, d, s) {
    const squares = ray(t, d), vac = squares.includes(s) ? s : -1, key = `${t}|${d}|${vac}`;
    if (!runCache.has(key)) {
      let block = Lin.const(0), total = Lin.const(0);
      for (const k of squares) { if (k !== vac) block = g.compact(block.add(occ(k)), 1); total = total.add(g.relu(Lin.const(1).sub(block))); }
      runCache.set(key, total);
    }
    return runCache.get(key);
  }
  function mobility(type, t, s) {
    if (type === N) return sum(jumps(t, KNIGHT).map(k => k === s ? Lin.const(1) : Lin.const(1).sub(occ(k))));
    if (type === P || type === K) return Lin.const(0);
    return sum((type === B ? DIAG : type === R ? ORTH : KING).map(d => emptyRun(t, d, s)));
  }
  /** count * gate for a binary gate and 0 <= count <= cap. */
  const gateCount = (count, gate, cap) => count.isConst && count.c === 0 ? count : g.relu(g.compact(count, 1).sub(Lin.const(cap).sub(gate.scale(cap))));
  const zoneCache = new Map();
  const kingZone = u => { if (!zoneCache.has(u)) zoneCache.set(u, g.compact(sum(jumps(u, KING).map(k => I(true, K, k))), 1)); return zoneCache.get(u); };
  const fileCache = new Map();
  function fileState(f) {
    if (!fileCache.has(f)) {
      const pawns = enemy => sum(Array.from({ length: 8 }, (_, r) => I(enemy, P, r * 8 + f)));
      const semi = g.not(g.atLeast1(pawns(false)));
      fileCache.set(f, { semi, open: g.and(semi, g.not(g.atLeast1(pawns(true)))) });
    }
    return fileCache.get(f);
  }

  // Checkmate by the moved piece: check, the checker cannot be taken, no enemy piece can
  // interpose and every king flight square is occupied by the king's own side or covered.
  const enemyOcc = s => sum(Array.from({ length: 6 }, (_, k) => I(true, k, s)));
  const flightCache = new Map(), blockCache = new Map();
  function openFlight(f, s) { // king could step to f, ignoring the moved piece
    const vac = KING.some(d => ray(f, d).includes(s)) || jumps(f, KNIGHT).includes(s) ? s : -1;
    const key = `${f}|${vac}`;
    if (!flightCache.has(key)) flightCache.set(key, g.relu(Lin.const(1).sub(enemyOcc(f)).sub(g.atLeast1(attackers(f, false, vac).total))));
    return flightCache.get(key);
  }
  function blockable(b, s) { // an enemy non-king piece could move to b
    const vac = KING.some(d => ray(b, d).includes(s)) || jumps(b, KNIGHT).includes(s) ? s : -1;
    const key = `${b}|${vac}`;
    if (!blockCache.has(key)) {
      const e = attackers(b, true, vac);
      const push = rank(b) < 7 ? I(true, P, b + 8) : Lin.const(0);
      blockCache.set(key, g.atLeast1(e.knight.add(e.bishop).add(e.rook).add(e.queenDiag).add(e.queenOrth).add(push)));
    }
    return blockCache.get(key);
  }
  const between = (a, b) => { // squares strictly between a and b on a line, or null
    for (const d of KING) { const r = ray(a, d), i = r.indexOf(b); if (i >= 0) return { d, squares: r.slice(0, i) }; }
    return null;
  };
  // Does a piece of `type` on t attack f, given s empty and the king square k transparent?
  function covers(type, t, f, s, k) {
    if (f === t) return Lin.const(0);
    if (type === N) return Lin.const(jumps(t, KNIGHT).includes(f) ? 1 : 0);
    const line = between(t, f);
    if (!line) return Lin.const(0);
    const diag = line.d[0] !== 0 && line.d[1] !== 0;
    if ((type === B && !diag) || (type === R && diag)) return Lin.const(0);
    const blockers = line.squares.filter(x => x !== s && x !== k);
    return blockers.length ? g.not(g.atLeast1(sum(blockers.map(occ)))) : Lin.const(1);
  }
  function mates(type, s, t, safe) {
    const targets = type === N ? jumps(t, KNIGHT).map(k => ({ k, path: [] }))
      : (type === B ? DIAG : type === R ? ORTH : KING).flatMap(d => ray(t, d).map((k, i, r) => ({ k, path: r.slice(0, i).filter(x => x !== s) })));
    let total = Lin.const(0);
    for (const { k, path } of targets) {
      const check = path.length ? g.relu(I(true, K, k).sub(sum(path.map(occ)))) : I(true, K, k);
      let escape = Lin.const(0);
      for (const f of jumps(k, KING)) if (f !== t) escape = escape.add(g.relu(openFlight(f, s).sub(covers(type, t, f, s, k))));
      const blocks = sum(path.map(b => blockable(b, s)));
      total = total.add(g.relu(check.add(safe).sub(escape).sub(blocks).add(-1)));
    }
    return g.compact(total, 1);
  }

  const collinear = (s, t, d) => { for (const k of ray(s, d)) if (k === t) return true; for (const k of ray(s, [-d[0], -d[1]])) if (k === t) return true; return false; };

  const passedCache = new Map();
  function passed(t) {
    if (!passedCache.has(t)) {
      const blockers = [];
      for (let r = rank(t) + 1; r < 8; r++) for (let f = file(t) - 1; f <= file(t) + 1; f++) if (on(r, f)) blockers.push(I(true, P, r * 8 + f));
      passedCache.set(t, g.not(g.atLeast1(sum(blockers))));
    }
    return passedCache.get(t);
  }

  const originCache = new Map();
  const origin = s => { if (!originCache.has(s)) originCache.set(s, danger(s, -1)); return originCache.get(s); };
  const NAMES = ['P', 'N', 'B', 'R', 'Q', 'K'];
  // Mover gate: feature only fires for the piece type actually standing on the origin square.
  const gated = (gm, ...xs) => g.and(gm, ...xs);
  const CLASS = ['none', 'pawn', 'minor', 'rook', 'queen', 'king'];

  function moverTypes(s, t) {
    const dr = rank(t) - rank(s), df = file(t) - file(s), ar = Math.abs(dr), af = Math.abs(df);
    const types = [];
    if ((dr === 1 && af <= 1) || (dr === 2 && df === 0 && rank(s) === 1)) types.push(P);
    if ((ar === 1 && af === 2) || (ar === 2 && af === 1)) types.push(N);
    if (ar === af && ar > 0) types.push(B);
    if ((ar === 0) !== (af === 0)) types.push(R);
    if (types.includes(B) || types.includes(R)) types.push(Q);
    if ((ar <= 1 && af <= 1) || (s === 4 && (t === 6 || t === 2))) types.push(K);
    return types;
  }

  for (let s = 0; s < 64; s++) for (let t = 0; t < 64; t++) {
    if (s === t) continue;
    const types = moverTypes(s, t);
    if (!types.length) continue;
    const dest = danger(t, s);
    const open = list => g.compact(sum(list.filter(x => !collinear(s, t, x.d)).map(x => x.value)));
    const disc = open(reveals(s, kingFn, 'eK', false));
    const discAttack = open(reveals(s, enemyValuable, 'eRQ', false));
    const exposes = open(reveals(s, valuable, 'oRQ', true));
    // Interposing on t between an enemy slider and one of our pieces (the line through s is opened).
    const blocks = g.compact(sum(KING.map(d => {
      const diag = d[0] !== 0 && d[1] !== 0;
      const front = firstHits(t, d, own('piece'), 'oPiece', s);
      const back = firstHits(t, [-d[0], -d[1]], typeTarget(true, diag ? B : R, Q), diag ? 'eBQ' : 'eRQ', s);
      return front.isConst || back.isConst ? Lin.const(0) : g.and(front, back);
    })));
    const capture = [P, N, B, R, Q].map(x => I(true, x, t));
    const pairDone = new Set();
    for (const mover of types) {
      const promotes = mover === P && rank(t) === 7;
      const variants = promotes ? [[1, Q], [2, R], [3, B], [4, N]] : [[0, mover]];
      const gm = I(false, mover, s);
      for (const [promo, as] of variants) {
        const index = (s * 64 + t) * 5 + promo;
        const name = NAMES[as];
        if (!pairDone.has(index)) {
          pairDone.add(index);
          capture.forEach((x, k) => push(index, `capture ${NAMES[k]}`, 'material', x));
          push(index, 'discovered check', 'attack', disc);
          push(index, 'discovered attack on rook or queen', 'attack', discAttack);
          push(index, 'exposes own rook or queen to a slider', 'safety', exposes);
          push(index, 'captures the attacker of a hanging piece', 'defense', attacksHanging(t));
          push(index, 'captures the attacker of a hanging rook or queen', 'defense', attacksHanging(t, 'hanging major'));
          push(index, 'blocks an attack on a piece', 'defense', blocks);
        }
        // Exchange and destination danger.
        for (let c = 1; c <= 5; c++) {
          push(index, `${name} to square hit by ${CLASS[c]}, defended`, 'safety', gated(gm, dest.L[c], dest.d1));
          push(index, `${name} to square hit by ${CLASS[c]}, undefended`, 'safety', gated(gm, dest.L[c], g.not(dest.d1)));
        }
        push(index, `${name} outnumbered on arrival`, 'safety', gated(gm, dest.e2, dest.d1, g.not(dest.d2)));
        // Trades: a capture whose capturing piece can be taken back.
        if (as !== K) capture.forEach((x, k) => { if (!x.isConst) push(index, `${name} takes ${NAMES[k]}, can be taken back`, 'material', gated(gm, x, g.not(dest.safe))); });
        // Where the piece is leaving from.
        const from = origin(s);
        for (let c = 1; c <= 5; c++) {
          push(index, `${NAMES[mover]} escapes ${CLASS[c]} attack, was defended`, 'escape', gated(gm, from.L[c], from.d1));
          push(index, `${NAMES[mover]} escapes ${CLASS[c]} attack, was undefended`, 'escape', gated(gm, from.L[c], g.not(from.d1)));
        }
        // Threats created by the moved piece.
        if (as !== K) {
          const threats = reach(as, t, s, goodFn(VALUE[as]), `good${VALUE[as]}`);
          const check = g.atLeast1(reach(as, t, s, kingFn, 'eK'));
          const one = g.atLeast1(threats), two = g.atLeast2(threats);
          push(index, `${name} gives check`, 'attack', gated(gm, check));
          push(index, `${name} gives safe check`, 'attack', gated(gm, check, dest.safe));
          push(index, `${name} attacks a target`, 'attack', gated(gm, one));
          push(index, `${name} safely attacks a target`, 'attack', gated(gm, one, dest.safe));
          push(index, `${name} forks`, 'attack', gated(gm, two));
          if (as !== P) push(index, `${name} checkmates`, 'attack', gated(gm, mates(as, s, t, dest.safe)));
          push(index, `${name} safely forks`, 'attack', gated(gm, two, dest.safe));
        }
        // Looking after the rest of the army.
        if (as !== K) {
          push(index, `${name} defends a hanging piece`, 'defense', gated(gm, g.atLeast1(reach(as, t, s, own('defendable'), 'oDef'))));
          for (const cls of ['pawn', 'minor', 'major']) push(index, `defends a hanging ${cls}`, 'defense', gated(gm, g.atLeast1(reach(as, t, s, own(`defendable ${cls}`), 'oDef' + cls))));
          // Activity: mobility gained and squares next to the enemy king attacked.
          push(index, `${name} mobility gained`, 'placement', gateCount(mobility(as, t, s), gm, 28).sub(gateCount(mobility(mover, s, -1), gm, 28)));
          push(index, `${name} eyes the enemy king`, 'king', gateCount(reach(as, t, s, kingZone, 'zone'), gm, 9));
          if (as === R) { const fs = fileState(file(t)); push(index, 'rook to semi-open file', 'placement', gated(gm, fs.semi)); push(index, 'rook to open file', 'placement', gated(gm, fs.open)); }
        }
        if (mover !== K) for (const cls of ['', ' pawn', ' minor', ' major']) push(index, cls ? `abandons a lone defence of a${cls}` : `${NAMES[mover]} abandons a lone defence`, 'defense', gated(gm, g.atLeast1(reach(mover, s, -1, own('lone' + cls), 'oLone' + cls))));
        // Piece-square terms, tapered by phase.
        const [mg, eg] = tapered(mover, s);
        if (!promotes) {
          push(index, `${name} to ${t} (middlegame)`, 'placement', mg); push(index, `${name} to ${t} (endgame)`, 'placement', eg);
        } else push(index, `promote to ${name}`, 'pawns', gm);
        push(index, `${NAMES[mover]} from ${s} (middlegame)`, 'placement', mg); push(index, `${NAMES[mover]} from ${s} (endgame)`, 'placement', eg);
        if (mover === P) {
          const pp = gated(gm, passed(t));
          push(index, `passed pawn to rank ${rank(t) + 1}`, 'pawns', pp);
          push(index, `passed pawn to rank ${rank(t) + 1} (endgame)`, 'pawns', pp.sub(g.gate(pp, phi)));
          if (rank(s) <= 2 && rank(s) >= 1) {
            const shelter = sum(jumps(file(s), [[0, -1], [0, 0], [0, 1]]).map(k => I(false, K, k)));
            push(index, `king shelter pawn moves from rank ${rank(s) + 1}`, 'king', gated(gm, shelter));
          }
        }
        if (mover === K && s === 4 && (t === 6 || t === 2)) push(index, t === 6 ? 'castle short' : 'castle long', 'king', gm);
      }
    }
  }
  return { graph: g, features, moves };
}

export const GROUPS = ['material', 'safety', 'escape', 'attack', 'defense', 'placement', 'pawns', 'king'];

/** Final per-move expressions from fitted weights, split by feature group (for explanations). */
export function groupedOutputs(sage, weights) {
  const out = new Map();
  for (const [index, list] of sage.moves) {
    const groups = GROUPS.map(() => Lin.const(0));
    for (const [f, value] of list) if (weights[f]) {
      const k = GROUPS.indexOf(sage.features[f].group);
      groups[k] = groups[k].add(value, weights[f]);
    }
    out.set(index, groups);
  }
  return out;
}
