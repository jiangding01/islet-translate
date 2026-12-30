// Headwords a regular inflection may come from, shared by the lookups and
// scripts/build-senses.mjs, which runs this file directly under Node (type imports only).

import type { InflectionSuffix } from './derive';

export interface LemmaCandidate {
  stem: string;
  suffix: InflectionSuffix;
}

/**
 * Headwords a regular inflection may come from, in the order tried: -s, -es, -ies → y,
 * -ied → y, then -ed and -ing. A stem ending in a doubled consonant is tried as it is, then
 * undoubled (added → add, stopped → stop, running → run); any other stem with an e added
 * first, then as it is (changed → change, not chang; hoped → hope, not hop; played → play).
 */
export function lemmaCandidates(word: string): LemmaCandidate[] {
  const out: LemmaCandidate[] = [];
  const add = (stem: string, suffix: InflectionSuffix) => {
    if (stem.length >= 2 && !out.some((candidate) => candidate.stem === stem)) {
      out.push({ stem, suffix });
    }
  };
  if (word.endsWith('s')) add(word.slice(0, -1), 's');
  if (word.endsWith('es')) add(word.slice(0, -2), 's');
  if (word.endsWith('ies')) add(`${word.slice(0, -3)}y`, 'ies');
  if (word.endsWith('ied')) add(`${word.slice(0, -3)}y`, 'ied');
  for (const suffix of ['ed', 'ing'] as const) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) {
      add(stem, suffix);
      add(stem.slice(0, -1), suffix);
    } else {
      add(`${stem}e`, suffix);
      add(stem, suffix);
    }
  }
  return out;
}

/** The words of one or two letters whose forms have senses worth naming them for. */
const SHORT_HEADWORDS = new Set(['be', 'do', 'go', 'ax', 'ox', 'ad', 'pc']);

/**
 * Whether the senses may name `word` as another word's headword. Of one or two letters only
 * a few may: the rules would make `aw` of AWS and `sm` of SMS, and ECDICT itself says `p` of `ps`.
 */
export const isHeadword = (word: string): boolean => word.length > 2 || SHORT_HEADWORDS.has(word);
