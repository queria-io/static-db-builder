export type Rows = unknown[][];
type Parse = (data: Uint8Array) => Promise<{ rows: Rows; size: number }>;
type Block = { bytes: Promise<Uint8Array>; parsed?: ReturnType<Parse>; size: number };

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
   * The rows of the blocks from start to end, one block at a time. read is called at most once, for
   * the part that is not here.
   */
  async *rows(
    file: string,
    start: number,
    end: number,
    read: (start: number, end: number) => Promise<(block: number) => Uint8Array>,
    parse: Parse,
  ): AsyncGenerator<Rows> {
    const wanted = Array.from({ length: end - start }, (_, i) => start + i);
    const missing = wanted.filter((n) => !this.#blocks.has(file + ":" + n));
    if (missing.length) {
      const part = read(missing[0], missing.at(-1)! + 1);
      for (const n of missing) {
        const bytes = part.then((bytesOf) => bytesOf(n));
        // The loop below reports the error.
        bytes.catch(() => {});
        this.#blocks.set(file + ":" + n, { bytes, size: 0 });
      }
    }
    const blocks = wanted.map((n) => [file + ":" + n, this.#blocks.get(file + ":" + n)!] as const);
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
