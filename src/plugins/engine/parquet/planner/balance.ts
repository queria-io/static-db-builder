// Sizes for the files of a term index with postingRows: "auto". A file costs its fixed part however
// few rows it has, and a round trip costs as much as the bytes that a connection carries meanwhile.
// benchmarks/partitioning/SIZING.md and TRIPS.md have the reasons and the measurements.

/** Bytes of a file without rows, and of each row. */
export type Fitted = { header: number; row: number };
/** The size of a file with up to this many rows, and how many it has. */
export type Sample = (rows: number) => Promise<{ bytes: number; rows: number }>;

/** Bytes that a connection carries in one round trip, such as 80 ms at 10 Mbps. */
const tripBytes = 100_000;

/** Undefined for a table too small to divide. */
export async function fit(sample: Sample): Promise<Fitted | undefined> {
  const small = await sample(64);
  const large = await sample(256);
  if (large.rows <= small.rows) return undefined;
  const row = Math.max(1, (large.bytes - small.bytes) / (large.rows - small.rows));
  return { header: Math.max(1, small.bytes - small.rows * row), row };
}

/**
 * Rows of a batch of a long list. Batches as large as the fixed part transfer the least, and batches
 * as large as a round trip take the least time. This is the middle of the two, within maxBytes.
 */
export function batchRows({ header, row }: Fitted, maxBytes: number) {
  const wanted = Math.round(Math.log2(Math.sqrt(header * tripBytes) / row));
  const most = Math.floor(Math.log2(Math.max(1, (maxBytes - header) / row)));
  return 2 ** Math.max(0, Math.min(wanted, most));
}

/** Files that share these rows, when each has about `excess` times its fixed part in rows. */
export const sharedFiles = (rows: number, { header, row }: Fitted, excess = 1) =>
  2 ** Math.max(0, Math.round(Math.log2((rows * row) / (header * excess))));

/**
 * Which lists stay in shared files, and in how many. A list that would fill a shared file alone gets
 * files of its own. When the files do not fit into `slots`, each holds more rows until they do.
 * `lists` has how many lists there are of each length. `least` gives the files that the read limit needs for some rows, and `fixed` sets their number.
 */
export function shareLists(
  lists: readonly (readonly [length: number, count: number])[],
  fitted: Fitted,
  batch: number,
  slots: number,
  least: (bytes: number) => number,
  fixed?: number,
) {
  const { header, row } = fitted;
  const plan = (excess: number) => {
    const own = Math.min(batch, Math.max(1, Math.round((excess * header) / row)));
    let rows = 0;
    let dedicated = 0;
    for (const [n, count] of lists) {
      if (n > own) dedicated += Math.ceil(n / batch) * count;
      else rows += n * count;
    }
    const needed = least(Math.ceil(header + rows * row));
    const files = fixed ?? Math.max(needed, sharedFiles(rows, fitted, excess));
    return { files, own, total: files + dedicated, last: own === batch && files <= (fixed ?? needed) };
  };
  const ideal = plan(1);
  let chosen = ideal;
  for (let excess = 2; chosen.total > slots && !chosen.last; excess *= 2) chosen = plan(excess);
  // Even the fewest files may not fit. Then the longest lists get files first and the rest share.
  return {
    files: Math.min(chosen.files, 2 ** Math.floor(Math.log2(slots))),
    own: chosen.own,
    ideal: ideal.total,
    total: Math.min(chosen.total, slots),
  };
}
