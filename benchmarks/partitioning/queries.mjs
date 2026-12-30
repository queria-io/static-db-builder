// Queries drawn from the titles with a fixed seed. No log of real searches is used.
import { termsOf } from "../../dist/plugins/engine/parquet/terms.js";
import { stopAt } from "./model.mjs";

export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Share of each kind of query. "typing" looks like search-as-you-type, "lookup" like whole words. */
export const mixes = {
  typing: { pair: 0.35, short: 0.35, word: 0.2, phrase: 0.05, absent: 0.05 },
  lookup: { pair: 0.1, short: 0.1, word: 0.35, phrase: 0.3, absent: 0.15 },
};

const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
const wordsOf = (text) =>
  [...segmenter.segment(text)].filter((s) => s.isWordLike && Array.from(s.segment).length > 1);

export function sampleQueries(texts, mix, count, seed, categories) {
  const next = random(seed);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const cut = (chars, n) => {
    const start = Math.floor(next() * (chars.length - n + 1));
    return chars.slice(start, start + n).join("");
  };
  const make = {
    pair: (text) => cut(Array.from(text), 2),
    short: (text) => cut(Array.from(text), 3 + Math.floor(next() * 2)),
    word: (text) => pick(wordsOf(text))?.segment,
    // Two adjacent words with whatever is between them.
    phrase(text) {
      const words = wordsOf(text);
      const i = Math.floor(next() * (words.length - 1));
      const [a, b] = [words[i], words[i + 1]];
      return a && b && text.slice(a.index, b.index + b.segment.length);
    },
    // Two words of different titles. Their terms usually exist and the pair usually does not.
    absent: (text) => [pick(wordsOf(text)), pick(wordsOf(pick(texts)))].map((w) => w?.segment ?? "").join(" "),
  };
  const queries = [];
  while (queries.length < count) {
    let p = next();
    const kind = Object.keys(mix).find((name) => (p -= mix[name]) < 0) ?? "word";
    const row = Math.floor(next() * texts.length);
    if (Array.from(texts[row]).length < 5) continue;
    const text = make[kind](texts[row])?.trim();
    if (!text || Array.from(text).length < 2) continue;
    // Every other query of a table with categories filters by that of the title it came from.
    queries.push({ text, kind, ...(categories?.[row] && queries.length % 2 && { category: categories[row] }) });
  }
  return queries;
}

/** The list a query reads, the matches in it and where each page of k can stop. */
export function resolve({ texts, lists }, query, k, categories) {
  const terms = termsOf(query.text, 2);
  if (!terms.every((term) => lists.has(term))) return { ...query, term: undefined, n: 0, matches: 0, ends: [0] };
  const [term] = terms.sort((a, b) => lists.get(a).length - lists.get(b).length || (a < b ? -1 : 1));
  const list = lists.get(term);
  const matches = list.flatMap((i, at) =>
    texts[i].includes(query.text) && (!query.category || categories[i] === query.category) ? [at] : []);
  const pages = Math.max(1, Math.ceil(matches.length / k));
  return {
    ...query, term, n: list.length, matches: matches.length, ids: matches.map((at) => list[at] + 1),
    ends: Array.from({ length: pages }, (_, j) => stopAt(matches, (j + 1) * k, list.length)),
  };
}

/** Where a session stops when each further page is read with probability q. */
export const stopsOf = ({ ends }, q) =>
  ends.map((end, j) => [end, q ** j * (j < ends.length - 1 ? 1 - q : 1)]).filter(([, weight]) => weight > 0);
