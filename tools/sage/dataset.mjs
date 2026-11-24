// Turns teacher-labelled positions into per-move feature activations by running the
// actual Sage feature circuits (the same neurons that ship), so fitting sees exactly
// what the deployed network computes.
import { readFileSync } from 'node:fs';
import { Chess } from '../../src/chess.mjs';
import { encodePosition } from '../../src/engine.mjs';
import { evaluateCSR, evalLin } from './graph.mjs';

const canonical = (square, own) => (own === 'w' ? Number(square[1]) - 1 : 8 - Number(square[1])) * 8 + square.charCodeAt(0) - 97;
export const moveIndex = (move, own) => (canonical(move.slice(0, 2), own) * 64 + canonical(move.slice(2, 4), own)) * 5 + (move[4] ? ' qrbn'.indexOf(move[4]) : 0);

/** Stable 32-bit hash of a game id; used to split train/validation by game. */
export const gameHash = id => { let h = 2166136261; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };

export function readRecords(files) {
  const records = [];
  for (const file of files) for (const line of readFileSync(file, 'utf8').split('\n')) if (line.trim()) {
    try { records.push(JSON.parse(line)); } catch { /* a generator may be mid-write */ }
  }
  return records;
}

/**
 * Packs records into flat typed arrays:
 * positions p: moves [moveStart[p], moveStart[p+1]); move m: features [featStart[m], featStart[m+1]).
 */
export function extract(sage, records, { clip = 1000 } = {}) {
  const csr = sage.graph.csr();
  const values = new Float64Array(csr.inputCount + csr.n);
  const moveStart = [0], featStart = [0], fids = [], vals = [], cps = [], moveNames = [], fens = [], games = [];
  for (const record of records) {
    const own = record.fen.split(' ')[1];
    evaluateCSR(csr, encodePosition(record.fen), values);
    for (const [move, cp] of record.scores) {
      const list = sage.moves.get(moveIndex(move, own)) || [];
      for (const [f, e] of list) {
        const v = evalLin(e, values);
        if (v !== 0) { fids.push(f); vals.push(v); }
      }
      featStart.push(fids.length);
      cps.push(Math.max(-clip, Math.min(clip, cp)));
      moveNames.push(move);
    }
    moveStart.push(cps.length);
    fens.push(record.fen); games.push(record.game);
  }
  return {
    positions: fens.length, moveStart: Uint32Array.from(moveStart), featStart: Uint32Array.from(featStart),
    fids: Uint16Array.from(fids), vals: Float32Array.from(vals), cps: Float32Array.from(cps), moveNames, fens, games,
    featureCount: sage.features.length,
  };
}

export function legalCheck(record) {
  const chess = new Chess(record.fen);
  return chess.moves().length === record.scores.length;
}
