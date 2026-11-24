import { Chess } from './src/chess.mjs';
import { createClock } from './src/clock.mjs';
import { modelResourceURL } from './src/model-resource.mjs';
import { createPremove } from './src/premove.mjs';
import { createSound } from './src/sound.mjs';

const $ = id => document.getElementById(id);
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const COLORS = { w: 'White', b: 'Black' };
const VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
// Presentation of each model family: icon, one-line description and measured relative strength (1–5).
const FAMILY = {
  sage: { icon: 'i-sage', blurb: 'Hand-written circuits, fitted', strength: 3, badge: 'New' },
  atlas: { icon: 'i-atlas', blurb: 'Large hand-built circuit', strength: 2 },
  pocket: { icon: 'i-pocket', blurb: 'Small hand-built circuit', strength: 1 },
  deepmind: { icon: 'i-deepmind', blurb: 'Transformer · large download', strength: 5 },
};
const family = id => FAMILY[id.split('-')[0]] || { icon: 'i-sage', blurb: 'Neural policy', strength: 2 };
const GROUP_LABELS = { material: 'Material', safety: 'Safety', escape: 'Escape', attack: 'Attack', defense: 'Defence', placement: 'Placement', pawns: 'Pawns', king: 'King' };

// ---------- preferences ----------
const PREF_KEY = 'chess-lab-ui-v2';
const prefs = { model: 'sage', color: 'w', time: '180,2', board: 'tournament', theme: 'auto', insight: true, legal: true, coords: true, premove: true, book: true, bookSource: 'eco', custom: [5, 0] };
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch { /* private mode */ }
const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } };

// ---------- state ----------
let game = new Chess();
let clock = createClock({ initialMs: 180000, incrementMs: 2000 });
let human = 'w', flipped = false, selected = null, lastMove = null;
let active = false, loading = false, result = '*', startFen = null;
let generation = 0, sequence = 0, worker = null, workerModel = null;
const pending = new Map();
let manifest = null, bookManifest = null;
let focusSquare = 'e2', promotion = null;
let gameSeed = '', gameBook = true, gameBookSource = 'eco', gameBookSHA256 = '', takebacks = 0;
let lastAnswer = null, hint = null, animate = null, drag = null, toastTimer = 0;
const premove = createPremove();
const sound = createSound();

// ---------- small helpers ----------
const node = (tag, text, className) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (className) n.className = className; return n; };
const icon = (id, className) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); if (className) s.setAttribute('class', className); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); s.append(u); return s; };
const pieceSrc = p => `./pieces/${p.color}${p.type}.svg`;
const opponent = () => human === 'w' ? 'b' : 'w';
const uci = m => m.from + m.to + (m.promotion || '');
const currentModel = () => manifest?.models.find(m => m.id === prefs.model);
const neutral = name => name.replace(/\b(?:Astra|Sol)\b[\s·:—/-]*/gi, '').trim();
const modelName = () => neutral(currentModel()?.name || 'Sage');
function status(message, error = false) { $('status').textContent = message; $('status').classList.toggle('error', error); }
function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
}
function setRadio(container, attr, value) {
  for (const b of container.querySelectorAll(`[data-${attr}]`)) b.setAttribute('aria-checked', String(b.dataset[attr] === value));
}

// ---------- appearance ----------
function applyAppearance() {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme; root.dataset.board = prefs.board;
  $('board').classList.toggle('no-legal', !prefs.legal);
  $('board').classList.toggle('no-coords', !prefs.coords);
  setRadio($('board-themes'), 'board', prefs.board);
  setRadio($('app-theme'), 'theme', prefs.theme);
  setRadio($('color-choice'), 'color', prefs.color);
  setRadio($('time-choice'), 'time', prefs.time);
  if ($('quick-label')) updateQuickPlay();
  $('show-legal').checked = prefs.legal; $('show-coords').checked = prefs.coords; $('premove').checked = prefs.premove;
  $('book').checked = prefs.book; $('insight-toggle').setAttribute('aria-pressed', String(prefs.insight));
  $('insight').classList.toggle('off', !prefs.insight);
  [$('custom-minutes').value, $('custom-increment').value] = prefs.custom;
  const dark = getComputedStyle(root).colorScheme === 'dark';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#16291f' : '#e7ebe1';
}

// ---------- board ----------
function buildBoard() {
  const board = $('board');
  board.replaceChildren();
  const files = flipped ? 'hgfedcba' : 'abcdefgh', ranks = flipped ? '12345678' : '87654321';
  for (const rank of ranks) for (const file of files) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.square = file + rank;
    board.append(b);
  }
  const swapped = flipped !== (human === 'b');
  $('opponent-row').style.order = swapped ? 3 : 1; $('human-row').style.order = swapped ? 1 : 3;
}
function drawBoard() {
  const board = $('board');
  if (board.children.length !== 64) buildBoard();
  const legal = new Set(selected && game.turn() === human ? game.moves({ square: selected, verbose: true }).map(m => m.to) : []);
  const queued = premove.peek();
  [...board.children].forEach((b, index) => {
    const square = b.dataset.square, piece = game.get(square);
    const dark = (square.charCodeAt(0) - 97 + Number(square[1])) % 2 === 1;
    const checked = piece?.type === 'k' && piece.color === game.turn() && game.isCheck();
    b.className = ['square', dark && 'dark', piece && 'occupied', selected === square && 'selected', legal.has(square) && 'legal',
      (queued?.from === square || queued?.to === square) && 'premove', (lastMove?.from === square || lastMove?.to === square) && 'last', checked && 'in-check'].filter(Boolean).join(' ');
    b.tabIndex = square === focusSquare ? 0 : -1;
    b.setAttribute('aria-label', `${square}, ${piece ? `${COLORS[piece.color]} ${NAMES[piece.type]}` : 'empty'}${legal.has(square) ? ', legal destination' : ''}${checked ? ', in check' : ''}`);
    b.replaceChildren();
    if (piece) { const img = node('img'); img.src = pieceSrc(piece); img.alt = ''; img.draggable = false; b.append(img); }
    if (index % 8 === 0) b.append(node('span', square[1], 'coord rank-coord'));
    if (index >= 56) b.append(node('span', square[0], 'coord file-coord'));
  });
  if (animate) {
    const { from, to } = animate; animate = null;
    const fromEl = board.querySelector(`[data-square="${from}"]`), toEl = board.querySelector(`[data-square="${to}"]`), img = toEl?.querySelector('img');
    if (img && fromEl && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const a = fromEl.getBoundingClientRect(), z = toEl.getBoundingClientRect();
      img.style.transition = 'none'; img.style.transform = `translate(${a.left - z.left}px, ${a.top - z.top}px)`; img.style.zIndex = 4;
      requestAnimationFrame(() => requestAnimationFrame(() => { img.style.transition = 'transform .18s cubic-bezier(.3,.7,.3,1)'; img.style.transform = ''; }));
    }
  }
  drawArrows(); renderCaptures();
}
function squareXY(square) {
  let x = square.charCodeAt(0) - 97, y = 8 - Number(square[1]);
  if (flipped) { x = 7 - x; y = 7 - y; }
  return [x + .5, y + .5];
}
function drawArrows() {
  const svg = $('arrows');
  svg.replaceChildren();
  const arrows = [];
  if (hint) arrows.push({ move: hint, color: 'var(--good)', width: .16, opacity: .9, isHint: true });
  // Moves the network also liked (the move it played is already highlighted on the board).
  if (prefs.insight && lastAnswer?.source === 'policy' && game.turn() === human && active) {
    for (const c of lastAnswer.candidates.slice(1, 4)) if (c.move.slice(0, 2) !== lastAnswer.move.slice(0, 2)) arrows.push({ move: c.move, color: 'var(--accent)', width: .1, opacity: .3 + .6 * Math.min(1, (c.share ?? .2) / Math.max(lastAnswer.candidates[0].share ?? 1, .01)) });
  }
  const ns = 'http://www.w3.org/2000/svg';
  for (const a of arrows.reverse()) {
    const [x1, y1] = squareXY(a.move.slice(0, 2)), [x2, y2] = squareXY(a.move.slice(2, 4));
    const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len, head = .38, half = .24;
    const bx = x2 - ux * (head + .12), by = y2 - uy * (head + .12);
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('opacity', a.opacity); group.setAttribute('fill', a.color); group.setAttribute('stroke', a.color);
    const line = document.createElementNS(ns, 'line');
    Object.entries({ x1: x1 + ux * .18, y1: y1 + uy * .18, x2: bx, y2: by, 'stroke-width': a.width }).forEach(([k, v]) => line.setAttribute(k, v));
    const tip = document.createElementNS(ns, 'polygon');
    tip.setAttribute('points', [[x2 - ux * .12, y2 - uy * .12], [bx - uy * half, by + ux * half], [bx + uy * half, by - ux * half]].map(p => p.join(',')).join(' '));
    tip.setAttribute('stroke', 'none');
    if (a.isHint) group.dataset.hint = '1';
    group.append(line, tip); svg.append(group);
  }
}
function renderCaptures() {
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of game.board()) for (const p of row) if (p && p.type !== 'k') counts[p.color][p.type]++;
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const material = c => Object.entries(counts[c]).reduce((s, [t, n]) => s + n * VALUES[t], 0);
  for (const [id, color] of [['human-captures', human], ['opponent-captures', opponent()]]) {
    const el = $(id); el.replaceChildren();
    const enemy = color === 'w' ? 'b' : 'w';
    for (const t of ['q', 'r', 'b', 'n', 'p']) for (let i = 0; i < Math.max(0, start[t] - counts[enemy][t]); i++) { const img = node('img'); img.src = pieceSrc({ color: enemy, type: t }); img.alt = ''; el.append(img); }
    const diff = material(color) - material(enemy);
    if (diff > 0) el.append(node('b', `+${diff}`));
  }
}

// ---------- notation & insight ----------
function renderMoves() {
  const list = $('moves'), history = game.history({ verbose: true });
  list.replaceChildren();
  if (!history.length) { list.append(node('li', active ? 'Waiting for the first move' : 'No moves yet', 'empty')); return; }
  const firstNumber = Number((startFen || 'x x x x x 1').split(' ')[5]) || 1;
  let row = null, number = firstNumber;
  history.forEach((m, i) => {
    if (m.color === 'w' || !row) {
      row = node('li'); row.append(node('span', `${number}.`, 'num'));
      if (m.color === 'b') row.append(node('span', '…', 'san'));
      list.append(row);
    }
    row.append(node('span', m.san, 'san' + (i === history.length - 1 ? ' latest' : '')));
    if (m.color === 'b') number++;
  });
  list.scrollTop = list.scrollHeight;
}
function renderInsight() {
  $('insight-name').textContent = modelName();
  const list = $('candidates'), groups = $('groups');
  list.replaceChildren(); groups.replaceChildren(); groups.hidden = true;
  const a = lastAnswer;
  $('insight-source').textContent = a ? (a.source === 'book' ? 'book' : `${Number(a.elapsedMs).toFixed(0)} ms`) : '—';
  if (!a) { list.append(node('li', 'Moves the network liked will appear here.', 'empty')); return; }
  for (const c of a.candidates.slice(0, 5)) {
    const li = node('li'); li.append(node('span', c.san || c.move, 'mv'));
    const bar = node('span', undefined, 'bar'), fill = node('i'); fill.style.width = `${Math.max(3, (c.share ?? 0) * 100)}%`; bar.append(fill);
    li.append(bar, node('span', c.share === undefined ? '' : `${Math.round(c.share * 100)}%`, 'pct'));
    list.append(li);
  }
  const g = a.candidates[0]?.groups;
  if (g) {
    const max = Math.max(...Object.values(g).map(Math.abs), 1e-6);
    for (const [name, value] of Object.entries(g)) {
      if (Math.abs(value) < max * .03) continue;
      const row = node('div', undefined, 'group'); row.title = `${GROUP_LABELS[name] || name}: ${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
      const track = node('span', undefined, 'track'), fill = node('i', undefined, value < 0 ? 'neg' : '');
      const width = Math.abs(value) / max * 50;
      fill.style.width = width + '%'; fill.style.left = value < 0 ? (50 - width) + '%' : '50%';
      track.append(fill); row.append(icon('g-' + name), node('span', GROUP_LABELS[name] || name), track);
      groups.append(row);
    }
    groups.hidden = !groups.children.length;
  }
}
function annotate(answer, fen) {
  const board = new Chess(fen);
  const legal = new Map(board.moves({ verbose: true }).map(m => [uci(m), m.san]));
  const items = (answer.candidates || []).filter(c => legal.has(c.move));
  let shares;
  if (answer.source === 'book') { const total = items.reduce((s, c) => s + c.weight, 0); shares = items.map(c => c.weight / total); }
  else if (items.every(c => Number.isFinite(c.probability))) shares = items.map(c => c.probability);
  else { const m = Math.max(...items.map(c => c.score)); const e = items.map(c => Math.exp((c.score - m) * (currentModel()?.runtime === 'onnx' ? 12 : 1))); const t = e.reduce((s, x) => s + x, 0); shares = e.map(x => x / t); }
  const candidates = items.map((c, i) => ({ ...c, san: legal.get(c.move), share: shares[i] }));
  if (answer.source === 'book') candidates.sort((a, b) => b.share - a.share || (a.move === answer.move ? -1 : 0));
  return { ...answer, candidates };
}
function renderRaw(answer) {
  $('latency').textContent = `${Number(answer.elapsedMs).toFixed(2)} ms`;
  $('move-source').textContent = answer.source;
  $('raw-candidates').replaceChildren(...answer.candidates.map(c => node('li', `${c.move}  ${answer.source === 'book' ? 'weight ' + c.weight : 'score ' + Number(c.score).toFixed(3)}`)));
}

// ---------- clocks ----------
function displayTime(ms) {
  if (ms === null) return '∞';
  const total = Math.ceil(ms / 1000);
  if (ms < 10000) return `${Math.floor(ms / 1000)}.${Math.floor(ms % 1000 / 100)}`;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
function updateClocks() {
  const state = clock.snapshot();
  for (const [id, color] of [['human-clock', human], ['opponent-clock', opponent()]]) {
    const el = $(id);
    el.textContent = displayTime(state[color]);
    el.classList.toggle('active', state.active === color && active);
    el.classList.toggle('low', state[color] !== null && state[color] < 20000);
    el.classList.toggle('untimed', state[color] === null);
  }
  if (active && state.flagged) {
    if (game.isInsufficientMaterial()) finish('Draw', 'Time out, insufficient material', '1/2-1/2');
    else finish(state.flagged === human ? 'Out of time' : 'You win', state.flagged === human ? `${modelName()} wins on time` : `${modelName()} ran out of time`, state.flagged === 'w' ? '0-1' : '1-0');
  }
  return state;
}

// ---------- game flow ----------
function cancelRequests() {
  premove.clear(); generation++;
  worker?.terminate(); worker = null; workerModel = null;
  for (const r of pending.values()) { clearTimeout(r.timeout); r.reject(new Error('Game superseded')); }
  pending.clear();
}
function closeDialogs() { promotion = null; for (const id of ['promotion-dialog', 'resign-dialog']) if ($(id).open) $(id).close(); }
function setThinking(on) { $('opponent-row').classList.toggle('is-thinking', on); }
function refreshButtons() {
  updateQuickPlay();
  const myTurn = active && game.turn() === human && !promotion;
  $('undo').disabled = !(myTurn && game.history().length >= (human === 'w' ? 2 : 1) && !(human === 'b' && game.history().length < 2));
  $('hint').disabled = !myTurn;
  $('resign').disabled = !active;
}
function updateQuickPlay() {
  const time = prefs.time === 'unlimited' ? '∞' : prefs.time === 'custom' ? `${prefs.custom[0]}+${prefs.custom[1]}` : prefs.time.split(',').map((x, i) => i ? x : x / 60).join('+');
  $('quick-label').textContent = `Play ${modelName()} · ${time}`;
  document.body.classList.toggle('playing', active || loading);
}
function showSetup(show) {
  $('setup').hidden = !show;
  $('game-panel').hidden = show && !game.history().length;
}
function finish(title, reason, finalResult = '*') {
  if (active) sound.play('end');
  active = false; loading = false; result = finalResult; setThinking(false);
  clock.stop(); selected = null; hint = null; closeDialogs(); cancelRequests();
  status(reason, finalResult === '*');
  drawBoard(); updateClocks(); refreshButtons(); showSetup(true); $('game-panel').hidden = false;
  if (finalResult !== '*') {
    const won = (finalResult === '1-0' && human === 'w') || (finalResult === '0-1' && human === 'b');
    $('result-icon').setAttribute('href', finalResult === '1/2-1/2' ? '#i-handshake' : won ? '#i-trophy' : '#i-flag');
    $('result-title').textContent = title; $('result-reason').textContent = reason;
    $('result').hidden = false; $('rematch').focus({ preventScroll: true });
  }
}
function checkEnd() {
  if (game.isCheckmate()) {
    const loser = game.turn();
    finish(loser === human ? `${modelName()} wins` : 'You win', 'Checkmate', loser === 'w' ? '0-1' : '1-0'); return true;
  }
  const reason = game.isStalemate() ? 'Stalemate' : game.isInsufficientMaterial() ? 'Insufficient material' : game.isThreefoldRepetition() ? 'Threefold repetition' : game.isDrawByFiftyMoves() ? 'Fifty-move rule' : game.isDraw() ? 'Drawn position' : null;
  if (reason) { finish('Draw', reason, '1/2-1/2'); return true; }
  return false;
}
function readTimeControl() {
  if (prefs.time === 'unlimited') return { initialMs: null, incrementMs: 0 };
  if (prefs.time === 'custom') return { initialMs: prefs.custom[0] * 60000, incrementMs: prefs.custom[1] * 1000 };
  const [s, inc] = prefs.time.split(',').map(Number);
  return { initialMs: s * 1000, incrementMs: inc * 1000 };
}
function resetPosition(fen = null) {
  const next = fen ? new Chess(fen) : new Chess();
  active = false; loading = false; cancelRequests(); closeDialogs();
  gameSeed = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  gameBook = prefs.book; gameBookSource = $('book-source').value || 'eco';
  gameBookSHA256 = bookManifest?.books.find(e => e.id === gameBookSource)?.sha256 || '';
  game = next; startFen = fen; result = '*'; lastMove = null; selected = null; lastAnswer = null; hint = null; takebacks = 0;
  human = prefs.color === 'random' ? (crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'w' : 'b') : prefs.color;
  flipped = human === 'b'; focusSquare = human === 'w' ? 'e2' : 'e7';
  clock.reset(readTimeControl());
  $('result').hidden = true;
  const fam = family(prefs.model);
  $('opponent-name').textContent = modelName(); $('opponent-icon').setAttribute('href', '#' + fam.icon);
  buildBoard(); drawBoard(); renderMoves(); renderInsight(); updateClocks(); refreshButtons();
}
function createEngineWorker() {
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  const instance = worker;
  instance.onmessage = ({ data }) => {
    if (instance !== worker || !data || typeof data.id !== 'string') return;
    const r = pending.get(data.id);
    if (!r) return;
    pending.delete(data.id); clearTimeout(r.timeout);
    if (data.type === 'error') r.reject(new Error(data.error || 'Policy worker error'));
    else if (data.type !== r.expected) r.reject(new Error('Unexpected policy response'));
    else r.resolve(data);
  };
  instance.onerror = e => { e.preventDefault(); if (instance === worker) finish('Stopped', 'The engine failed. Start a new game to retry.'); };
}
function request(type, payload) {
  const id = `${generation}:${++sequence}`;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(type === 'load' ? 'Loading timed out.' : 'The engine took too long.')); }, type === 'load' ? 90000 : 30000);
    pending.set(id, { resolve, reject, timeout, expected: type === 'load' ? 'loaded' : 'move' });
    try { worker.postMessage({ type, id, ...payload }); } catch (error) { pending.delete(id); clearTimeout(timeout); reject(error); }
  });
}
async function newGame(fen = null) {
  try { resetPosition(fen); } catch (error) { toast(error.message); return; }
  const token = generation;
  loading = true; $('new-game').disabled = true; showSetup(false); $('game-panel').hidden = false; updateQuickPlay();
  status(`Loading ${modelName()}…`); setThinking(true);
  try {
    await manifestReady;
    if (generation !== token) return;
    if (!currentModel()) throw new Error('That opponent is not available.');
    createEngineWorker();
    const loaded = await request('load', { modelId: prefs.model, book: { enabled: gameBook, source: gameBookSource, seed: gameSeed } });
    if (generation !== token) return;
    if (loaded.modelId !== prefs.model) throw new Error('Loaded model does not match the selection.');
    if (loaded.bookSHA256 !== undefined) gameBookSHA256 = loaded.bookSHA256;
    workerModel = prefs.model; loading = false; active = true; setThinking(false);
    $('new-game').disabled = false;
    if (checkEnd()) return;
    clock.start(game.turn()); updateClocks(); refreshButtons(); takeTurn();
  } catch (error) {
    if (generation !== token) return;
    $('new-game').disabled = false; setThinking(false);
    finish('Stopped', `Unable to play: ${error.message}`);
  }
}
function takeTurn() {
  if (!active || updateClocks().flagged || checkEnd()) return;
  refreshButtons();
  if (game.turn() === human) {
    setThinking(false);
    const had = Boolean(premove.peek());
    const queued = premove.take(game, { human, token: generation, active });
    if (queued) { commitMove(queued, true); return; }
    if (had) toast('Premove cancelled: no longer legal');
    status(game.isCheck() ? 'Check! Your move' : 'Your move'); drawBoard(); return;
  }
  status(''); setThinking(true);
  const token = generation, fen = game.fen(), asked = performance.now();
  request('move', { fen, history: { startFen: startFen || undefined, history: game.history({ verbose: true }).map(uci) } }).then(async answer => {
    const wait = 260 - (performance.now() - asked);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    if (token !== generation || !active || game.fen() !== fen || updateClocks().flagged || !active) return;
    if (typeof answer.move !== 'string') throw new Error('No move returned.');
    const legal = game.moves({ verbose: true }).find(m => uci(m) === answer.move);
    if (!legal) throw new Error('The engine returned an illegal move.');
    lastAnswer = annotate(answer, fen); renderInsight(); renderRaw(answer);
    commitMove(legal, true);
  }).catch(error => { if (token === generation && active) finish('Stopped', `Engine error: ${error.message}`); });
}
function commitMove(move, withAnimation = false) {
  if (!active || updateClocks().flagged) return;
  const color = game.turn();
  if (!clock.completeMove(color)) { updateClocks(); return; }
  try { lastMove = game.move({ from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) }); }
  catch { finish('Stopped', 'The move could not be applied.'); return; }
  if (color === human) hint = null;
  if (withAnimation) animate = { from: lastMove.from, to: lastMove.to };
  sound.play(game.isCheck() ? 'check' : lastMove.captured ? 'capture' : 'move');
  selected = null; drawBoard(); renderMoves(); updateClocks(); takeTurn();
}
function tryMove(from, to, withAnimation) {
  const possible = game.moves({ square: from, verbose: true }).filter(m => m.to === to);
  if (!possible.length) return false;
  if (possible.some(m => m.promotion)) {
    promotion = { token: generation };
    $('promotion-choices').replaceChildren();
    for (const type of ['q', 'r', 'b', 'n']) {
      const move = possible.find(m => m.promotion === type);
      const b = node('button'); b.type = 'button'; b.setAttribute('aria-label', `Promote to ${NAMES[type]}`);
      const img = node('img'); img.src = pieceSrc({ color: human, type }); img.alt = ''; b.append(img);
      b.onclick = () => { const chosen = promotion; promotion = null; $('promotion-dialog').close(); if (chosen?.token === generation && active) commitMove(move); };
      $('promotion-choices').append(b);
    }
    $('promotion-dialog').showModal();
  } else commitMove(possible[0], withAnimation);
  return true;
}
function selectSquare(square, withAnimation = true) {
  focusSquare = square;
  if (!active || loading || promotion || updateClocks().flagged) return;
  if (game.turn() !== human) {
    if (!prefs.premove) return;
    if (selected && premove.set(game, human, selected, square, generation)) { selected = null; drawBoard(); return; }
    selected = game.get(square)?.color === human && selected !== square ? square : null;
    drawBoard(); return;
  }
  if (selected && tryMove(selected, square, withAnimation)) return;
  selected = game.get(square)?.color === human && selected !== square ? square : null;
  drawBoard();
}

// ---------- pointer input (click and drag) ----------
const board = $('board');
board.addEventListener('pointerdown', e => {
  const sq = e.target.closest('.square');
  if (!sq || e.button > 0) return;
  const piece = game.get(sq.dataset.square);
  drag = { from: sq.dataset.square, x: e.clientX, y: e.clientY, id: e.pointerId, ghost: null, movable: Boolean(active && piece?.color === human), over: null };
  if (drag.movable) board.setPointerCapture(e.pointerId);
});
board.addEventListener('pointermove', e => {
  if (!drag || drag.id !== e.pointerId || !drag.movable) return;
  if (!drag.ghost && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
  if (!drag.ghost) {
    const from = board.querySelector(`[data-square="${drag.from}"]`);
    drag.ghost = node('img', undefined, 'drag-ghost'); drag.ghost.src = pieceSrc(game.get(drag.from)); drag.ghost.alt = '';
    const size = from.getBoundingClientRect().width; drag.ghost.style.width = drag.ghost.style.height = size + 'px';
    document.body.append(drag.ghost); from.classList.add('dragging');
    if (selected !== drag.from) { selected = drag.from; drawBoard(); board.querySelector(`[data-square="${drag.from}"]`).classList.add('dragging'); }
  }
  drag.ghost.style.left = e.clientX + 'px'; drag.ghost.style.top = e.clientY + 'px';
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.square');
  if (drag.over !== over) { drag.over?.classList.remove('drop-target'); over?.classList.add('drop-target'); drag.over = over; }
});
function endDrag(e, cancelled = false) {
  if (!drag || drag.id !== e.pointerId) return;
  const d = drag; drag = null;
  d.over?.classList.remove('drop-target');
  if (d.ghost) {
    d.ghost.remove();
    const target = cancelled ? null : document.elementFromPoint(e.clientX, e.clientY)?.closest('.square');
    if (target && target.dataset.square !== d.from) { selected = d.from; selectSquare(target.dataset.square, false); }
    else drawBoard();
    return;
  }
  if (!cancelled) selectSquare(d.from);
}
board.addEventListener('pointerup', e => endDrag(e));
board.addEventListener('pointercancel', e => endDrag(e, true));
board.addEventListener('click', e => { const sq = e.target.closest('.square'); if (sq && e.detail === 0) selectSquare(sq.dataset.square); });
board.addEventListener('contextmenu', e => { e.preventDefault(); premove.clear(); selected = null; drawBoard(); });
board.addEventListener('keydown', e => {
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[e.key];
  if (delta === undefined) return;
  e.preventDefault();
  const buttons = [...board.children], index = buttons.indexOf(e.target), next = index + delta;
  if (next < 0 || next >= 64 || (Math.abs(delta) === 1 && Math.floor(next / 8) !== Math.floor(index / 8))) return;
  focusSquare = buttons[next].dataset.square;
  buttons.forEach(b => { b.tabIndex = b.dataset.square === focusSquare ? 0 : -1; }); buttons[next].focus();
});
document.addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (e.key === 'Escape') { premove.clear(); selected = null; hint = null; drawBoard(); }
  if (e.key === 'f' && !e.metaKey && !e.ctrlKey) $('flip').click();
});

// ---------- actions ----------
$('new-game').onclick = () => newGame();
$('quick-play').onclick = () => newGame();
new IntersectionObserver(([e]) => document.body.classList.toggle('setup-in-view', e.isIntersecting), { threshold: .6 }).observe($('new-game'));
$('rematch').onclick = () => newGame();
$('result-close').onclick = () => { $('result').hidden = true; };
$('show-setup').onclick = () => { if (active) { $('setup').hidden = !$('setup').hidden; } else showSetup(true); };
$('flip').onclick = () => { flipped = !flipped; buildBoard(); drawBoard(); };
$('insight-toggle').onclick = () => { prefs.insight = !prefs.insight; savePrefs(); applyAppearance(); drawArrows(); };
$('undo').onclick = () => {
  if ($('undo').disabled) return;
  game.undo(); if (game.turn() !== human) game.undo();
  takebacks++; premove.clear(); hint = null; lastAnswer = null; selected = null;
  const history = game.history({ verbose: true }); lastMove = history.at(-1) || null;
  drawBoard(); renderMoves(); renderInsight(); refreshButtons(); status('Your move');
};
$('hint').onclick = async () => {
  if ($('hint').disabled || !worker) return;
  const token = generation, fen = game.fen();
  $('hint').disabled = true; status(`Asking ${modelName()}…`);
  try {
    const answer = await request('move', { fen, noBook: true });
    if (token !== generation || game.fen() !== fen) return;
    hint = answer.move; const san = new Chess(fen).move({ from: hint.slice(0, 2), to: hint.slice(2, 4), promotion: hint[4] }).san;
    status(`${modelName()} would play ${san}`); drawArrows();
  } catch (error) { if (token === generation) toast(error.message); }
  finally { refreshButtons(); }
};
$('resign').onclick = () => { if (active) $('resign-dialog').showModal(); };
$('cancel-resign').onclick = () => $('resign-dialog').close();
$('confirm-resign').onclick = () => { $('resign-dialog').close(); if (active && !updateClocks().flagged) finish(`${modelName()} wins`, 'You resigned', human === 'w' ? '0-1' : '1-0'); };
$('promotion-dialog').addEventListener('cancel', () => { promotion = null; });
function downloadPGN() {
  game.header('Event', 'Chess Lab game', 'Site', 'Chess Lab', 'White', human === 'w' ? 'Human' : modelName(), 'Black', human === 'b' ? 'Human' : modelName(), 'Result', result,
    'Seed', gameSeed, 'Book', gameBook ? 'on' : 'off', 'BookSource', gameBookSource, 'BookHash', gameBookSHA256, 'BookHashAlgorithm', 'SHA256', 'Takebacks', String(takebacks));
  if (startFen) game.header('SetUp', '1', 'FEN', startFen);
  const url = URL.createObjectURL(new Blob([game.pgn() + '\n'], { type: 'application/x-chess-pgn' }));
  const a = document.createElement('a'); a.href = url; a.download = 'chess-lab-game.pgn'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('download-pgn').onclick = downloadPGN; $('result-pgn').onclick = downloadPGN;

// Setup controls (take effect at the next game).
$('color-choice').addEventListener('click', e => { const b = e.target.closest('[data-color]'); if (!b) return; prefs.color = b.dataset.color; savePrefs(); applyAppearance(); });
$('time-choice').addEventListener('click', e => { const b = e.target.closest('[data-time]'); if (!b) return; prefs.time = b.dataset.time; savePrefs(); applyAppearance(); });
$('opponents').addEventListener('click', e => { const b = e.target.closest('[data-model]'); if (!b) return; prefs.model = b.dataset.model; savePrefs(); renderOpponents(); updateQuickPlay(); if (!active) { $('opponent-name').textContent = modelName(); $('opponent-icon').setAttribute('href', '#' + family(prefs.model).icon); } });

// Settings sheet.
const openSheet = id => { $(id).showModal(); };
$('open-settings').onclick = () => openSheet('settings');
$('open-about').onclick = () => openSheet('about');
for (const d of document.querySelectorAll('dialog.sheet')) {
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
}
$('board-themes').addEventListener('click', e => { const b = e.target.closest('[data-board]'); if (!b) return; prefs.board = b.dataset.board; savePrefs(); applyAppearance(); });
$('app-theme').addEventListener('click', e => { const b = e.target.closest('[data-theme]'); if (!b) return; prefs.theme = b.dataset.theme; savePrefs(); applyAppearance(); });
for (const [id, key] of [['show-legal', 'legal'], ['show-coords', 'coords'], ['premove', 'premove'], ['book', 'book']]) {
  $(id).addEventListener('change', () => { prefs[key] = $(id).checked; if (key === 'premove') premove.clear(); savePrefs(); applyAppearance(); drawBoard(); });
}
$('book-source').addEventListener('change', () => { prefs.bookSource = $('book-source').value; savePrefs(); });
$('use-custom').onclick = () => {
  const minutes = Number($('custom-minutes').value), increment = Number($('custom-increment').value);
  if (!(minutes >= 0.05 && minutes <= 180 && increment >= 0 && increment <= 180)) { toast('Custom clock: 0.05–180 minutes, 0–180 s increment.'); return; }
  prefs.custom = [minutes, increment]; prefs.time = 'custom'; savePrefs(); applyAppearance(); toast(`Next game: ${minutes} min + ${increment} s`);
};
$('fen-form').onsubmit = e => {
  e.preventDefault();
  const fen = $('fen').value.trim();
  if (!fen) { toast('Paste a FEN first.'); return; }
  try { new Chess(fen); } catch (error) { toast(`Invalid FEN: ${error.message}`); return; }
  $('settings').close(); newGame(fen);
};
$('sound').onclick = () => {
  sound.setEnabled(!sound.enabled);
  $('sound').setAttribute('aria-pressed', String(sound.enabled));
  $('sound').querySelector('use').setAttribute('href', sound.enabled ? '#i-sound' : '#i-mute');
};
document.addEventListener('pointerdown', () => sound.unlock(), { capture: true });
document.addEventListener('keydown', () => sound.unlock(), { capture: true });

// ---------- catalogue ----------
function renderOpponents() {
  const box = $('opponents');
  box.replaceChildren();
  for (const m of manifest?.models || []) {
    const fam = family(m.id);
    const b = node('button', undefined, 'opponent'); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.model = m.id;
    b.setAttribute('aria-checked', String(m.id === prefs.model));
    const avatar = node('span', undefined, 'avatar'); avatar.append(icon(fam.icon));
    const text = node('span'); const title = node('b', neutral(m.name)); if (fam.badge) title.append(node('span', fam.badge, 'badge'));
    text.append(title, node('small', fam.blurb));
    const meter = node('span', undefined, 'strength'); meter.title = `Relative strength ${fam.strength} of 5`;
    for (let i = 1; i <= 5; i++) meter.append(node('i', undefined, i <= fam.strength ? 'on' : ''));
    b.append(avatar, text, meter); box.append(b);
  }
}
async function loadManifest() {
  const response = await fetch(new URL('./models/manifest.json', import.meta.url));
  if (!response.ok) throw new Error(`Model list unavailable (HTTP ${response.status}).`);
  const data = await response.json();
  if (!Array.isArray(data.models) || !data.models.length || data.models.some(m => !/^[a-z][a-z0-9-]*$/.test(m.id) || typeof m.name !== 'string')) throw new Error('Invalid model manifest.');
  manifest = data;
  if (!data.models.some(m => m.id === prefs.model)) prefs.model = data.models[0].id;
  renderOpponents();
  $('model-downloads').replaceChildren();
  const base = new URL('./models/', import.meta.url);
  for (const m of data.models) {
    const row = node('div'), info = node('span', neutral(m.name));
    const count = n => Number.isFinite(n) ? n.toLocaleString('en-US') : '—';
    info.append(node('small', ` · ${count(m.parameters)} parameters`));
    const link = node('a', `${(m.bytes / 1048576).toFixed(1)} MiB`); link.href = modelResourceURL(m, base).href; link.download = m.file;
    row.append(info, link); $('model-downloads').append(row);
  }
  if (!active && !loading) { $('opponent-name').textContent = modelName(); $('opponent-icon').setAttribute('href', '#' + family(prefs.model).icon); }
  return data;
}
async function loadBookManifest() {
  const response = await fetch(new URL('./books/manifest.json', import.meta.url));
  if (!response.ok) throw new Error(`Opening books unavailable (HTTP ${response.status}).`);
  const data = await response.json();
  if (data?.version !== 1 || data.default !== 'eco' || !Array.isArray(data.books) || !data.books.length) throw new Error('Invalid opening-book registry.');
  bookManifest = data;
  $('book-source').replaceChildren(...data.books.filter(e => /^[a-z][a-z0-9-]*$/.test(e.id)).map(e => { const o = node('option', e.name); o.value = e.id; return o; }));
  $('book-source').value = data.books.some(e => e.id === prefs.bookSource) ? prefs.bookSource : 'eco';
  return data;
}
const manifestReady = Promise.all([loadManifest(), loadBookManifest()]);
manifestReady.catch(error => { $('model-downloads').textContent = error.message; toast(error.message); });

applyAppearance();
resetPosition();
status('Pick an opponent and press Play');
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyAppearance);
setInterval(() => { if (active) updateClocks(); }, 100);
document.addEventListener('visibilitychange', updateClocks);
window.__chessLabReady = true;
