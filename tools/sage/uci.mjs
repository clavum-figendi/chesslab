// Minimal UCI client for development tooling (teacher labels and match opponents).
// Never used by the browser or laptop players.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

export const STOCKFISH = process.env.STOCKFISH_PATH || fileURLToPath(new URL('../../.cache/engines/root/usr/games/stockfish', import.meta.url));
const MATE = 30000;

export async function openStockfish({ path = STOCKFISH, hash = 32, options = {} } = {}) {
  const child = spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  let waiter = null;
  const buffer = [];
  lines.on('line', line => { if (waiter) waiter(line); else buffer.push(line); });
  const next = () => buffer.length ? Promise.resolve(buffer.shift()) : new Promise(resolve => { waiter = line => { waiter = null; resolve(line); }; });
  const send = command => child.stdin.write(command + '\n');
  async function until(prefix, onLine) {
    for (;;) { const line = await next(); if (line.startsWith(prefix)) return line; onLine?.(line); }
  }
  send('uci'); await until('uciok');
  for (const [name, value] of Object.entries({ Threads: 1, Hash: hash, ...options })) send(`setoption name ${name} value ${value}`);
  send('isready'); await until('readyok');
  return {
    /** Score every legal move (multiPV = all) from the side to move; returns [{move, cp}] best first. */
    async scoreAll(fen, { depth, count }) {
      send(`setoption name MultiPV value ${Math.max(1, Math.min(500, count))}`);
      send(`position fen ${fen}`); send(`go depth ${depth}`);
      const best = new Map();
      await until('bestmove', line => {
        if (!line.startsWith('info ') || !line.includes(' multipv ') || line.includes(' bound')) return;
        const d = Number(/ depth (\d+)/.exec(line)?.[1]);
        if (d !== depth) return;
        const move = / pv (\S+)/.exec(line)?.[1];
        const cp = / score cp (-?\d+)/.exec(line), mate = / score mate (-?\d+)/.exec(line);
        if (!move || (!cp && !mate)) return;
        best.set(move, cp ? Number(cp[1]) : Math.sign(Number(mate[1])) * (MATE - Math.abs(Number(mate[1]))));
      });
      return [...best].map(([move, cp]) => ({ move, cp })).sort((a, b) => b.cp - a.cp);
    },
    /** Play a move under a node/time/depth limit, optionally weakened via options set at open. */
    async bestMove(fen, { moves = [], startFen = null, go = 'depth 1' } = {}) {
      send('setoption name MultiPV value 1');
      send(`position ${startFen ? 'fen ' + startFen : fen ? 'fen ' + fen : 'startpos'}${moves.length ? ' moves ' + moves.join(' ') : ''}`);
      send(`go ${go}`);
      const line = await until('bestmove');
      return line.split(' ')[1];
    },
    newGame() { send('ucinewgame'); send('isready'); return until('readyok'); },
    close() { try { send('quit'); } catch {} setTimeout(() => child.kill(), 500).unref(); },
  };
}
