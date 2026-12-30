export type Rows = unknown[][];
type Parse = (data: Uint8Array) => Promise<{ rows: Rows; size: number }>;
type Block = { bytes: Promise<Uint8Array>; parsed?: ReturnType<Parse>; size: number };

/** Bytes of a file, from the first one up to the one before to. */
export type Part = { from: number; to: number };

/** Reading this many bytes that no search needs is faster than another request. */
const GAP = 16 * 1024;

/** Groups parts that are close to each other, so that one request reads each group. */
export function grouped<T extends Part>(parts: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const part of parts) {
    const last = groups.at(-1);
    if (last && part.from - last.at(-1)!.to <= GAP) last.push(part);
    else groups.push([part]);
  }
  return groups;
}
export const spanOf = (parts: readonly Part[]): Part => ({
  from: parts[0].from,
  to: parts.at(-1)!.to,
});

/** Characters of JSON to keep parsed. The rows take several times as much memory. */
const LIMIT = 2 * 1024 * 1024;

/**
 * The blocks that one client read last. A server creates a client for each request, so searches of
 * a request that need the same block read and parse it once. Blocks are not put in memory, because
 * a request on Cloudflare Workers cannot wait for a read that another request started.
 */
export class RecentBlocks {
  #blocks = new Map<string, Block>();
  #size = 0;

  /**
   * The rows of the blocks, one block at a time. read is called at most once, for the part that is
   * not here.
   */
  async *rows(
    file: string,
    wanted: readonly Part[],
    read: (part: Part) => Promise<Uint8Array>,
    parse: Parse,
  ): AsyncGenerator<Rows> {
    const idOf = ({ from }: Part) => file + ":" + from;
    const missing = wanted.filter((part) => !this.#blocks.has(idOf(part)));
    if (missing.length) {
      const span = spanOf(missing);
      const data = read(span);
      for (const part of missing) {
        // A copy, so that a block that is kept does not keep the whole range.
        const bytes = data.then((all) => all.slice(part.from - span.from, part.to - span.from));
        // The loop below reports the error.
        bytes.catch(() => {});
        this.#blocks.set(idOf(part), { bytes, size: 0 });
      }
    }
    const blocks = wanted.map((part) => [idOf(part), this.#blocks.get(idOf(part))!] as const);
    try {
      for (const [id, block] of blocks) {
        const { rows, size } = await (block.parsed ??= block.bytes.then(parse));
        this.#keep(id, block, size);
        yield rows;
      }
    } catch (error) {
      // Read them again next time.
      for (const [id, block] of blocks) this.#drop(id, block);
      throw error;
    }
  }

  #drop(id: string, block: Block) {
    // Another search may still hold the block, so free the rows. It can parse the bytes again.
    block.parsed = undefined;
    if (this.#blocks.get(id) !== block) return;
    this.#blocks.delete(id);
    this.#size -= block.size;
  }

  /** Makes the block the newest one, and drops the oldest ones over the limit. */
  #keep(id: string, block: Block, size: number) {
    if (this.#blocks.get(id) !== block) {
      block.parsed = undefined;
      return;
    }
    this.#blocks.delete(id);
    this.#blocks.set(id, block);
    this.#size += size - block.size;
    block.size = size;
    for (const [oldest, old] of this.#blocks) {
      if (this.#size <= LIMIT) break;
      // Without a size, it is still being read.
      if (old.size) this.#drop(oldest, old);
    }
  }
}

/**
 * The index pages that were used last. Clients that share memory share them. A page is added after
 * it was read, so no client waits for a read of another one.
 */
export class RecentPages<T> {
  #pages = new Map<number, { page: T; size: number }>();
  #size = 0;

  get(n: number): T | undefined {
    const found = this.#pages.get(n);
    if (!found) return;
    this.#pages.delete(n);
    this.#pages.set(n, found);
    return found.page;
  }

  add(n: number, page: T, size: number) {
    if (this.#pages.has(n)) return;
    this.#pages.set(n, { page, size });
    this.#size += size;
    for (const [oldest, old] of this.#pages) {
      if (this.#size <= LIMIT || oldest === n) break;
      this.#pages.delete(oldest);
      this.#size -= old.size;
    }
  }
}
