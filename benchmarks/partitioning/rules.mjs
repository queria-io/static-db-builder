// Candidate rules. Each gives the cuts of a list, from what a build knows.
//
// header, row: from calibrate(). auto: rows that postingRows "auto" chose without a file limit.
// autoFitted: the same after doubling it to fit the file budget. history: queries of the
// training mix by term. scale: doubled until the index fits the file budget, as the library does.
// "variable" and "per token" weigh a file by it instead.
import { breakEven, expected, growing, linear, optimal, survival, uniform } from "./model.mjs";
import { stopsOf } from "./queries.mjs";

export const fixedSizes = [32, 64, 128, 256, 512, 1024, 2048];
// A growing block stops growing here, which bounds the memory and the waste of one read.
const largestBlock = 32 * 1024;
// The search for variable cuts looks at no more than this many places in a list.
const grid = 400;
export const continuing = 0.25;

export function trainingSurvival(queries, n) {
  return survival(queries.flatMap((query) => stopsOf(query, continuing)), n);
}

/** Bytes over all training queries that a file has to save. Nothing while the budget suffices. */
const price = (header, scale) => (header * (scale - 1)) / 16;

const positions = (n) => {
  const step = Math.max(1, Math.ceil(n / grid));
  return Array.from({ length: Math.ceil(n / step) }, (_, i) => i * step);
};

export const rules = {
  auto: ({ auto, scale }) => ({ n }) => uniform(n, auto * scale),
  ...Object.fromEntries(fixedSizes.map((rows) => ["fixed " + rows, () => ({ n }) => uniform(n, rows)])),
  // One size for the index, from the file header and the size of a row.
  "break-even": ({ header, row, scale }) => ({ n }) => uniform(n, breakEven(header, row) * scale),
  // The same first block, then blocks that double. 
  growing: ({ header, row, scale }) => ({ n }) =>
    growing(n, breakEven(header, row) * scale, { cap: Math.max(breakEven(header, row) * scale, largestBlock / row) }),
  // Blocks that double from the size "auto" ends with, after its own search for a size that fits.
  "auto growing": ({ autoFitted, row, scale }) => ({ n }) =>
    growing(n, autoFitted * scale, { cap: Math.max(autoFitted * scale, largestBlock / row) }),
  // The size that would have served the training queries of the term best.
  "per token": ({ header, row, scale, history }) => ({ term, n }) => {
    const seen = history.get(term);
    const fallback = breakEven(header, row) * scale;
    if (!seen) return uniform(n, fallback);
    const S = trainingSurvival(seen, n);
    const cost = (rows) => expected(uniform(n, rows), n, linear(header, row), S);
    const priced = (rows) => seen.length * cost(rows) + price(header, scale) * Math.ceil(n / rows);
    return uniform(n, [...[1, 2, 4, 8, 16, 32].map((m) => breakEven(header, row) * m), n]
      .reduce((a, b) => (priced(b) < priced(a) ? b : a)));
  },
  // The cuts that would have served the training queries of the term best.
  variable: ({ header, row, scale, history }) => ({ term, n }) => {
    const seen = history.get(term);
    if (!seen) return uniform(n, breakEven(header, row) * scale);
    return optimal(n, linear(header, row), trainingSurvival(seen, n), {
      starts: positions(n), perFile: price(header, scale) / seen.length,
    }).cuts;
  },
};
