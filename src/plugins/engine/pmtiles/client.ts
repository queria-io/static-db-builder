import { SdbError, invalid } from "../../../core/errors.js";
import { separate, type SeparateFiles } from "../../../core/engine.js";
import { schemaKey, type LogicalSchema, type Table } from "../../../core/logical.js";

const engine = separate("pmtiles");

/** One archive in the index. */
export type Archive = {
  sha256: string;
  bytes: number;
  /** The header and the root directory in base64. */
  head: string;
};
/** What the build writes to the manifest: archives by search and by name. */
export type Layout = Record<string, Record<string, Archive>>;

/** Entries that the metadata of every archive must have. */
export type Metadata = Readonly<Record<string, string | number | boolean>>;

/** The interface that the pmtiles library reads archives with. Pass it to new PMTiles(source). */
export type PmtilesSource = {
  /** A digest of the content, so one cache can hold archives of several versions. */
  getKey(): string;
  getBytes(offset: number, length: number): Promise<{ data: ArrayBuffer }>;
};

/** What the pmtiles library asks for first. The header and the root directory always fit in it. */
export const firstRead = 16_384;

export const fileOf = ({ sha256 }: Pick<Archive, "sha256">) => sha256 + ".pmtiles";

function open(archives: Record<string, Archive>, range: NonNullable<SeparateFiles["range"]>) {
  const heads = new Map<string, ArrayBuffer>();
  const headOf = (name: string) => {
    const known = heads.get(name);
    if (known) return known;
    const head = Uint8Array.from(atob(archives[name].head), (c) => c.charCodeAt(0)).buffer;
    heads.set(name, head);
    return head;
  };
  return (name: string): PmtilesSource => {
    if (typeof name !== "string" || !Object.hasOwn(archives, name))
      throw invalid(`Unknown archive ${name}. Found: ${Object.keys(archives).join(", ")}`);
    const archive = archives[name];
    return {
      getKey: () => archive.sha256,
      async getBytes(offset, length) {
        const head = headOf(name);
        // The library uses only the header and the root directory of its first read.
        if (offset === 0 && length === firstRead) return { data: head.slice(0) };
        const end = Math.min(offset + length, archive.bytes);
        if (end <= head.byteLength) return { data: head.slice(offset, end) };
        const data = await range(fileOf(archive), offset, end - offset);
        if (data.byteLength !== end - offset) throw new SdbError("SDB_READ_FAILED", "Short range of archive " + name);
        return { data };
      },
    };
  };
}

/** PMTiles archives listed in a table. sdb build generates this from pmtiles() in the config. */
export function pmtiles<const Id extends string>(
  table: Table<LogicalSchema>,
  searches: Record<Id, { name: string; metadata?: Metadata }>,
) {
  return {
    engine,
    logical: table[schemaKey],
    contract: searches,
    bind({ layout, range }: SeparateFiles) {
      if (!range)
        throw invalid("The pmtiles engine reads parts of a file. Pass range to createClient");
      return Object.fromEntries(
        Object.keys(searches).map((id) => [id, open((layout as Layout)[id], range)]),
      ) as Record<Id, (name: string) => PmtilesSource>;
    },
  };
}
