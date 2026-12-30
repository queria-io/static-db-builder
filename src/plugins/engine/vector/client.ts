import { SdbError, checkOptions, invalid, parseFile } from "../../../core/errors.js";
import { decompress } from "../../../core/zstd.js";
import { separate, type SeparateFiles, type SeparateOutput } from "../../../core/engine.js";
import { decode } from "../../../core/json-row.js";
import {
  columnName,
  schemaKey,
  type Column,
  type LogicalSchema,
  type Row,
  type Table,
} from "../../../core/logical.js";
import { writeVectors } from "#sdb-vector-build";

const engine = separate("vector");

/** cosine: 1 - cosine similarity. euclidean: straight-line distance. */
export type Metric = "cosine" | "euclidean";
export type Nearest = { column: string; metric: Metric };
/** Number of rows and numbers in each vector. */
export type Layout = Record<string, { rows: number; dimensions: number }>;
/** The first row and the length of each block of rows, in file order. */
export type BlockIndex = { starts: number[]; lengths: number[] };

type VectorColumn<S extends LogicalSchema> = {
  [K in keyof S & string]: S[K] extends { kind: "list"; element: { kind: "real" } }
    ? Column<S, K>
    : never;
}[keyof S & string];
export type Hit<S extends LogicalSchema> = { row: Row<S>; distance: number };
type Search<S extends LogicalSchema> = (
  vector: readonly number[],
  options?: { limit?: number },
) => Promise<Hit<S>[]>;

const parse = (data: Uint8Array): unknown =>
  JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decompress(data)));

/** Rows nearest to the query, nearest first. Rows at the same distance keep file order. */
export function nearestRows(
  vectors: Float32Array,
  dimensions: number,
  metric: Metric,
  query: Float32Array,
  limit: number,
) {
  const rows = vectors.length / dimensions;
  const cosine = metric === "cosine";
  const length = Math.hypot(...query);
  const found: { row: number; distance: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const start = row * dimensions;
    let sum = 0;
    let squares = 0;
    for (let i = 0; i < dimensions; i++) {
      const value = vectors[start + i];
      if (cosine) {
        sum += value * query[i];
        squares += value * value;
      } else sum += (value - query[i]) ** 2;
    }
    const distance = cosine ? 1 - sum / (Math.sqrt(squares) * length) : Math.sqrt(sum);
    if (found.length === limit && distance >= found[limit - 1].distance) continue;
    let at = found.length;
    while (at && found[at - 1].distance > distance) at--;
    found.splice(at, 0, { row, distance });
    if (found.length > limit) found.pop();
  }
  return found;
}

function open(
  logical: LogicalSchema,
  { column, metric }: Nearest,
  id: string,
  { files, range, remember, layout }: SeparateFiles,
) {
  if (!range) throw invalid("The vector engine reads parts of a file. Pass range to createClient");
  const { rows, dimensions } = ((layout ?? {}) as Layout)[id] ?? {};
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(dimensions))
    throw Error("Missing vector layout " + id);
  const columns = Object.entries(logical).filter(([name]) => name !== column);

  const load = (name: string) => async () => {
    const data = await files(`${id}/${name}`);
    if (!data) throw new SdbError("SDB_MISSING_FILE", `Missing vector file ${id}/${name}`);
    return data;
  };
  const vectors = () =>
    remember(id + "/vectors", async () => {
      const data = await load("vectors.bin")();
      if (data.byteLength !== rows * dimensions * 4)
        throw new SdbError("SDB_READ_FAILED", "Wrong length of vector file " + id);
      return new Float32Array(data);
    });
  const blocks = () =>
    remember(id + "/index", async () => {
      const data = await load("index.zst")();
      const { starts, lengths } = (await parseFile(id + "/index.zst", () =>
        parse(new Uint8Array(data)),
      )) as BlockIndex;
      const offsets = [0];
      for (const length of lengths) offsets.push(offsets.at(-1)! + length);
      return { starts, offsets };
    });

  return async (vector: readonly number[], options: { limit?: number } = {}) => {
    checkOptions(options, ["limit"]);
    const { limit = 10 } = options;
    if (!Array.isArray(vector) && !ArrayBuffer.isView(vector)) throw invalid(`${column} expects a list of numbers`);
    if (!Number.isSafeInteger(limit) || limit < 1) throw invalid("limit must be a positive integer");
    const query = Float32Array.from(vector);
    // The vectors are 32-bit, so a number that is finite only in 64 bits has no distance.
    if (vector.length !== dimensions || !vector.every(Number.isFinite) || !query.every(Number.isFinite))
      throw invalid(`${column} expects ${dimensions} finite numbers that fit in 32 bits`);
    if (metric === "cosine" && !query.some(Boolean))
      throw invalid(`${column} expects a vector other than zero for cosine`);
    const [data, { starts, offsets }] = await Promise.all([vectors(), blocks()]);
    const found = nearestRows(data, dimensions, metric, query, limit);
    const blockOf = (row: number) => {
      let lo = 0;
      let hi = starts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid] <= row) lo = mid + 1;
        else hi = mid;
      }
      return lo - 1;
    };
    const wanted = [...new Set(found.map(({ row }) => blockOf(row)))].sort((a, b) => a - b);
    const runs: { start: number; end: number }[] = [];
    for (const block of wanted) {
      const last = runs.at(-1);
      if (last?.end === block) last.end++;
      else runs.push({ start: block, end: block + 1 });
    }
    const read = new Map<number, unknown[][]>();
    await Promise.all(
      runs.map(async ({ start, end }) => {
        const from = offsets[start];
        const bytes = new Uint8Array(await range(id + "/rows.bin", from, offsets[end] - from));
        if (bytes.length !== offsets[end] - from) throw new SdbError("SDB_READ_FAILED", "Short vector rows " + id);
        for (let block = start; block < end; block++)
          read.set(
            block,
            await parseFile(
              id + "/rows.bin",
              () => parse(bytes.subarray(offsets[block] - from, offsets[block + 1] - from)) as unknown[][],
            ),
          );
      }),
    );
    return found.map(({ row, distance }) => {
      const block = blockOf(row);
      const values = read.get(block)![row - starts[block]];
      return {
        row: {
          ...Object.fromEntries(columns.map(([name, type], i) => [name, decode(type, values[i])])),
          [column]: Array.from(data.subarray(row * dimensions, (row + 1) * dimensions)),
        },
        distance,
      };
    });
  };
}

/**
 * Searches of one table by distance between vectors. sdb build generates this from nearest() in
 * the config. Every search compares the query with every row, so the answer is exact.
 */
export function vector<
  S extends LogicalSchema,
  const C extends Record<string, { column: VectorColumn<S>; metric: Metric }>,
>(table: Table<S>, searches: C) {
  const logical = table[schemaKey];
  const contract: Record<string, Nearest> = Object.fromEntries(
    Object.entries(searches).map(([id, { column, metric }]) => {
      const name = columnName(logical, column);
      const type = logical[name];
      if (type.kind !== "list" || type.element.kind !== "real")
        throw Error(`${name} is ${type.kind}, expected a list of real`);
      return [id, { column: name, metric }];
    }),
  );
  return {
    engine,
    logical,
    contract,
    write: (context: SeparateOutput) => writeVectors(context, logical, contract),
    bind: (context: SeparateFiles) =>
      Object.fromEntries(
        Object.entries(contract).map(([id, search]) => [id, open(logical, search, id, context)]),
      ) as { [K in keyof C]: Search<S> },
  };
}
